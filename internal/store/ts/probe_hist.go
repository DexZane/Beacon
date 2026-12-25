package ts

import (
	"encoding/binary"
	"math"
)

const (
	// Log-linear histogram layout:
	// - Linear region [0, 8) ms: 64 buckets of width 0.125 ms (max midpoint error 0.0625 ms <= 0.1 ms).
	// - Logarithmic region [8, 65536) ms: 13 power-of-2 octaves (2^3..2^16), each with 64 linear
	//   sub-buckets (bucket width <= 1.5625%, max midpoint error <= 0.78125% < 1%).
	// - Overflow bucket: >= 65536 ms.
	histVersion    = byte(1)
	histSubBuckets = 64
	histSubShift   = 6
	histMinExp     = 3  // 2^3 = 8 ms
	histMaxExp     = 16 // 2^16 = 65536 ms
	histNumOctaves = histMaxExp - histMinExp
	histNumBuckets = histSubBuckets + histNumOctaves*histSubBuckets + 1 // 897
	histLinearMax  = 8.0
	histOverflowMs = 65536.0
)

// probeHist is a fixed-bucket, mergeable log-linear latency histogram.
type probeHist struct {
	counts [histNumBuckets]uint32
	total  uint32
	minIdx int
	maxIdx int
}

func (h *probeHist) Reset() {
	if h.total == 0 {
		return
	}
	clear(h.counts[h.minIdx : h.maxIdx+1])
	h.total = 0
	h.minIdx = 0
	h.maxIdx = 0
}

func histBucketIndex(latencyMs float64) int {
	if latencyMs <= 0 || math.IsNaN(latencyMs) {
		return 0
	}
	if latencyMs < histLinearMax {
		// 64 buckets over [0, 8) => step 1/8 = 0.125 ms
		idx := int(latencyMs * 8.0)
		if idx >= histSubBuckets {
			return histSubBuckets - 1
		}
		return idx
	}
	if latencyMs >= histOverflowMs || math.IsInf(latencyMs, 1) {
		return histNumBuckets - 1
	}
	bits := math.Float64bits(latencyMs)
	exp := int((bits>>52)&0x7ff) - 1023
	sub := int((bits >> (52 - histSubShift)) & (histSubBuckets - 1))
	return histSubBuckets + (exp-histMinExp)*histSubBuckets + sub
}

func histBucketMidpoint(idx int) float64 {
	if idx <= 0 {
		return 0.0625
	}
	if idx < histSubBuckets {
		return (float64(idx) + 0.5) / 8.0
	}
	if idx >= histNumBuckets-1 {
		return histOverflowMs
	}
	rel := idx - histSubBuckets
	oct := rel / histSubBuckets
	sub := rel % histSubBuckets
	base := float64(uint64(1) << (oct + histMinExp))
	step := base / float64(histSubBuckets)
	return base + (float64(sub)+0.5)*step
}

func (h *probeHist) Add(latencyMs float64) {
	if latencyMs < 0 {
		return
	}
	idx := histBucketIndex(latencyMs)
	if h.total == 0 {
		h.minIdx = idx
		h.maxIdx = idx
	} else {
		if idx < h.minIdx {
			h.minIdx = idx
		}
		if idx > h.maxIdx {
			h.maxIdx = idx
		}
	}
	h.counts[idx]++
	h.total++
}

func (h *probeHist) Merge(other *probeHist) {
	if other == nil || other.total == 0 {
		return
	}
	if h.total == 0 {
		h.minIdx = other.minIdx
		h.maxIdx = other.maxIdx
	} else {
		if other.minIdx < h.minIdx {
			h.minIdx = other.minIdx
		}
		if other.maxIdx > h.maxIdx {
			h.maxIdx = other.maxIdx
		}
	}
	for i := other.minIdx; i <= other.maxIdx; i++ {
		if c := other.counts[i]; c > 0 {
			h.counts[i] += c
		}
	}
	h.total += other.total
}

// Encode serializes non-zero buckets into a compact sparse delta-varint BLOB.
// Returns an empty non-nil slice when the histogram is empty.
func (h *probeHist) Encode(dst []byte) []byte {
	dst = dst[:0]
	if h.total == 0 {
		return dst
	}
	dst = append(dst, histVersion)
	prevIdx := 0
	for i := h.minIdx; i <= h.maxIdx; i++ {
		c := h.counts[i]
		if c == 0 {
			continue
		}
		delta := uint64(i - prevIdx)
		dst = binary.AppendUvarint(dst, delta)
		dst = binary.AppendUvarint(dst, uint64(c))
		prevIdx = i
	}
	return dst
}

// MergeFromBlob decodes a sparse delta-varint BLOB directly into h without heap allocations.
func (h *probeHist) MergeFromBlob(blob []byte) {
	if len(blob) == 0 || blob[0] != histVersion {
		return
	}
	pos := 1
	idx := 0
	for pos < len(blob) {
		delta, n1 := binary.Uvarint(blob[pos:])
		if n1 <= 0 {
			return
		}
		pos += n1
		cnt, n2 := binary.Uvarint(blob[pos:])
		if n2 <= 0 {
			return
		}
		pos += n2
		idx += int(delta)
		if idx < 0 || idx >= histNumBuckets {
			return
		}
		if cnt == 0 {
			continue
		}
		if h.total == 0 {
			h.minIdx = idx
			h.maxIdx = idx
		} else {
			if idx < h.minIdx {
				h.minIdx = idx
			}
			if idx > h.maxIdx {
				h.maxIdx = idx
			}
		}
		h.counts[idx] += uint32(cnt)
		h.total += uint32(cnt)
	}
}

// Quantile returns the estimated q-th quantile (e.g. 0.95 or 0.99) using the same
// ceil(q * N) rank convention as percentileSorted.
func (h *probeHist) Quantile(q float64) float64 {
	if h.total == 0 {
		return 0
	}
	target := uint32(math.Ceil(q * float64(h.total)))
	if target < 1 {
		target = 1
	}
	if target > h.total {
		target = h.total
	}
	var cum uint32
	for i := h.minIdx; i <= h.maxIdx; i++ {
		c := h.counts[i]
		if c == 0 {
			continue
		}
		cum += c
		if cum >= target {
			return histBucketMidpoint(i)
		}
	}
	return histBucketMidpoint(h.maxIdx)
}

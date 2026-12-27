package api

import (
	"bytes"
	"encoding/json"
	"math"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	defaultMetricsSummaryCacheTTL        = 30 * time.Second
	defaultMetricsSummaryCacheMaxEntries = 64
)

type metricsSummaryCacheKey struct {
	fromTS int64
	toTS   int64
}

type metricsSummaryCacheEntry struct {
	payload   []byte
	expiresAt time.Time
	lastUsed  time.Time
}

type metricsSummaryFlight struct {
	done    chan struct{}
	payload []byte
	err     error
	gen     uint64
}

func alignFloorSafe(ts, quantum int64) int64 {
	if quantum <= 1 {
		return ts
	}
	rem := ts % quantum
	if rem < 0 {
		rem += quantum
	}
	if ts < math.MinInt64+rem {
		return math.MinInt64
	}
	return ts - rem
}

func alignCeilSafe(ts, quantum int64) int64 {
	if quantum <= 1 {
		return ts
	}
	floor := alignFloorSafe(ts, quantum)
	if floor == ts {
		return ts
	}
	if floor > math.MaxInt64-quantum {
		return math.MaxInt64
	}
	return floor + quantum
}

// quantizeMetricsSummaryWindow aligns (fromTS, toTS) into shared cache buckets
// based on window span so concurrent viewers with slightly offset clocks hit the
// same cache entry while preserving [fromTS, toTS] ⊆ [qFrom, qTo].
func quantizeMetricsSummaryWindow(fromTS, toTS int64) (int64, int64) {
	span := toTS - fromTS
	var quantum int64
	switch {
	case span < 0: // int64 overflow on extreme range
		quantum = 300
	case span >= 24*3600:
		quantum = 300
	case span >= 6*3600:
		quantum = 60
	default:
		quantum = 30
	}
	qFrom := alignFloorSafe(fromTS, quantum)
	qTo := alignCeilSafe(toTS, quantum)
	return qFrom, qTo
}

func encodeMetricsSummaryResponse(res map[string]protocol.NodeMetricsSummary) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]{
		OK:    true,
		Data:  res,
		Error: nil,
	}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// metricsSummaryCache caches pre-encoded GET /api/v1/nodes/metrics/summary JSON
// responses keyed by quantized (fromTS, toTS), bounds entry count in memory,
// and coalesces concurrent in-flight misses per key via singleflight.
type metricsSummaryCache struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	now        func() time.Time
	gen        uint64
	entries    map[metricsSummaryCacheKey]metricsSummaryCacheEntry
	inflight   map[metricsSummaryCacheKey]*metricsSummaryFlight
}

func newMetricsSummaryCache(ttl time.Duration, maxEntries int) *metricsSummaryCache {
	if ttl <= 0 {
		ttl = defaultMetricsSummaryCacheTTL
	}
	if maxEntries <= 0 {
		maxEntries = defaultMetricsSummaryCacheMaxEntries
	}
	return &metricsSummaryCache{
		ttl:        ttl,
		maxEntries: maxEntries,
		now:        time.Now,
		entries:    make(map[metricsSummaryCacheKey]metricsSummaryCacheEntry),
		inflight:   make(map[metricsSummaryCacheKey]*metricsSummaryFlight),
	}
}

func (c *metricsSummaryCache) getOrLoad(
	fromTS, toTS int64,
	load func(qFrom, qTo int64) (map[string]protocol.NodeMetricsSummary, error),
) ([]byte, error) {
	qFrom, qTo := quantizeMetricsSummaryWindow(fromTS, toTS)
	if c == nil {
		res, err := load(qFrom, qTo)
		if err != nil {
			return nil, err
		}
		return encodeMetricsSummaryResponse(res)
	}

	key := metricsSummaryCacheKey{fromTS: qFrom, toTS: qTo}
	now := c.now()

	c.mu.Lock()
	if entry, ok := c.entries[key]; ok {
		if now.Before(entry.expiresAt) {
			entry.lastUsed = now
			c.entries[key] = entry
			c.mu.Unlock()
			return entry.payload, nil
		}
		delete(c.entries, key)
	}
	if flight, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return flight.payload, flight.err
	}

	flight := &metricsSummaryFlight{
		done: make(chan struct{}),
		gen:  c.gen,
	}
	c.inflight[key] = flight
	c.mu.Unlock()

	completed := false
	defer func() {
		if !completed {
			c.mu.Lock()
			if c.inflight[key] == flight {
				delete(c.inflight, key)
			}
			close(flight.done)
			c.mu.Unlock()
		}
	}()

	res, err := load(qFrom, qTo)
	var payload []byte
	if err == nil {
		payload, err = encodeMetricsSummaryResponse(res)
	}

	c.mu.Lock()
	flight.payload = payload
	flight.err = err
	if c.inflight[key] == flight {
		delete(c.inflight, key)
	}
	if err == nil && flight.gen == c.gen {
		storeNow := c.now()
		c.evictIfFullLocked(storeNow, key)
		c.entries[key] = metricsSummaryCacheEntry{
			payload:   payload,
			expiresAt: storeNow.Add(c.ttl),
			lastUsed:  storeNow,
		}
	}
	completed = true
	close(flight.done)
	c.mu.Unlock()

	return payload, err
}

func (c *metricsSummaryCache) evictIfFullLocked(now time.Time, incomingKey metricsSummaryCacheKey) {
	if _, exists := c.entries[incomingKey]; exists {
		return
	}
	if len(c.entries) < c.maxEntries {
		return
	}
	// First pass: remove any expired entries.
	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			delete(c.entries, k)
		}
	}
	// Second pass: if still at capacity, evict the least-recently-used entry.
	for len(c.entries) >= c.maxEntries {
		var victimKey metricsSummaryCacheKey
		var victimTime time.Time
		first := true
		for k, entry := range c.entries {
			if first || entry.lastUsed.Before(victimTime) {
				victimKey = k
				victimTime = entry.lastUsed
				first = false
			}
		}
		if first {
			break
		}
		delete(c.entries, victimKey)
	}
}

// Invalidate clears all cached summary responses and bumps the generation so any
// in-flight pre-invalidation queries will not repopulate stale entries.
func (c *metricsSummaryCache) Invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.gen++
	clear(c.entries)
	clear(c.inflight)
	c.mu.Unlock()
}

func (c *metricsSummaryCache) evictExpired(now time.Time) int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	removed := 0
	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			delete(c.entries, k)
			removed++
		}
	}
	return removed
}

func (c *metricsSummaryCache) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := len(c.entries)
	c.mu.Unlock()
	return n
}

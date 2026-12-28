package api

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"strconv"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	defaultTSReadCacheTTL = 15 * time.Second

	defaultNodeMetricsCacheMaxEntries = 128
	defaultNodeMetricsCacheMaxBytes   = 8 << 20 // 8 MiB
	lowMemNodeMetricsCacheMaxEntries  = 32
	lowMemNodeMetricsCacheMaxBytes    = 2 << 20 // 2 MiB

	defaultNodeProbesCacheMaxEntries = 128
	defaultNodeProbesCacheMaxBytes   = 8 << 20 // 8 MiB
	lowMemNodeProbesCacheMaxEntries  = 32
	lowMemNodeProbesCacheMaxBytes    = 2 << 20 // 2 MiB

	defaultProbeMatrixCacheMaxEntries = 64
	defaultProbeMatrixCacheMaxBytes   = 8 << 20 // 8 MiB
	lowMemProbeMatrixCacheMaxEntries  = 16
	lowMemProbeMatrixCacheMaxBytes    = 2 << 20 // 2 MiB

	maxTSReadWindowSec = 90 * 24 * 3600
)

type nodeMetricsCacheKey struct {
	nodeID    string
	fromTS    int64
	toTS      int64
	stepSec   int64
	maskConns bool
}

type nodeProbesCacheKey struct {
	nodeID     string
	taskFilter string
	fromTS     int64
	toTS       int64
	stepSec    int64
}

type probeMatrixCacheKey struct {
	probeID string
	fromTS  int64
	toTS    int64
	stepSec int64
	isCSV   bool
}

type ttlCacheEntry struct {
	payload   []byte
	expiresAt time.Time
	lastUsed  time.Time
}

type ttlCacheFlight struct {
	done    chan struct{}
	payload []byte
	err     error
	gen     uint64
}

// ttlResponseCache caches pre-encoded HTTP response payloads keyed by K with
// bounded entry count and byte budget, LRU eviction, generation-safe
// invalidation, and singleflight coalescing for concurrent misses.
type ttlResponseCache[K comparable] struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	curBytes   int
	now        func() time.Time
	gen        uint64
	entries    map[K]ttlCacheEntry
	inflight   map[K]*ttlCacheFlight
}

func newTTLResponseCache[K comparable](ttl time.Duration, maxEntries, maxBytes int) *ttlResponseCache[K] {
	if ttl <= 0 {
		ttl = defaultTSReadCacheTTL
	}
	if maxEntries <= 0 {
		maxEntries = 64
	}
	if maxBytes <= 0 {
		maxBytes = 4 << 20
	}
	return &ttlResponseCache[K]{
		ttl:        ttl,
		maxEntries: maxEntries,
		maxBytes:   maxBytes,
		now:        time.Now,
		entries:    make(map[K]ttlCacheEntry),
		inflight:   make(map[K]*ttlCacheFlight),
	}
}

func (c *ttlResponseCache[K]) maxSingleEntryBytes() int {
	limit := c.maxBytes / 2
	if limit <= 0 {
		return c.maxBytes
	}
	return limit
}

func (c *ttlResponseCache[K]) getOrLoad(key K, load func() ([]byte, error)) ([]byte, error) {
	if c == nil {
		return load()
	}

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
		c.curBytes -= len(entry.payload)
	}
	if flight, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return flight.payload, flight.err
	}

	flight := &ttlCacheFlight{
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

	payload, err := load()

	c.mu.Lock()
	flight.payload = payload
	flight.err = err
	if c.inflight[key] == flight {
		delete(c.inflight, key)
	}
	if err == nil && flight.gen == c.gen && len(payload) <= c.maxSingleEntryBytes() {
		storeNow := c.now()
		c.evictForInsertLocked(storeNow, key, len(payload))
		if existing, ok := c.entries[key]; ok {
			c.curBytes -= len(existing.payload)
		}
		c.entries[key] = ttlCacheEntry{
			payload:   payload,
			expiresAt: storeNow.Add(c.ttl),
			lastUsed:  storeNow,
		}
		c.curBytes += len(payload)
	}
	completed = true
	close(flight.done)
	c.mu.Unlock()

	return payload, err
}

func (c *ttlResponseCache[K]) evictForInsertLocked(now time.Time, incomingKey K, incomingBytes int) {
	existingBytes := 0
	_, exists := c.entries[incomingKey]
	if exists {
		existingBytes = len(c.entries[incomingKey].payload)
	}
	needsEntrySlot := !exists && len(c.entries) >= c.maxEntries
	needsByteRoom := c.curBytes-existingBytes+incomingBytes > c.maxBytes
	if !needsEntrySlot && !needsByteRoom {
		return
	}

	// First pass: remove expired entries.
	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			delete(c.entries, k)
			c.curBytes -= len(entry.payload)
		}
	}

	// Second pass: evict least-recently-used entries until both caps are satisfied.
	for {
		existingBytes = 0
		if cur, ok := c.entries[incomingKey]; ok {
			existingBytes = len(cur.payload)
		}
		overEntries := !exists && len(c.entries) >= c.maxEntries
		overBytes := c.curBytes-existingBytes+incomingBytes > c.maxBytes
		if !overEntries && !overBytes {
			break
		}
		var victimKey K
		var victimTime time.Time
		first := true
		for k, entry := range c.entries {
			if k == incomingKey {
				continue
			}
			if first || entry.lastUsed.Before(victimTime) {
				victimKey = k
				victimTime = entry.lastUsed
				first = false
			}
		}
		if first {
			break
		}
		c.curBytes -= len(c.entries[victimKey].payload)
		delete(c.entries, victimKey)
	}
}

// Invalidate clears all cached entries and bumps the generation so any
// in-flight pre-invalidation loads will not repopulate stale entries.
func (c *ttlResponseCache[K]) Invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.gen++
	clear(c.entries)
	clear(c.inflight)
	c.curBytes = 0
	c.mu.Unlock()
}

func (c *ttlResponseCache[K]) evictExpired(now time.Time) int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	removed := 0
	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			c.curBytes -= len(entry.payload)
			delete(c.entries, k)
			removed++
		}
	}
	return removed
}

func (c *ttlResponseCache[K]) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := len(c.entries)
	c.mu.Unlock()
	return n
}

func (c *ttlResponseCache[K]) bytes() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := c.curBytes
	c.mu.Unlock()
	return n
}

func encodeAPIJSON[T any](data T) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(protocol.ApiResponse[T]{
		OK:    true,
		Data:  data,
		Error: nil,
	}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func encodeProbeMatrixCSV(items []protocol.ProbeMatrixItem) ([]byte, error) {
	var buf bytes.Buffer
	cw := csv.NewWriter(&buf)
	if err := cw.Write([]string{"node_id", "node_name", "group", "status", "avg_ms", "p95_ms", "p99_ms", "jitter_ms", "loss_pct", "sample_count"}); err != nil {
		return nil, err
	}
	for _, item := range items {
		if err := cw.Write([]string{
			item.NodeID,
			item.NodeName,
			item.Group,
			item.Status,
			strconv.FormatFloat(item.AvgMs, 'f', 1, 64),
			strconv.FormatFloat(item.P95Ms, 'f', 1, 64),
			strconv.FormatFloat(item.P99Ms, 'f', 1, 64),
			strconv.FormatFloat(item.JitterMs, 'f', 1, 64),
			strconv.FormatFloat(item.LossPct, 'f', 1, 64),
			strconv.Itoa(item.SampleCount),
		}); err != nil {
			return nil, err
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

package api

import (
	"bytes"
	"encoding/json"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const defaultUptimeCacheTTL = 30 * time.Second

func normalizeUptimeDays(days int) int {
	if days <= 0 {
		return 30
	}
	if days > 90 {
		return 90
	}
	return days
}

type uptimeCacheEntry struct {
	payload   []byte
	summary   map[string]protocol.NodeUptimeSummary
	expiresAt time.Time
}

type uptimeFlight struct {
	done    chan struct{}
	payload []byte
	summary map[string]protocol.NodeUptimeSummary
	err     error
	gen     uint64
}

// uptimeCache caches GET /api/v1/nodes/uptime JSON responses and read-only summary maps
// keyed by normalized days (1..90) and coalesces concurrent in-flight misses per key.
type uptimeCache struct {
	mu       sync.Mutex
	ttl      time.Duration
	now      func() time.Time
	gen      uint64
	entries  map[int]uptimeCacheEntry
	inflight map[int]*uptimeFlight
}

func newUptimeCache(ttl time.Duration) *uptimeCache {
	if ttl <= 0 {
		ttl = defaultUptimeCacheTTL
	}
	return &uptimeCache{
		ttl:      ttl,
		now:      time.Now,
		entries:  make(map[int]uptimeCacheEntry),
		inflight: make(map[int]*uptimeFlight),
	}
}

func encodeUptimeResponse(res map[string]protocol.NodeUptimeSummary) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(protocol.ApiResponse[map[string]protocol.NodeUptimeSummary]{
		OK:    true,
		Data:  res,
		Error: nil,
	}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (c *uptimeCache) getOrLoadEntry(days int, load func(int) (map[string]protocol.NodeUptimeSummary, error)) (uptimeCacheEntry, error) {
	key := normalizeUptimeDays(days)
	if c == nil {
		res, err := load(key)
		if err != nil {
			return uptimeCacheEntry{}, err
		}
		payload, err := encodeUptimeResponse(res)
		if err != nil {
			return uptimeCacheEntry{}, err
		}
		return uptimeCacheEntry{payload: payload, summary: res}, nil
	}

	now := c.now()
	c.mu.Lock()
	if entry, ok := c.entries[key]; ok {
		if now.Before(entry.expiresAt) {
			c.mu.Unlock()
			return entry, nil
		}
		delete(c.entries, key)
	}
	if flight, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return uptimeCacheEntry{payload: flight.payload, summary: flight.summary}, flight.err
	}

	flight := &uptimeFlight{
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

	res, err := load(key)
	var payload []byte
	if err == nil {
		payload, err = encodeUptimeResponse(res)
	}

	c.mu.Lock()
	flight.payload = payload
	flight.summary = res
	flight.err = err
	if c.inflight[key] == flight {
		delete(c.inflight, key)
	}
	if err == nil && flight.gen == c.gen {
		c.entries[key] = uptimeCacheEntry{
			payload:   payload,
			summary:   res,
			expiresAt: c.now().Add(c.ttl),
		}
	}
	completed = true
	close(flight.done)
	c.mu.Unlock()

	return uptimeCacheEntry{payload: payload, summary: res}, err
}

func (c *uptimeCache) getOrLoad(days int, load func(int) (map[string]protocol.NodeUptimeSummary, error)) ([]byte, error) {
	entry, err := c.getOrLoadEntry(days, load)
	if err != nil {
		return nil, err
	}
	return entry.payload, nil
}

// getOrLoadSummary returns a cached read-only map of uptime summaries keyed by node ID.
// Callers must not mutate the returned map or its day slices.
func (c *uptimeCache) getOrLoadSummary(days int, load func(int) (map[string]protocol.NodeUptimeSummary, error)) (map[string]protocol.NodeUptimeSummary, error) {
	if c == nil {
		return load(normalizeUptimeDays(days))
	}
	entry, err := c.getOrLoadEntry(days, load)
	if err != nil {
		return nil, err
	}
	return entry.summary, nil
}

// Invalidate clears all cached uptime responses and bumps the generation so any
// in-flight pre-invalidation queries will not repopulate stale entries.
func (c *uptimeCache) Invalidate() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.gen++
	clear(c.entries)
	clear(c.inflight)
	c.mu.Unlock()
}

func (c *uptimeCache) evictExpired(now time.Time) int {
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

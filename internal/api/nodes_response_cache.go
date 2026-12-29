package api

import (
	"bytes"
	"compress/gzip"
	"io"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	defaultNodesResponseCacheTTL = 1500 * time.Millisecond

	defaultNodesResponseCacheMaxEntries = 16
	defaultNodesResponseCacheMaxBytes   = 8 << 20 // 8 MiB
	lowMemNodesResponseCacheMaxEntries  = 8
	lowMemNodesResponseCacheMaxBytes    = 2 << 20 // 2 MiB
)

type nodesResponseCacheKey struct {
	applyMask   bool
	maskIP      bool
	maskBilling bool
	maskConns   bool
}

func makeNodesResponseCacheKey(applyMask, maskIP, maskBilling, maskConns bool) nodesResponseCacheKey {
	if !applyMask {
		return nodesResponseCacheKey{}
	}
	return nodesResponseCacheKey{
		applyMask:   true,
		maskIP:      maskIP,
		maskBilling: maskBilling,
		maskConns:   maskConns,
	}
}

type nodesResponsePayload struct {
	plain []byte
	gzip  []byte
}

func (p nodesResponsePayload) sizeBytes() int {
	return len(p.plain) + len(p.gzip)
}

type nodesResponseCacheEntry struct {
	payload   nodesResponsePayload
	expiresAt time.Time
	lastUsed  time.Time
}

type nodesResponseFlight struct {
	done    chan struct{}
	payload nodesResponsePayload
	err     error
	gen     uint64
}

// nodesResponseCache caches pre-encoded JSON and pre-compressed gzip payloads
// for GET /api/v1/nodes keyed by effective masking class, with bounded entry
// count and byte budget, LRU eviction, generation-safe invalidation, and
// singleflight coalescing for concurrent cache misses.
type nodesResponseCache struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	curBytes   int
	now        func() time.Time
	gen        uint64
	entries    map[nodesResponseCacheKey]nodesResponseCacheEntry
	inflight   map[nodesResponseCacheKey]*nodesResponseFlight
}

func newNodesResponseCache(ttl time.Duration, maxEntries, maxBytes int) *nodesResponseCache {
	if ttl <= 0 {
		ttl = defaultNodesResponseCacheTTL
	}
	if maxEntries <= 0 {
		maxEntries = defaultNodesResponseCacheMaxEntries
	}
	if maxBytes <= 0 {
		maxBytes = defaultNodesResponseCacheMaxBytes
	}
	return &nodesResponseCache{
		ttl:        ttl,
		maxEntries: maxEntries,
		maxBytes:   maxBytes,
		now:        time.Now,
		entries:    make(map[nodesResponseCacheKey]nodesResponseCacheEntry),
		inflight:   make(map[nodesResponseCacheKey]*nodesResponseFlight),
	}
}

func (c *nodesResponseCache) maxSingleEntryBytes() int {
	limit := c.maxBytes / 2
	if limit <= 0 {
		return c.maxBytes
	}
	return limit
}

func (c *nodesResponseCache) getOrLoad(key nodesResponseCacheKey, load func() (nodesResponsePayload, error)) (nodesResponsePayload, error) {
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
		c.curBytes -= entry.payload.sizeBytes()
	}
	if flight, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return flight.payload, flight.err
	}

	flight := &nodesResponseFlight{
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
	size := payload.sizeBytes()
	if err == nil && flight.gen == c.gen && size <= c.maxSingleEntryBytes() {
		storeNow := c.now()
		c.evictForInsertLocked(storeNow, key, size)
		if existing, ok := c.entries[key]; ok {
			c.curBytes -= existing.payload.sizeBytes()
		}
		c.entries[key] = nodesResponseCacheEntry{
			payload:   payload,
			expiresAt: storeNow.Add(c.ttl),
			lastUsed:  storeNow,
		}
		c.curBytes += size
	}
	completed = true
	close(flight.done)
	c.mu.Unlock()

	return payload, err
}

func (c *nodesResponseCache) evictForInsertLocked(now time.Time, incomingKey nodesResponseCacheKey, incomingBytes int) {
	existingBytes := 0
	_, exists := c.entries[incomingKey]
	if exists {
		existingBytes = c.entries[incomingKey].payload.sizeBytes()
	}
	needsEntrySlot := !exists && len(c.entries) >= c.maxEntries
	needsByteRoom := c.curBytes-existingBytes+incomingBytes > c.maxBytes
	if !needsEntrySlot && !needsByteRoom {
		return
	}

	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			delete(c.entries, k)
			c.curBytes -= entry.payload.sizeBytes()
		}
	}

	for {
		existingBytes = 0
		if cur, ok := c.entries[incomingKey]; ok {
			existingBytes = cur.payload.sizeBytes()
		}
		overEntries := !exists && len(c.entries) >= c.maxEntries
		overBytes := c.curBytes-existingBytes+incomingBytes > c.maxBytes
		if !overEntries && !overBytes {
			break
		}
		var victimKey nodesResponseCacheKey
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
		c.curBytes -= c.entries[victimKey].payload.sizeBytes()
		delete(c.entries, victimKey)
	}
}

// Invalidate clears all cached entries and bumps the generation so any
// in-flight pre-invalidation loads will not repopulate stale entries.
func (c *nodesResponseCache) Invalidate() {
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

func (c *nodesResponseCache) evictExpired(now time.Time) int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	removed := 0
	for k, entry := range c.entries {
		if !now.Before(entry.expiresAt) {
			c.curBytes -= entry.payload.sizeBytes()
			delete(c.entries, k)
			removed++
		}
	}
	return removed
}

func (c *nodesResponseCache) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := len(c.entries)
	c.mu.Unlock()
	return n
}

func (c *nodesResponseCache) bytes() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := c.curBytes
	c.mu.Unlock()
	return n
}

func encodeNodesResponse(nodes []protocol.NodeItem) (nodesResponsePayload, error) {
	plain, err := encodeAPIJSON(nodes)
	if err != nil {
		return nodesResponsePayload{}, err
	}
	var gzBuf bytes.Buffer
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(&gzBuf)
	_, writeErr := gz.Write(plain)
	closeErr := gz.Close()
	gz.Reset(io.Discard)
	gzipWriterPool.Put(gz)
	if writeErr != nil {
		return nodesResponsePayload{}, writeErr
	}
	if closeErr != nil {
		return nodesResponsePayload{}, closeErr
	}
	return nodesResponsePayload{
		plain: plain,
		gzip:  gzBuf.Bytes(),
	}, nil
}

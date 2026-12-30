package api

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"sync"
	"time"
)

const (
	defaultIncidentsResponseCacheTTL        = 10 * time.Second
	defaultIncidentsResponseCacheMaxEntries = 16
	defaultIncidentsResponseCacheMaxBytes   = 2 << 20 // 2 MiB
	lowMemIncidentsResponseCacheMaxEntries  = 8
	lowMemIncidentsResponseCacheMaxBytes    = 512 << 10 // 512 KiB

	defaultAlertEventsResponseCacheTTL        = 2 * time.Second
	defaultAlertEventsResponseCacheMaxEntries = 16
	defaultAlertEventsResponseCacheMaxBytes   = 4 << 20 // 4 MiB
	lowMemAlertEventsResponseCacheMaxEntries  = 8
	lowMemAlertEventsResponseCacheMaxBytes    = 1 << 20 // 1 MiB
)

type incidentsResponseCacheKey struct {
	limit int
}

type alertEventsResponseCacheKey struct {
	limit    int
	redacted bool
}

type gzipResponsePayload struct {
	plain []byte
	gzip  []byte
}

func (p gzipResponsePayload) sizeBytes() int {
	return len(p.plain) + len(p.gzip)
}

type gzipResponseCacheEntry struct {
	payload   gzipResponsePayload
	expiresAt time.Time
	lastUsed  time.Time
}

type gzipResponseFlight struct {
	done    chan struct{}
	payload gzipResponsePayload
	err     error
	gen     uint64
}

// gzipResponseCache caches pre-encoded JSON and pre-compressed gzip payloads
// keyed by K with bounded entry count and byte budget, LRU eviction,
// generation-safe invalidation, and singleflight coalescing on misses.
type gzipResponseCache[K comparable] struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	curBytes   int
	now        func() time.Time
	gen        uint64
	entries    map[K]gzipResponseCacheEntry
	inflight   map[K]*gzipResponseFlight
}

func newGzipResponseCache[K comparable](ttl time.Duration, maxEntries, maxBytes int) *gzipResponseCache[K] {
	if ttl <= 0 {
		ttl = defaultAlertEventsResponseCacheTTL
	}
	if maxEntries <= 0 {
		maxEntries = 16
	}
	if maxBytes <= 0 {
		maxBytes = 2 << 20
	}
	return &gzipResponseCache[K]{
		ttl:        ttl,
		maxEntries: maxEntries,
		maxBytes:   maxBytes,
		now:        time.Now,
		entries:    make(map[K]gzipResponseCacheEntry),
		inflight:   make(map[K]*gzipResponseFlight),
	}
}

func (c *gzipResponseCache[K]) maxSingleEntryBytes() int {
	limit := c.maxBytes / 2
	if limit <= 0 {
		return c.maxBytes
	}
	return limit
}

func (c *gzipResponseCache[K]) getOrLoad(key K, load func() (gzipResponsePayload, error)) (gzipResponsePayload, error) {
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

	flight := &gzipResponseFlight{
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
		c.entries[key] = gzipResponseCacheEntry{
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

func (c *gzipResponseCache[K]) evictForInsertLocked(now time.Time, incomingKey K, incomingBytes int) {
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
		c.curBytes -= c.entries[victimKey].payload.sizeBytes()
		delete(c.entries, victimKey)
	}
}

// Invalidate clears all cached entries and bumps the generation so any
// in-flight pre-invalidation loads will not repopulate stale entries.
func (c *gzipResponseCache[K]) Invalidate() {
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

func (c *gzipResponseCache[K]) evictExpired(now time.Time) int {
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

func (c *gzipResponseCache[K]) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := len(c.entries)
	c.mu.Unlock()
	return n
}

func (c *gzipResponseCache[K]) bytes() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	n := c.curBytes
	c.mu.Unlock()
	return n
}

func encodeGzipResponse(data any) (gzipResponsePayload, error) {
	plain, err := encodeAPIJSON(data)
	if err != nil {
		return gzipResponsePayload{}, err
	}
	var gzBuf bytes.Buffer
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(&gzBuf)
	_, writeErr := gz.Write(plain)
	closeErr := gz.Close()
	gz.Reset(io.Discard)
	gzipWriterPool.Put(gz)
	if writeErr != nil {
		return gzipResponsePayload{}, writeErr
	}
	if closeErr != nil {
		return gzipResponsePayload{}, closeErr
	}
	return gzipResponsePayload{
		plain: plain,
		gzip:  gzBuf.Bytes(),
	}, nil
}

func writeCachedJSONResponse(w http.ResponseWriter, r *http.Request, payload gzipResponsePayload) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Vary", "Accept-Encoding")
	if !shouldSkipGzipRequest(r) {
		w.Header().Set("Content-Encoding", "gzip")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload.gzip)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload.plain)
}

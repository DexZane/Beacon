package main

import (
	"context"
	"strings"
	"sync"
	"time"

	"beacon/internal/probe"
	"beacon/internal/protocol"
)

const (
	defaultProbeWorkers         = 8
	defaultProbeResultQueueSize = 1024
	defaultProbeScheduleTick    = time.Second
	defaultCertPositiveTTL      = 6 * time.Hour
	defaultCertNegativeTTL      = 5 * time.Minute
)

type certCacheEntry struct {
	daysLeft  int
	hasCert   bool
	checkedAt int64
}

// tlsCertCache caches TLS certificate expiry days with separate positive (6h)
// and negative (short TTL) expiration windows so unreachable targets do not
// trigger repeated certificate lookups.
type tlsCertCache struct {
	positiveTTL time.Duration
	negativeTTL time.Duration

	mu      sync.Mutex
	entries map[string]certCacheEntry
}

func newTLSCertCache(positiveTTL, negativeTTL time.Duration) *tlsCertCache {
	if positiveTTL <= 0 {
		positiveTTL = defaultCertPositiveTTL
	}
	if negativeTTL <= 0 {
		negativeTTL = defaultCertNegativeTTL
	}
	return &tlsCertCache{
		positiveTTL: positiveTTL,
		negativeTTL: negativeTTL,
		entries:     make(map[string]certCacheEntry),
	}
}

// Resolve returns the certificate days left for key, updating the cache with
// certInfo when present or caching a negative entry on failure. When fallback
// is non-nil it is invoked only on cache miss or expiration.
func (c *tlsCertCache) Resolve(key string, certInfo *probe.CertInfo, now int64, fallback func() probe.CertInfo) *int {
	if certInfo != nil && certInfo.Error == "" {
		d := certInfo.DaysLeft
		c.mu.Lock()
		c.entries[key] = certCacheEntry{
			daysLeft:  d,
			hasCert:   true,
			checkedAt: now,
		}
		c.mu.Unlock()
		return &d
	}

	posSec := int64(c.positiveTTL.Seconds())
	negSec := int64(c.negativeTTL.Seconds())

	c.mu.Lock()
	entry, ok := c.entries[key]
	if ok {
		if entry.hasCert && now-entry.checkedAt < posSec {
			d := entry.daysLeft
			c.mu.Unlock()
			return &d
		}
		if !entry.hasCert && now-entry.checkedAt < negSec {
			c.mu.Unlock()
			return nil
		}
	}
	c.mu.Unlock()

	if fallback != nil {
		info := fallback()
		if info.Error == "" {
			d := info.DaysLeft
			c.mu.Lock()
			c.entries[key] = certCacheEntry{
				daysLeft:  d,
				hasCert:   true,
				checkedAt: now,
			}
			c.mu.Unlock()
			return &d
		}
	}

	c.mu.Lock()
	c.entries[key] = certCacheEntry{
		hasCert:   false,
		checkedAt: now,
	}
	c.mu.Unlock()
	return nil
}

func (c *tlsCertCache) Prune(validKeys map[string]struct{}) {
	c.mu.Lock()
	for k := range c.entries {
		if _, ok := validKeys[k]; !ok {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

func (c *tlsCertCache) Entry(key string) (certCacheEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[key]
	return e, ok
}

type probePoolConfig struct {
	Workers         int
	MaxResults      int
	ScheduleTick    time.Duration
	CertPositiveTTL time.Duration
	CertNegativeTTL time.Duration
	RunProbe        func(ctx context.Context, spec protocol.AgentProbeSpec) probe.Result
	Now             func() time.Time
}

// probePool decouples probe scheduling and execution from sendReport() using a
// session-scoped background scheduler, a fixed-size worker pool, in-flight
// deduplication by probe ID, and a bounded thread-safe result buffer.
type probePool struct {
	ctx          context.Context
	cancel       context.CancelFunc
	workers      int
	maxResults   int
	scheduleTick time.Duration
	runProbe     func(ctx context.Context, spec protocol.AgentProbeSpec) probe.Result
	now          func() time.Time
	certCache    *tlsCertCache

	mu           sync.Mutex
	activeProbes []protocol.AgentProbeSpec
	activeIDs    map[string]struct{}
	lastProbeRun map[string]int64
	inFlight     map[string]struct{}
	pending      []protocol.AgentProbeSpec

	scheduleNotify chan struct{}
	workNotify     chan struct{}

	resultMu sync.Mutex
	results  []protocol.AgentProbeResult

	wg sync.WaitGroup
}

func newProbePool(parentCtx context.Context, cfg probePoolConfig) *probePool {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	if cfg.Workers <= 0 {
		cfg.Workers = defaultProbeWorkers
	}
	if cfg.MaxResults <= 0 {
		cfg.MaxResults = defaultProbeResultQueueSize
	}
	if cfg.ScheduleTick <= 0 {
		cfg.ScheduleTick = defaultProbeScheduleTick
	}
	if cfg.RunProbe == nil {
		cfg.RunProbe = probe.RunContext
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}

	ctx, cancel := context.WithCancel(parentCtx)
	p := &probePool{
		ctx:            ctx,
		cancel:         cancel,
		workers:        cfg.Workers,
		maxResults:     cfg.MaxResults,
		scheduleTick:   cfg.ScheduleTick,
		runProbe:       cfg.RunProbe,
		now:            cfg.Now,
		certCache:      newTLSCertCache(cfg.CertPositiveTTL, cfg.CertNegativeTTL),
		activeIDs:      make(map[string]struct{}),
		lastProbeRun:   make(map[string]int64),
		inFlight:       make(map[string]struct{}),
		scheduleNotify: make(chan struct{}, 1),
		workNotify:     make(chan struct{}, 1),
	}

	p.wg.Add(1)
	go p.schedulerLoop()

	for i := 0; i < p.workers; i++ {
		p.wg.Add(1)
		go p.workerLoop()
	}

	return p
}

// SyncConfig replaces the active probe set, prunes stale scheduling/cache state
// for removed or changed probes, and wakes the scheduler immediately.
func (p *probePool) SyncConfig(probes []protocol.AgentProbeSpec) {
	copied := make([]protocol.AgentProbeSpec, len(probes))
	copy(copied, probes)

	validProbeIDs := make(map[string]struct{}, len(copied))
	validCertKeys := make(map[string]struct{}, len(copied))
	for _, spec := range copied {
		validProbeIDs[spec.ID] = struct{}{}
		validCertKeys[spec.ID+"|"+spec.Target] = struct{}{}
	}

	p.mu.Lock()
	p.activeProbes = copied
	p.activeIDs = validProbeIDs
	for id := range p.lastProbeRun {
		if _, ok := validProbeIDs[id]; !ok {
			delete(p.lastProbeRun, id)
		}
	}
	if len(p.pending) > 0 {
		kept := p.pending[:0]
		for _, job := range p.pending {
			if _, ok := validProbeIDs[job.ID]; ok {
				kept = append(kept, job)
			} else {
				delete(p.inFlight, job.ID)
			}
		}
		for i := len(kept); i < len(p.pending); i++ {
			p.pending[i] = protocol.AgentProbeSpec{}
		}
		p.pending = kept
	}
	p.mu.Unlock()

	p.certCache.Prune(validCertKeys)

	select {
	case p.scheduleNotify <- struct{}{}:
	default:
	}
}

// DrainResults returns all buffered probe results without blocking. Returns nil
// when empty so TelemetryReport.ProbeResults remains omitted on the wire.
func (p *probePool) DrainResults() []protocol.AgentProbeResult {
	p.resultMu.Lock()
	defer p.resultMu.Unlock()
	if len(p.results) == 0 {
		return nil
	}
	out := make([]protocol.AgentProbeResult, len(p.results))
	copy(out, p.results)
	p.results = p.results[:0]
	return out
}

// Close cancels the session-scoped context and waits for the scheduler and all
// worker goroutines to exit cleanly.
func (p *probePool) Close() {
	p.cancel()
	p.wg.Wait()
}

func (p *probePool) schedulerLoop() {
	defer p.wg.Done()
	ticker := time.NewTicker(p.scheduleTick)
	defer ticker.Stop()

	for {
		select {
		case <-p.ctx.Done():
			return
		case <-p.scheduleNotify:
			p.scheduleDue()
		case <-ticker.C:
			p.scheduleDue()
		}
	}
}

func (p *probePool) scheduleDue() {
	if p.ctx.Err() != nil {
		return
	}
	now := p.now().Unix()

	p.mu.Lock()
	enqueued := false
	for _, spec := range p.activeProbes {
		if _, running := p.inFlight[spec.ID]; running {
			continue
		}
		interval := int64(spec.IntervalSec)
		if interval <= 0 {
			interval = 60
		}
		if now-p.lastProbeRun[spec.ID] >= interval {
			p.lastProbeRun[spec.ID] = now
			p.inFlight[spec.ID] = struct{}{}
			p.pending = append(p.pending, spec)
			enqueued = true
		}
	}
	if enqueued {
		p.signalWorkLocked()
	}
	p.mu.Unlock()
}

func (p *probePool) signalWorkLocked() {
	select {
	case p.workNotify <- struct{}{}:
	default:
	}
}

func (p *probePool) popJob() (protocol.AgentProbeSpec, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.pending) == 0 {
		return protocol.AgentProbeSpec{}, false
	}
	job := p.pending[0]
	p.pending[0] = protocol.AgentProbeSpec{}
	p.pending = p.pending[1:]
	if len(p.pending) > 0 {
		p.signalWorkLocked()
	}
	return job, true
}

func (p *probePool) workerLoop() {
	defer p.wg.Done()
	for {
		if p.ctx.Err() != nil {
			return
		}
		if job, ok := p.popJob(); ok {
			p.executeProbe(job)
			continue
		}
		select {
		case <-p.ctx.Done():
			return
		case <-p.workNotify:
		}
	}
}

func (p *probePool) executeProbe(spec protocol.AgentProbeSpec) {
	defer func() {
		p.mu.Lock()
		delete(p.inFlight, spec.ID)
		p.mu.Unlock()
	}()

	res := p.runProbe(p.ctx, spec)
	if p.ctx.Err() != nil {
		return
	}

	p.mu.Lock()
	_, stillActive := p.activeIDs[spec.ID]
	p.mu.Unlock()
	if !stillActive {
		return
	}

	now := p.now().Unix()
	var certDays *int
	if strings.EqualFold(spec.Kind, "http") || strings.EqualFold(spec.Kind, "tls") {
		if _, _, ok := probe.ParseHostPortFromURL(spec.Target); ok {
			cacheKey := spec.ID + "|" + spec.Target
			certDays = p.certCache.Resolve(cacheKey, res.CertInfo, now, nil)
		}
	}

	p.pushResult(protocol.AgentProbeResult{
		TaskID:       spec.ID,
		TS:           now,
		LatencyMs:    res.LatencyMs,
		CertDaysLeft: certDays,
	})
}

func (p *probePool) pushResult(res protocol.AgentProbeResult) {
	p.resultMu.Lock()
	defer p.resultMu.Unlock()
	if len(p.results) >= p.maxResults {
		copy(p.results, p.results[1:])
		p.results[len(p.results)-1] = res
		return
	}
	p.results = append(p.results, res)
}

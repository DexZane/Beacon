package collector

import (
	"sync"
	"time"

	"beacon/internal/protocol"
)

// netConnSampler caches connection snapshots with an adaptive TTL based on socket count
// so low-memory/high-concurrency NAT VPS nodes avoid excessive sampling overhead.
type netConnSampler struct {
	mu       sync.Mutex
	cached   *protocol.NetConnStat
	cachedAt time.Time
	nowFn    func() time.Time
	fetchFn  func() *protocol.NetConnStat
}

var defaultNetConnSampler = &netConnSampler{
	nowFn:   time.Now,
	fetchFn: collectNetConns,
}

func (s *netConnSampler) adaptiveTTL(st *protocol.NetConnStat) time.Duration {
	if st == nil {
		return 0
	}
	total := st.TCPTotal + st.UDPTotal
	switch {
	case total >= 15000:
		return 5 * time.Second
	case total >= 5000:
		return 3 * time.Second
	default:
		return 0
	}
}

func (s *netConnSampler) Sample() *protocol.NetConnStat {
	now := s.nowFn()

	s.mu.Lock()
	if s.cached != nil {
		ttl := s.adaptiveTTL(s.cached)
		if ttl > 0 && now.Sub(s.cachedAt) < ttl {
			cp := *s.cached
			s.mu.Unlock()
			return &cp
		}
	}
	s.mu.Unlock()

	fresh := s.fetchFn()
	if fresh == nil {
		return nil
	}

	s.mu.Lock()
	cp := *fresh
	s.cached = &cp
	s.cachedAt = now
	s.mu.Unlock()

	out := cp
	return &out
}

func collectNetConnsAdaptive() *protocol.NetConnStat {
	return defaultNetConnSampler.Sample()
}

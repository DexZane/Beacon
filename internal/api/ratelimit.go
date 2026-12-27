package api

import (
	"math"
	"strings"
	"sync"
	"time"
)

const (
	defaultPublicRatePerMin = 120.0
	defaultPublicBurst      = 40.0
	defaultPublicMaxIPs     = 10000

	defaultWSMaxPerIP  = 8
	defaultWSMaxGlobal = 256

	defaultAgentPreAuthMaxPerIP  = 8
	defaultAgentPreAuthMaxGlobal = 128
)

type tokenBucket struct {
	tokens   float64
	lastTime time.Time
}

// publicRateLimiter is a bounded per-IP token bucket for unauthenticated public read endpoints.
type publicRateLimiter struct {
	mu           sync.Mutex
	buckets      map[string]*tokenBucket
	ratePerSec   float64
	burst        float64
	maxEntries   int
	idleEvictAge time.Duration
}

func newPublicRateLimiter(ratePerMin, burst float64, maxEntries int) *publicRateLimiter {
	if ratePerMin <= 0 {
		ratePerMin = defaultPublicRatePerMin
	}
	if burst <= 0 {
		burst = defaultPublicBurst
	}
	if maxEntries <= 0 {
		maxEntries = defaultPublicMaxIPs
	}
	return &publicRateLimiter{
		buckets:      make(map[string]*tokenBucket),
		ratePerSec:   ratePerMin / 60.0,
		burst:        burst,
		maxEntries:   maxEntries,
		idleEvictAge: 5 * time.Minute,
	}
}

func (l *publicRateLimiter) allow(ip string, now time.Time) (bool, int) {
	if ip == "" {
		ip = "unknown"
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	b, ok := l.buckets[ip]
	if !ok {
		if len(l.buckets) >= l.maxEntries {
			l.evictExpiredLocked(now)
		}
		if len(l.buckets) >= l.maxEntries {
			var oldestIP string
			var oldestTime time.Time
			for k, v := range l.buckets {
				if oldestIP == "" || v.lastTime.Before(oldestTime) {
					oldestIP = k
					oldestTime = v.lastTime
				}
			}
			if oldestIP != "" {
				delete(l.buckets, oldestIP)
			}
		}
		l.buckets[ip] = &tokenBucket{
			tokens:   l.burst - 1,
			lastTime: now,
		}
		return true, 0
	}

	elapsed := now.Sub(b.lastTime).Seconds()
	if elapsed > 0 {
		b.tokens = math.Min(l.burst, b.tokens+elapsed*l.ratePerSec)
		b.lastTime = now
	}
	if b.tokens >= 1.0 {
		b.tokens -= 1.0
		return true, 0
	}

	needed := 1.0 - b.tokens
	retrySec := int(math.Ceil(needed / l.ratePerSec))
	if retrySec < 1 {
		retrySec = 1
	}
	return false, retrySec
}

func (l *publicRateLimiter) evictExpired(now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.evictExpiredLocked(now)
}

func (l *publicRateLimiter) evictExpiredLocked(now time.Time) int {
	removed := 0
	for ip, b := range l.buckets {
		if now.Sub(b.lastTime) > l.idleEvictAge {
			delete(l.buckets, ip)
			removed++
		}
	}
	return removed
}

func isPublicRateLimitedPath(path string) bool {
	if path == "/api/v1/nodes" ||
		path == "/api/v1/nodes/uptime" ||
		path == "/api/v1/nodes/metrics/summary" ||
		path == "/api/v1/probes" ||
		path == "/api/v1/alerts/events" ||
		path == "/api/v1/incidents" ||
		path == "/api/v1/stream" {
		return true
	}
	if strings.HasPrefix(path, "/api/v1/nodes/") &&
		(strings.HasSuffix(path, "/metrics") || strings.HasSuffix(path, "/probes") || strings.Count(path, "/") == 4) {
		return true
	}
	if strings.HasPrefix(path, "/api/v1/probes/") && strings.HasSuffix(path, "/matrix") {
		return true
	}
	return false
}

// wsConnTracker bounds concurrent unauthenticated WebSocket /ws/stream connections per IP and globally.
type wsConnTracker struct {
	mu        sync.Mutex
	perIP     map[string]int
	total     int
	maxPerIP  int
	maxGlobal int
}

func newWSConnTracker(maxPerIP, maxGlobal int) *wsConnTracker {
	if maxPerIP <= 0 {
		maxPerIP = defaultWSMaxPerIP
	}
	if maxGlobal <= 0 {
		maxGlobal = defaultWSMaxGlobal
	}
	return &wsConnTracker{
		perIP:     make(map[string]int),
		maxPerIP:  maxPerIP,
		maxGlobal: maxGlobal,
	}
}

func (t *wsConnTracker) acquire(ip string) (bool, string) {
	if ip == "" {
		ip = "unknown"
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.total >= t.maxGlobal {
		return false, "实时流全局连接数已达上限，请稍后重试"
	}
	if t.perIP[ip] >= t.maxPerIP {
		return false, "当前 IP 的实时流并发连接数已达上限"
	}
	t.perIP[ip]++
	t.total++
	return true, ""
}

func (t *wsConnTracker) release(ip string) {
	if ip == "" {
		ip = "unknown"
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.total > 0 {
		t.total--
	}
	if cnt := t.perIP[ip]; cnt <= 1 {
		delete(t.perIP, ip)
	} else {
		t.perIP[ip] = cnt - 1
	}
}

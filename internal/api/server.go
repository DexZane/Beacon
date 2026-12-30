package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/textproto"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/alert"
	"beacon/internal/collector"
	"beacon/internal/diag"
	"beacon/internal/hooks"
	"beacon/internal/hub"
	"beacon/internal/matcher"
	"beacon/internal/netutil"
	"beacon/internal/ops"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	"beacon/internal/themes"
	"beacon/internal/version"
)

const (
	sessionCookieName        = "beacon_admin_session"
	sessionTTL               = 30 * 24 * time.Hour
	defaultMaxLoginEntries   = 10000
	agentPreAuthReadDeadline = 5 * time.Second
)

var agentWSUpgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func (s *Server) streamWSUpgrader() websocket.Upgrader {
	return websocket.Upgrader{
		CheckOrigin: s.isSameOriginRequest,
	}
}

type loginAttempt struct {
	failures    int
	firstFailAt time.Time
	lockedUntil time.Time
}

type loginRateLimiter struct {
	mu         sync.Mutex
	attempts   map[string]*loginAttempt
	maxEntries int
}

func newLoginRateLimiter(maxEntries int) *loginRateLimiter {
	if maxEntries <= 0 {
		maxEntries = defaultMaxLoginEntries
	}
	return &loginRateLimiter{
		attempts:   make(map[string]*loginAttempt),
		maxEntries: maxEntries,
	}
}

func (l *loginRateLimiter) evictExpired(now time.Time) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.evictExpiredLocked(now)
}

func (l *loginRateLimiter) evictExpiredLocked(now time.Time) int {
	removed := 0
	for ip, att := range l.attempts {
		if !now.Before(att.lockedUntil) && now.Sub(att.firstFailAt) > 60*time.Second {
			delete(l.attempts, ip)
			removed++
		}
	}
	return removed
}

func (l *loginRateLimiter) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.attempts)
}

func (l *loginRateLimiter) allow(ip string, now time.Time) (bool, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	att, ok := l.attempts[ip]
	if !ok {
		return true, 0
	}
	if now.Before(att.lockedUntil) {
		sec := int(att.lockedUntil.Sub(now).Seconds()) + 1
		return false, sec
	}
	if now.Sub(att.firstFailAt) > 60*time.Second {
		delete(l.attempts, ip)
	}
	return true, 0
}

func (l *loginRateLimiter) recordFailure(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	att, ok := l.attempts[ip]
	if !ok {
		if len(l.attempts) >= l.maxEntries {
			l.evictExpiredLocked(now)
		}
		if len(l.attempts) >= l.maxEntries {
			var oldestIP string
			var oldestTime time.Time
			for k, v := range l.attempts {
				if oldestIP == "" || v.firstFailAt.Before(oldestTime) {
					oldestIP = k
					oldestTime = v.firstFailAt
				}
			}
			if oldestIP != "" {
				delete(l.attempts, oldestIP)
			}
		}
		att = &loginAttempt{firstFailAt: now}
		l.attempts[ip] = att
	} else if now.Sub(att.firstFailAt) > 60*time.Second {
		att.firstFailAt = now
		att.failures = 0
		att.lockedUntil = time.Time{}
	}
	att.failures++
	if att.failures >= 5 {
		att.lockedUntil = now.Add(60 * time.Second)
	}
}

func (l *loginRateLimiter) reset(ip string) {
	l.mu.Lock()
	delete(l.attempts, ip)
	l.mu.Unlock()
}

type Server struct {
	core                 *core.Store
	ts                   *ts.Store
	hub                  *hub.Hub
	themes               *themes.Manager
	webDir               string
	embeddedWeb          fs.FS
	etagCache            sync.Map
	loginLimiter         *loginRateLimiter
	publicLimiter        *publicRateLimiter
	wsTracker            *wsConnTracker
	agentPreAuthTracker  *wsConnTracker
	sseStreams           *sseStreamRegistry
	stepUp               *stepUpStore
	csrf                 *csrfStore
	terminalTickets      *terminalTicketStore
	requireStepUpEnabled bool
	allowDevCORS         bool
	ptyIdleTimeout       time.Duration
	passkeyChallenges    *passkeyChallengeStore
	geoCache             *ipGeoCache
	geoQueue             chan geoEnrichJob
	geoWorkers           int
	geoStartupPacing     time.Duration
	geoLookupFn          func(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo
	backhaul             *backhaulWatcher
	uptimeCache              *uptimeCache
	queryNodesUptime         func(days int) (map[string]protocol.NodeUptimeSummary, error)
	nodesResponseCache       *nodesResponseCache
	snapshotNodesFn          func(applyMask, maskIP, maskBilling, maskConns bool) ([]protocol.NodeItem, error)
	incidentsResponseCache   *gzipResponseCache[incidentsResponseCacheKey]
	listIncidentsFn          func(limit int) ([]protocol.IncidentItem, error)
	alertEventsResponseCache *gzipResponseCache[alertEventsResponseCacheKey]
	listAlertEventsFn        func(limit int) ([]protocol.AlertEvent, error)
	unsubIncidents           func()
	unsubAlertEvents         func()
	metricsSummaryCache      *metricsSummaryCache
	queryNodesMetricsSummary func(from, to int64) (map[string]ts.NodeMetricsSummary, error)
	nodeMetricsCache         *ttlResponseCache[nodeMetricsCacheKey]
	queryNodeMetrics         func(nodeID string, memTotal, diskTotal int64, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error)
	nodeProbesCache          *ttlResponseCache[nodeProbesCacheKey]
	queryNodeProbes          func(nodeID string, taskIDs []string, fromTS, toTS, stepSec int64) (map[string]ts.NodeProbeSeries, error)
	probeMatrixCache         *ttlResponseCache[probeMatrixCacheKey]
	queryProbeMatrix         func(taskID string, fromTS, toTS int64, opts ts.ProbeTaskStatsOptions) (map[string]ts.ProbeTaskNodeSeries, error)
	trustedProxies       []netip.Prefix
	relCache             releaseCache
	upgradeMu            sync.Mutex
	upgrading            bool
	onUpgradeRestart     func(execPath string)
	backupMu             sync.Mutex
	backupRunning        bool
	scheduledBackupFn    func()
	digestMu             sync.Mutex
	digestRunning        bool
	lastDigestSlot       string
	digestSendFn         func(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error
	scheduledDigestFn    func()
	evictInterval        time.Duration
	scheduledInterval    time.Duration
	onEvict              func(now time.Time)
	demoMode             bool
	validateAPITokenFn   func(string) (*protocol.APIToken, error)
	mux                  *http.ServeMux
	stopCtx              context.Context
	stopCancel           context.CancelFunc
	stopCh               chan struct{}
	stopOnce             sync.Once
	wg                   sync.WaitGroup
}

type serverMaintenanceConfig struct {
	evictInterval     time.Duration
	scheduledInterval time.Duration
	geoWorkers        int
	geoQueueSize      int
	geoStartupPacing  time.Duration
	geoLookupFn       func(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo
	digestSendFn      func(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error
	scheduledBackupFn func()
	scheduledDigestFn func()
	onEvict           func(now time.Time)
}

func NewServer(c *core.Store, t *ts.Store, h *hub.Hub, webDir string, embeddedWeb ...fs.FS) *Server {
	var emb fs.FS
	if len(embeddedWeb) > 0 {
		emb = embeddedWeb[0]
	}
	return newServerWithConfig(c, t, h, webDir, emb, serverMaintenanceConfig{})
}

func newServerWithConfig(c *core.Store, t *ts.Store, h *hub.Hub, webDir string, emb fs.FS, cfg serverMaintenanceConfig) *Server {
	evictInterval := cfg.evictInterval
	if evictInterval <= 0 {
		evictInterval = 2 * time.Minute
	}
	scheduledInterval := cfg.scheduledInterval
	if scheduledInterval <= 0 {
		scheduledInterval = 15 * time.Minute
	}
	geoWorkers := cfg.geoWorkers
	if geoWorkers <= 0 {
		geoWorkers = defaultGeoEnrichWorkers
	}
	geoQueueSize := cfg.geoQueueSize
	if geoQueueSize <= 0 {
		geoQueueSize = defaultGeoEnrichQueueSize
	}
	geoStartupPacing := cfg.geoStartupPacing
	if geoStartupPacing <= 0 {
		geoStartupPacing = defaultGeoStartupPacing
	}
	lowMem := t != nil && t.LowMemory()
	nodesRespMaxEntries, nodesRespMaxBytes := defaultNodesResponseCacheMaxEntries, defaultNodesResponseCacheMaxBytes
	incidentsRespMaxEntries, incidentsRespMaxBytes := defaultIncidentsResponseCacheMaxEntries, defaultIncidentsResponseCacheMaxBytes
	alertEventsRespMaxEntries, alertEventsRespMaxBytes := defaultAlertEventsResponseCacheMaxEntries, defaultAlertEventsResponseCacheMaxBytes
	nodeMetricsMaxEntries, nodeMetricsMaxBytes := defaultNodeMetricsCacheMaxEntries, defaultNodeMetricsCacheMaxBytes
	nodeProbesMaxEntries, nodeProbesMaxBytes := defaultNodeProbesCacheMaxEntries, defaultNodeProbesCacheMaxBytes
	probeMatrixMaxEntries, probeMatrixMaxBytes := defaultProbeMatrixCacheMaxEntries, defaultProbeMatrixCacheMaxBytes
	if lowMem {
		nodesRespMaxEntries, nodesRespMaxBytes = lowMemNodesResponseCacheMaxEntries, lowMemNodesResponseCacheMaxBytes
		incidentsRespMaxEntries, incidentsRespMaxBytes = lowMemIncidentsResponseCacheMaxEntries, lowMemIncidentsResponseCacheMaxBytes
		alertEventsRespMaxEntries, alertEventsRespMaxBytes = lowMemAlertEventsResponseCacheMaxEntries, lowMemAlertEventsResponseCacheMaxBytes
		nodeMetricsMaxEntries, nodeMetricsMaxBytes = lowMemNodeMetricsCacheMaxEntries, lowMemNodeMetricsCacheMaxBytes
		nodeProbesMaxEntries, nodeProbesMaxBytes = lowMemNodeProbesCacheMaxEntries, lowMemNodeProbesCacheMaxBytes
		probeMatrixMaxEntries, probeMatrixMaxBytes = lowMemProbeMatrixCacheMaxEntries, lowMemProbeMatrixCacheMaxBytes
	}

	stopCtx, stopCancel := context.WithCancel(context.Background())
	s := &Server{
		core:                c,
		ts:                  t,
		hub:                 h,
		themes:              themes.NewManager(filepath.Join(c.DataDir(), "themes")),
		webDir:              webDir,
		embeddedWeb:         emb,
		loginLimiter:        newLoginRateLimiter(defaultMaxLoginEntries),
		publicLimiter:       newPublicRateLimiter(defaultPublicRatePerMin, defaultPublicBurst, defaultPublicMaxIPs),
		wsTracker:           newWSConnTracker(defaultWSMaxPerIP, defaultWSMaxGlobal),
		agentPreAuthTracker: newWSConnTracker(defaultAgentPreAuthMaxPerIP, defaultAgentPreAuthMaxGlobal),
		sseStreams:          newSSEStreamRegistry(),
		stepUp:              newStepUpStore(),
		csrf:                newCSRFStore(),
		terminalTickets:     newTerminalTicketStore(),
		ptyIdleTimeout:      defaultPTYIdleTimeout,
		passkeyChallenges:   newPasskeyChallengeStore(),
		geoCache:            newIPGeoCache(),
		geoQueue:            make(chan geoEnrichJob, geoQueueSize),
		geoWorkers:          geoWorkers,
		geoStartupPacing:    geoStartupPacing,
		geoLookupFn:         cfg.geoLookupFn,
		backhaul:            newBackhaulWatcher(),
		uptimeCache:              newUptimeCache(defaultUptimeCacheTTL),
		queryNodesUptime:         t.QueryNodesUptime,
		nodesResponseCache:       newNodesResponseCache(defaultNodesResponseCacheTTL, nodesRespMaxEntries, nodesRespMaxBytes),
		incidentsResponseCache:   newGzipResponseCache[incidentsResponseCacheKey](defaultIncidentsResponseCacheTTL, incidentsRespMaxEntries, incidentsRespMaxBytes),
		alertEventsResponseCache: newGzipResponseCache[alertEventsResponseCacheKey](defaultAlertEventsResponseCacheTTL, alertEventsRespMaxEntries, alertEventsRespMaxBytes),
		metricsSummaryCache:      newMetricsSummaryCache(defaultMetricsSummaryCacheTTL, defaultMetricsSummaryCacheMaxEntries),
		queryNodesMetricsSummary: t.QueryNodesMetricsSummary,
		nodeMetricsCache:         newTTLResponseCache[nodeMetricsCacheKey](defaultTSReadCacheTTL, nodeMetricsMaxEntries, nodeMetricsMaxBytes),
		queryNodeMetrics:         t.QueryMetrics,
		nodeProbesCache:          newTTLResponseCache[nodeProbesCacheKey](defaultTSReadCacheTTL, nodeProbesMaxEntries, nodeProbesMaxBytes),
		queryNodeProbes:          t.QueryNodeProbes,
		probeMatrixCache:         newTTLResponseCache[probeMatrixCacheKey](defaultTSReadCacheTTL, probeMatrixMaxEntries, probeMatrixMaxBytes),
		queryProbeMatrix:         t.QueryProbeTaskStatsWithOptions,
		scheduledBackupFn:   cfg.scheduledBackupFn,
		digestSendFn:        cfg.digestSendFn,
		scheduledDigestFn:   cfg.scheduledDigestFn,
		evictInterval:       evictInterval,
		scheduledInterval:   scheduledInterval,
		onEvict:             cfg.onEvict,
		mux:                 http.NewServeMux(),
		stopCtx:             stopCtx,
		stopCancel:          stopCancel,
		stopCh:              make(chan struct{}),
	}
	if c != nil {
		s.unsubIncidents = c.OnIncidentsChanged(s.invalidateIncidentsResponseCache)
		s.unsubAlertEvents = c.OnAlertEventsChanged(s.invalidateAlertEventsResponseCache)
	}
	s.registerRoutes()
	s.startMaintenance()
	return s
}

func (s *Server) baseContext() context.Context {
	if s.stopCtx != nil {
		return s.stopCtx
	}
	return context.Background()
}

// SetThemesDir overrides the external themes directory (defaults to <dataDir>/themes).
func (s *Server) SetThemesDir(dir string) {
	s.themes = themes.NewManager(dir)
}

// SetUpgradeRestartHandler registers a callback invoked after the server binary is replaced on disk.
func (s *Server) SetUpgradeRestartHandler(fn func(execPath string)) {
	s.onUpgradeRestart = fn
}

// SetDemoMode enables read-only sandbox demo mode where admin views are pre-authenticated and mutating APIs are blocked.
func (s *Server) SetDemoMode(enabled bool) {
	s.demoMode = enabled
}

// SetAllowDevCORS enables localhost/127.0.0.1 cross-port origin matching for local Vite dev proxy.
func (s *Server) SetAllowDevCORS(enabled bool) {
	s.allowDevCORS = enabled
}

func (s *Server) evictExpiredCaches(now time.Time) {
	s.loginLimiter.evictExpired(now)
	s.publicLimiter.evictExpired(now)
	s.stepUp.evictExpired(now)
	s.csrf.evictExpired(now)
	s.terminalTickets.evictExpired(now)
	s.passkeyChallenges.evictExpired(now)
	s.uptimeCache.evictExpired(now)
	s.nodesResponseCache.evictExpired(now)
	s.incidentsResponseCache.evictExpired(now)
	s.alertEventsResponseCache.evictExpired(now)
	s.metricsSummaryCache.evictExpired(now)
	s.nodeMetricsCache.evictExpired(now)
	s.nodeProbesCache.evictExpired(now)
	s.probeMatrixCache.evictExpired(now)
	s.themes.EvictExpired(now)
	if s.onEvict != nil {
		s.onEvict(now)
	}
}

func (s *Server) startMaintenance() {
	s.startGeoEnrichWorkers()

	// One-shot startup pass to backfill precise IP geo coordinates for existing nodes
	// without blocking the 2-minute memory eviction ticker.
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.enrichAllMissingNodeGeos()
	}()

	evictInterval := s.evictInterval
	if evictInterval <= 0 {
		evictInterval = 2 * time.Minute
	}
	scheduledInterval := s.scheduledInterval
	if scheduledInterval <= 0 {
		scheduledInterval = 15 * time.Minute
	}

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		ticker := time.NewTicker(evictInterval)
		backupTicker := time.NewTicker(scheduledInterval)
		defer ticker.Stop()
		defer backupTicker.Stop()
		for {
			select {
			case <-ticker.C:
				s.evictExpiredCaches(time.Now())
			case <-backupTicker.C:
				s.maybeRunScheduledBackup()
				s.maybeRunScheduledDigest()
				s.maybeRunBackhaulWatch()
			case <-s.stopCh:
				return
			}
		}
	}()
}

// Close stops background maintenance goroutines owned by Server.
func (s *Server) Close() {
	s.stopOnce.Do(func() {
		if s.unsubIncidents != nil {
			s.unsubIncidents()
		}
		if s.unsubAlertEvents != nil {
			s.unsubAlertEvents()
		}
		if s.stopCancel != nil {
			s.stopCancel()
		}
		close(s.stopCh)
		s.wg.Wait()
	})
}

// SetTrustedProxies configures CIDR ranges (or single IPs) whose X-Forwarded-For / X-Real-IP / X-Forwarded-Proto headers are trusted.
func (s *Server) SetTrustedProxies(cidrs []string) error {
	var prefixes []netip.Prefix
	for _, raw := range cidrs {
		item := strings.TrimSpace(raw)
		if item == "" {
			continue
		}
		if strings.Contains(item, "/") {
			pfx, err := netip.ParsePrefix(item)
			if err != nil {
				return fmt.Errorf("invalid trusted proxy CIDR %q: %w", item, err)
			}
			prefixes = append(prefixes, pfx)
		} else {
			addr, err := netip.ParseAddr(item)
			if err != nil {
				return fmt.Errorf("invalid trusted proxy IP %q: %w", item, err)
			}
			prefixes = append(prefixes, netip.PrefixFrom(addr, addr.BitLen()))
		}
	}
	s.trustedProxies = prefixes
	return nil
}

func (s *Server) Handler() http.Handler {
	return withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = withRequestAuthCache(r)
		// 全局安全响应头（含兼容内置 SPA、自定义 CSS、外链媒体与 WS/SSE 的 CSP）
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if s.isHTTPSRequest(r) {
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		} else {
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; media-src 'self' blob: https: http:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
		}

		// 公开只读状态接口允许非凭据跨源 GET 读取，供沙箱化外部主题使用（绝不附加 Access-Control-Allow-Credentials）
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && isPublicReadCORSPath(r.URL.Path) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		}

		// 管理端与所有写操作强制同源校验与请求体大小上限（普通写 2 MiB，品牌资源上传 25 MiB，备份恢复 64 MiB）
		if strings.HasPrefix(r.URL.Path, "/api/") && isMutatingMethod(r.Method) {
			if s.demoMode {
				writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "当前为只读演示沙箱模式，写操作与远程控制已禁用")
				return
			}
			maxBody := int64(2 << 20)
			if r.URL.Path == "/api/v1/branding/assets" {
				maxBody = maxBrandingUploadBytes
			} else if r.URL.Path == "/api/v1/system/backup/restore" {
				maxBody = 64 << 20
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxBody)
			if _, hasBearer := extractBearerToken(r); hasBearer {
				writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "API Token 仅允许只读 GET 请求")
				return
			}
			secFetchSite := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))
			if strings.EqualFold(secFetchSite, "cross-site") {
				writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "跨站写请求被拒绝（Sec-Fetch-Site 校验未通过）")
				return
			}
			if !s.isSameOriginRequest(r) {
				writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "跨站写请求被拒绝（Origin 校验未通过）")
				return
			}
			originHdr := strings.TrimSpace(r.Header.Get("Origin"))
			ref := strings.TrimSpace(r.Header.Get("Referer"))
			if ck, ckErr := r.Cookie(sessionCookieName); ckErr == nil && strings.TrimSpace(ck.Value) != "" {
				if originHdr != "" || ref != "" || secFetchSite != "" {
					if strings.TrimSpace(r.Header.Get("X-Beacon-Request")) != "1" {
						writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "缺少 X-Beacon-Request 防跨站校验请求头")
						return
					}
				}
				if !isCSRFExemptPath(r.URL.Path) {
					if _, sessionHash, ok := s.currentActorSession(r); ok {
						csrfTok := strings.TrimSpace(r.Header.Get(csrfHeaderName))
						if !s.csrf.validate(sessionHash, csrfTok, time.Now()) {
							writeErr(w, http.StatusForbidden, errCodeCSRFRequired, "缺少或无效的控制面 CSRF 校验令牌")
							return
						}
					}
				}
			}
		}

		// 公开只读接口按 IP 令牌桶限流（防 CC 刷量，管理员会话与有效只读 API Token 豁免）
		if r.Method == http.MethodGet && isPublicRateLimitedPath(r.URL.Path) {
			_, isAdmin := s.currentActor(r)
			hasValidBearer := s.hasValidBearerToken(r)
			if !isAdmin && !hasValidBearer {
				if allowed, retrySec := s.publicLimiter.allow(s.clientIP(r), time.Now()); !allowed {
					w.Header().Set("Retry-After", strconv.Itoa(retrySec))
					writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("公开接口请求过于频繁，请 %d 秒后再试", retrySec))
					return
				}
			}
		}
		// 系统首次初始化门禁：未初始化前非 bootstrap / setup 接口统一返回 503 NOT_INITIALIZED
		if strings.HasPrefix(r.URL.Path, "/api/v1/") &&
			r.URL.Path != "/api/v1/bootstrap" &&
			r.URL.Path != "/api/v1/setup" {
			initOK, err := s.core.IsInitialized()
			if err != nil {
				writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
				return
			}
			if !initOK {
				writeErr(w, http.StatusServiceUnavailable, protocol.ErrNotInitialized, "系统尚未完成首次初始化，请先访问 /setup 完成配置")
				return
			}
		}
		s.mux.ServeHTTP(w, r)
	}))
}

func isMutatingMethod(m string) bool {
	return m == http.MethodPost || m == http.MethodPatch || m == http.MethodPut || m == http.MethodDelete
}

func (s *Server) requestScheme(r *http.Request) string {
	if s.isHTTPSRequest(r) {
		return "https"
	}
	return "http"
}

func (s *Server) isSameOriginRequest(r *http.Request) bool {
	raw := strings.TrimSpace(r.Header.Get("Origin"))
	if raw == "" {
		raw = strings.TrimSpace(r.Header.Get("Referer"))
		if raw == "" {
			// 非浏览器直连调用（无 Origin/Referer）允许通过，仍受同源 Cookie 鉴权保护
			return true
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return false
	}
	if !equalHost(u.Host, r.Host, s.allowDevCORS) {
		return false
	}
	if strings.EqualFold(u.Scheme, s.requestScheme(r)) {
		return true
	}
	// 仅在显式开启 -allow-dev-cors 时允许本地开发回环地址使用 http Origin
	return s.allowDevCORS && strings.EqualFold(u.Scheme, "http") && isLoopbackHost(u.Host) && isLoopbackHost(r.Host)
}

func isLoopbackHost(host string) bool {
	h := host
	if splitHost, _, err := net.SplitHostPort(host); err == nil {
		h = splitHost
	}
	return strings.EqualFold(h, "localhost") || h == "127.0.0.1"
}

func equalHost(a, b string, allowDevCORS bool) bool {
	if strings.EqualFold(a, b) {
		return true
	}
	if !allowDevCORS {
		return false
	}
	// 仅在显式开启 -allow-dev-cors 时兼容本地开发 Vite 代理场景 localhost <-> 127.0.0.1
	return isLoopbackHost(a) && isLoopbackHost(b)
}

func extractRemoteIP(remoteAddr string) string {
	if ip, _, err := net.SplitHostPort(remoteAddr); err == nil && ip != "" {
		return ip
	}
	return strings.TrimSpace(remoteAddr)
}

func (s *Server) isTrustedAddr(ipStr string) bool {
	if len(s.trustedProxies) == 0 {
		return false
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(ipStr))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	for _, pfx := range s.trustedProxies {
		if pfx.Contains(addr) {
			return true
		}
	}
	return false
}

func (s *Server) isTrustedProxy(remoteAddr string) bool {
	return s.isTrustedAddr(extractRemoteIP(remoteAddr))
}

func (s *Server) isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if !s.isTrustedProxy(r.RemoteAddr) {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func (s *Server) clientIP(r *http.Request) string {
	remoteIP := extractRemoteIP(r.RemoteAddr)
	if !s.isTrustedAddr(remoteIP) {
		return remoteIP
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		parts := strings.Split(xff, ",")
		var firstValid string
		for i := len(parts) - 1; i >= 0; i-- {
			cand := strings.TrimSpace(parts[i])
			addr, err := netip.ParseAddr(cand)
			if err != nil {
				continue
			}
			norm := addr.Unmap().String()
			firstValid = norm
			if !s.isTrustedAddr(norm) {
				return norm
			}
		}
		if firstValid != "" {
			return firstValid
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		if addr, err := netip.ParseAddr(xri); err == nil {
			return addr.Unmap().String()
		}
	}
	return remoteIP
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   int(sessionTTL.Seconds()),
		HttpOnly: true,
		Secure:   s.isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) registerRoutes() {
	// 引导、初始化与认证
	s.mux.HandleFunc("GET /api/v1/bootstrap", s.handleBootstrap)
	s.mux.HandleFunc("POST /api/v1/setup", s.handleSetup)
	s.mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	s.mux.HandleFunc("POST /api/v1/auth/logout", s.handleLogout)
	s.mux.HandleFunc("GET /api/v1/auth/csrf", s.requireAuth(s.handleGetCSRFToken))
	s.mux.HandleFunc("POST /api/v1/auth/password", s.requireAuth(s.handleChangePassword))
	s.mux.HandleFunc("GET /api/v1/auth/step-up", s.requireAuth(s.handleGetStepUpStatus))
	s.mux.HandleFunc("POST /api/v1/auth/step-up", s.requireAuth(s.handleStepUp))
	s.mux.HandleFunc("POST /api/v1/auth/step-up/passkey/begin", s.requireAuth(s.handleStepUpPasskeyBegin))
	s.mux.HandleFunc("POST /api/v1/auth/step-up/passkey/finish", s.requireAuth(s.handleStepUpPasskeyFinish))
	s.mux.HandleFunc("GET /api/v1/auth/totp", s.requireAuth(s.handleGetTOTPStatus))
	s.mux.HandleFunc("POST /api/v1/auth/totp/setup", s.requireMandatoryStepUp(s.handleBeginTOTPSetup))
	s.mux.HandleFunc("POST /api/v1/auth/totp/confirm", s.requireMandatoryStepUp(s.handleConfirmTOTPSetup))
	s.mux.HandleFunc("POST /api/v1/auth/totp/disable", s.requireAuth(s.handleDisableTOTP))
	s.mux.HandleFunc("GET /api/v1/auth/sessions", s.requireAuth(s.handleListSessions))
	s.mux.HandleFunc("DELETE /api/v1/auth/sessions/{id}", s.requireAuth(s.handleRevokeSession))
	s.mux.HandleFunc("GET /api/v1/auth/passkeys", s.requireAuth(s.handleListPasskeys))
	s.mux.HandleFunc("POST /api/v1/auth/passkeys/register/begin", s.requireMandatoryStepUp(s.handlePasskeyRegisterBegin))
	s.mux.HandleFunc("POST /api/v1/auth/passkeys/register/finish", s.requireMandatoryStepUp(s.handlePasskeyRegisterFinish))
	s.mux.HandleFunc("DELETE /api/v1/auth/passkeys/{id}", s.requireMandatoryStepUp(s.handleDeletePasskey))
	s.mux.HandleFunc("POST /api/v1/auth/passkeys/login/begin", s.handlePasskeyLoginBegin)
	s.mux.HandleFunc("POST /api/v1/auth/passkeys/login/finish", s.handlePasskeyLoginFinish)

	// 节点观测与控制
	s.mux.HandleFunc("GET /api/v1/nodes", s.requireReadScope(scopeNodesRead, s.handleListNodes))
	s.mux.HandleFunc("GET /api/v1/nodes/uptime", s.requireReadScope(scopeMetricsRead, s.handleNodesUptime))
	s.mux.HandleFunc("GET /api/v1/nodes/metrics/summary", s.requireReadScope(scopeMetricsRead, s.handleNodesMetricsSummary))
	s.mux.HandleFunc("GET /api/v1/nodes/backhaul", s.requireAuth(s.handleListNodesBackhaul))
	s.mux.HandleFunc("POST /api/v1/nodes/backhaul/refresh", s.requireAuth(s.handleRefreshNodesBackhaul))
	s.mux.HandleFunc("GET /api/v1/nodes/{id}", s.requireReadScope(scopeNodesRead, s.handleGetNode))
	s.mux.HandleFunc("PATCH /api/v1/nodes/{id}", s.requireAuth(s.handlePatchNode))
	s.mux.HandleFunc("PUT /api/v1/nodes/{id}", s.requireAuth(s.handlePatchNode))
	s.mux.HandleFunc("DELETE /api/v1/nodes/{id}", s.requireAuth(s.handleDeleteNode))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/token/rotate", s.requireStepUp(s.handleRotateNodeToken))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/terminal/ticket", s.requireStepUp(s.handleCreateTerminalTicket))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/geo/refresh", s.requireAuth(s.handleRefreshNodeGeo))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/migrate", s.requireAuth(s.handleMigrateNode))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/upgrade", s.requireStepUp(s.handleUpgradeNode))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/diag", s.requireAuth(s.handleNodeDiag))
	s.mux.HandleFunc("POST /api/v1/nodes/{id}/ops", s.requireAuth(s.handleNodeOps))
	s.mux.HandleFunc("GET /api/v1/nodes/{id}/metrics", s.requireReadScope(scopeMetricsRead, s.handleNodeMetrics))
	s.mux.HandleFunc("GET /api/v1/nodes/{id}/probes", s.requireReadScope(scopeProbesRead, s.handleNodeProbes))
	s.mux.HandleFunc("GET /api/v1/nodes/{id}/timeline", s.requireAuthOrReadScope(scopeEventsRead, s.handleNodeTimeline))
	s.mux.HandleFunc("PATCH /api/v1/nodes/batch", s.requireAuth(s.handleNodesBatch))
	s.mux.HandleFunc("POST /api/v1/nodes/batch-ops", s.requireAuth(s.handleNodesBatchOps))
	s.mux.HandleFunc("POST /api/v1/nodes/install-script", s.requireAuth(s.handleInstallScript))
	s.mux.HandleFunc("GET /api/v1/nodes/enroll-token", s.requireAuth(s.handleGetEnrollToken))
	s.mux.HandleFunc("POST /api/v1/nodes/enroll-token/rotate", s.requireAuth(s.handleRotateEnrollToken))

	// 声明式探测任务
	s.mux.HandleFunc("GET /api/v1/probes", s.requireReadScope(scopeProbesRead, s.handleListProbes))
	s.mux.HandleFunc("POST /api/v1/probes", s.requireAuth(s.handleCreateProbe))
	s.mux.HandleFunc("PUT /api/v1/probes/{id}", s.requireAuth(s.handleUpdateProbe))
	s.mux.HandleFunc("PATCH /api/v1/probes/{id}", s.requireAuth(s.handlePatchProbe))
	s.mux.HandleFunc("DELETE /api/v1/probes/{id}", s.requireAuth(s.handleDeleteProbe))
	s.mux.HandleFunc("GET /api/v1/probes/{id}/matrix", s.requireReadScope(scopeProbesRead, s.handleProbeMatrix))

	// 告警规则、渠道与事件
	s.mux.HandleFunc("GET /api/v1/alerts/rules", s.requireAuth(s.handleListAlertRules))
	s.mux.HandleFunc("POST /api/v1/alerts/rules", s.requireAuth(s.handleCreateAlertRule))
	s.mux.HandleFunc("PUT /api/v1/alerts/rules/{id}", s.requireAuth(s.handleUpdateAlertRule))
	s.mux.HandleFunc("PATCH /api/v1/alerts/rules/{id}", s.requireAuth(s.handlePatchAlertRule))
	s.mux.HandleFunc("DELETE /api/v1/alerts/rules/{id}", s.requireAuth(s.handleDeleteAlertRule))

	s.mux.HandleFunc("GET /api/v1/alerts/channels", s.requireAuth(s.handleListChannels))
	s.mux.HandleFunc("POST /api/v1/alerts/channels", s.requireAuth(s.handleCreateChannel))
	s.mux.HandleFunc("PUT /api/v1/alerts/channels/{id}", s.requireAuth(s.handleUpdateChannel))
	s.mux.HandleFunc("PATCH /api/v1/alerts/channels/{id}", s.requireAuth(s.handlePatchChannel))
	s.mux.HandleFunc("DELETE /api/v1/alerts/channels/{id}", s.requireAuth(s.handleDeleteChannel))
	s.mux.HandleFunc("POST /api/v1/alerts/channels/{id}/test", s.requireAuth(s.handleTestChannel))

	s.mux.HandleFunc("GET /api/v1/alerts/events", s.requireReadScope(scopeEventsRead, s.handleListAlertEvents))
	s.mux.HandleFunc("POST /api/v1/alerts/events/{id}/resolve", s.requireAuth(s.handleResolveAlertEvent))

	// 审计日志、主题包、事件 Hook、API Token 与系统设置
	s.mux.HandleFunc("GET /api/v1/audit-logs", s.requireAuth(s.handleListAudits))
	s.mux.HandleFunc("PATCH /api/v1/settings", s.requireAuth(s.handlePatchSettings))
	s.mux.HandleFunc("GET /api/v1/system/backup", s.requireAuth(s.handleSystemBackup))
	s.mux.HandleFunc("POST /api/v1/system/backup/restore", s.requireStepUp(s.handleUploadRestoreBackup))
	s.mux.HandleFunc("GET /api/v1/system/declarative", s.requireAuth(s.handleExportDeclarative))
	s.mux.HandleFunc("POST /api/v1/system/declarative", s.requireAuth(s.handleImportDeclarative))
	s.mux.HandleFunc("GET /api/v1/nodes/calendar.ics", s.requireAuthOrReadScope(scopeNodesRead, s.handleNodesICal))
	s.mux.HandleFunc("GET /api/v1/system/backups", s.requireAuth(s.handleListBackups))
	s.mux.HandleFunc("POST /api/v1/system/backups", s.requireAuth(s.handleCreateBackup))
	s.mux.HandleFunc("GET /api/v1/system/backups/remote", s.requireAuth(s.handleGetRemoteBackupConfig))
	s.mux.HandleFunc("PUT /api/v1/system/backups/remote", s.requireAuth(s.handleSaveRemoteBackupConfig))
	s.mux.HandleFunc("POST /api/v1/system/backups/remote/test", s.requireAuth(s.handleTestRemoteBackup))
	s.mux.HandleFunc("GET /api/v1/system/backups/{name}", s.requireAuth(s.handleDownloadBackupFile))
	s.mux.HandleFunc("POST /api/v1/system/backups/{name}/restore", s.requireStepUp(s.handleRestoreBackup))
	s.mux.HandleFunc("POST /api/v1/system/digest/send", s.requireAuth(s.handleSendDigestNow))

	// 公开状态事件公告板
	s.mux.HandleFunc("GET /api/v1/incidents", s.handleListIncidents)
	s.mux.HandleFunc("GET /feed.xml", s.handleIncidentsRSS)
	s.mux.HandleFunc("POST /api/v1/incidents", s.requireAuth(s.handleCreateIncident))
	s.mux.HandleFunc("PATCH /api/v1/incidents/{id}", s.requireAuth(s.handleUpdateIncident))
	s.mux.HandleFunc("DELETE /api/v1/incidents/{id}", s.requireAuth(s.handleDeleteIncident))
	s.mux.HandleFunc("GET /api/v1/system/latest-release", s.requireAuth(s.handleLatestRelease))
	s.mux.HandleFunc("POST /api/v1/system/upgrade", s.requireStepUp(s.handleSystemUpgrade))
	s.mux.HandleFunc("GET /api/v1/themes", s.handleListThemes)
	s.mux.HandleFunc("GET /api/v1/branding/assets", s.requireAuth(s.handleListBrandingAssets))
	s.mux.HandleFunc("POST /api/v1/branding/assets", s.requireAuth(s.handleUploadBrandingAsset))
	s.mux.HandleFunc("DELETE /api/v1/branding/assets/{name}", s.requireAuth(s.handleDeleteBrandingAsset))
	s.mux.HandleFunc("GET /branding/{name}", s.handleServeBrandingAsset)

	s.mux.HandleFunc("GET /api/v1/hooks", s.requireAuth(s.handleListHooks))
	s.mux.HandleFunc("POST /api/v1/hooks", s.requireAuth(s.handleCreateHook))
	s.mux.HandleFunc("PUT /api/v1/hooks/{id}", s.requireAuth(s.handleUpdateHook))
	s.mux.HandleFunc("DELETE /api/v1/hooks/{id}", s.requireAuth(s.handleDeleteHook))
	s.mux.HandleFunc("POST /api/v1/hooks/{id}/test", s.requireAuth(s.handleTestHook))
	s.mux.HandleFunc("GET /api/v1/hooks/{id}/deliveries", s.requireAuth(s.handleListHookDeliveries))

	s.mux.HandleFunc("GET /api/v1/tokens", s.requireAuth(s.handleListAPITokens))
	s.mux.HandleFunc("POST /api/v1/tokens", s.requireAuth(s.handleCreateAPIToken))
	s.mux.HandleFunc("DELETE /api/v1/tokens/{id}", s.requireAuth(s.handleRevokeAPIToken))

	// 外部主题静态资源
	s.mux.HandleFunc("GET /themes/{id}/{path...}", s.handleThemeAsset)
	s.mux.HandleFunc("GET /themes/{id}", s.handleThemeAsset)

	// Agent 一键安装脚本
	s.mux.HandleFunc("GET /install.sh", s.handleServeInstallScript)

	// 健康检查与就绪探针（无需认证，供 Docker/K8s/反向代理探活）
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /readyz", s.handleReadyz)

	// Prometheus 指标导出与 SSE 实时事件流
	s.mux.HandleFunc("GET /metrics", s.requireAuthOrReadScope(scopeMetricsRead, s.handlePrometheusMetrics))
	s.mux.HandleFunc("GET /api/v1/stream", s.handleStreamSSE)

	// WebSocket 通道
	s.mux.HandleFunc("/ws/agent", s.handleAgentWS)
	s.mux.HandleFunc("/ws/stream", s.handleStreamWS)
	s.mux.HandleFunc("/ws/terminal/{id}", s.handleTerminalWS)

	// 前端 SPA 静态托管（优先本地 -web 覆盖目录，默认回退内嵌 embed.FS）
	s.mux.HandleFunc("/", s.handleSPA)
}

func (s *Server) currentActorSession(r *http.Request) (string, string, bool) {
	if s.demoMode {
		return "demo", "demo-session", true
	}
	ck, err := r.Cookie(sessionCookieName)
	if err != nil || ck.Value == "" {
		return "", "", false
	}
	rawCookie := ck.Value
	cache := getRequestAuthCache(r)
	if cache != nil {
		cache.mu.Lock()
		if cache.sessionLoaded && cache.sessionCookie == rawCookie {
			actor, tokenHash, ok := cache.sessionActor, cache.sessionHash, cache.sessionOK
			cache.mu.Unlock()
			return actor, tokenHash, ok
		}
		cache.mu.Unlock()
	}
	actor, tokenHash, ok := s.core.ValidateAndTouchSessionWithMeta(rawCookie, sessionTTL, s.clientIP(r), r.UserAgent())
	if cache != nil {
		cache.mu.Lock()
		cache.sessionLoaded = true
		cache.sessionCookie = rawCookie
		cache.sessionActor = actor
		cache.sessionHash = tokenHash
		cache.sessionOK = ok
		cache.mu.Unlock()
	}
	return actor, tokenHash, ok
}

func (s *Server) currentActor(r *http.Request) (string, bool) {
	actor, _, ok := s.currentActorSession(r)
	return actor, ok
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, hasBearer := extractBearerToken(r); hasBearer {
			writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "该接口仅限管理员会话访问，不支持只读 API Token")
			return
		}
		if _, ok := s.currentActor(r); !ok {
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
			return
		}
		next(w, r)
	}
}

func (s *Server) recordAudit(actor, action, targetType, targetID, summary string) {
	item, err := s.core.AppendAudit(actor, action, targetType, targetID, summary)
	if err == nil {
		s.hub.BroadcastAudit(item)
	}
}

// ---------- 引导、首次初始化与认证 ----------

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	initOK, err := s.core.IsInitialized()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	site, err := s.core.GetSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	username, authed := s.currentActor(r)
	if !initOK {
		authed = false
		username = ""
	}
	passkeyEnabled := false
	if initOK && !s.demoMode {
		passkeyEnabled = s.core.HasAnyPasskeys()
	}
	writeOK(w, http.StatusOK, protocol.BootstrapPayload{
		Initialized:    initOK,
		Authenticated:  authed,
		Username:       username,
		Site:           site,
		Version:        version.Version,
		DemoMode:       s.demoMode,
		PasskeyEnabled: passkeyEnabled,
	})
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	var req protocol.SetupRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	if req.Username == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "管理员账号不能为空", "username")
		return
	}
	if len(req.Password) < 8 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "管理员密码长度至少 8 位", "password")
		return
	}

	sessionToken, enrollToken, site, err := s.core.SetupInitialSystem(req, sessionTTL)
	if errors.Is(err, core.ErrAlreadyInitialized) {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "系统已完成初始化，不可重复执行")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	sessionHash := core.HashToken(sessionToken)
	s.core.TouchSessionMeta(sessionHash, s.clientIP(r), r.UserAgent())
	csrfToken, _ := s.csrf.getOrCreate(sessionHash, sessionTTL)
	s.hub.InvalidateSettingsCache()
	s.invalidateNodesResponseCache()
	s.setSessionCookie(w, r, sessionToken)
	s.recordAudit(req.Username, "system.setup", "system", "bootstrap", fmt.Sprintf("完成系统首次初始化（管理员 %s，站点 %s）", req.Username, site.SiteName))
	writeOK(w, http.StatusCreated, map[string]any{
		"initialized":   true,
		"authenticated": true,
		"username":      req.Username,
		"enroll_token":  enrollToken,
		"site":          site,
		"csrf_token":    csrfToken,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("登录尝试过于频繁，请 %d 秒后再试", retrySec))
		return
	}

	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	username := strings.TrimSpace(body.Username)
	ok, err := s.core.VerifyLogin(username, body.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !ok {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "管理员账号或密码错误")
		return
	}

	totpEnabled, _, err := s.core.GetTOTPStatus(username)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	usedRecovery := false
	if totpEnabled {
		if strings.TrimSpace(body.TOTPCode) == "" {
			writeOK(w, http.StatusOK, map[string]any{
				"username":      username,
				"authenticated": false,
				"requires_totp": true,
			})
			return
		}
		var totpOK bool
		usedRecovery, totpOK, err = s.core.VerifyTOTPOrRecovery(username, body.TOTPCode, now)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		if !totpOK {
			s.loginLimiter.recordFailure(ip, now)
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "两步验证码或恢复码错误")
			return
		}
	}

	s.loginLimiter.reset(ip)
	token, err := s.core.CreateSessionWithMeta(username, ip, r.UserAgent(), sessionTTL)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	csrfToken, _ := s.csrf.getOrCreate(core.HashToken(token), sessionTTL)
	s.setSessionCookie(w, r, token)
	loginSummary := fmt.Sprintf("管理员 %s 登录控制面", username)
	if usedRecovery {
		loginSummary = fmt.Sprintf("管理员 %s 使用一次性恢复码通过两步验证登录控制面", username)
	} else if totpEnabled {
		loginSummary = fmt.Sprintf("管理员 %s 通过 TOTP 两步验证登录控制面", username)
	}
	s.recordAudit(username, "auth.login", "auth", username, loginSummary)
	writeOK(w, http.StatusOK, map[string]any{"username": username, "authenticated": true, "csrf_token": csrfToken})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	if ck, err := r.Cookie(sessionCookieName); err == nil {
		_ = s.core.DeleteSession(ck.Value)
		hash := core.HashToken(ck.Value)
		s.stepUp.revoke(hash)
		s.csrf.revoke(hash)
		s.terminalTickets.revokeSession(hash)
		s.hub.DisconnectStreamBySession(hash)
		s.sseStreams.disconnectBySession(hash)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
	if actor != "" {
		s.recordAudit(actor, "auth.logout", "auth", actor, "管理员退出登录并清除会话 Cookie")
	}
	writeOK(w, http.StatusOK, map[string]bool{"authenticated": false})
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", retrySec))
		return
	}
	var body struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	if len(body.NewPassword) < 8 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "新密码长度至少 8 位", "new_password")
		return
	}
	var curSession string
	if ck, err := r.Cookie(sessionCookieName); err == nil {
		curSession = ck.Value
	}
	if err := s.core.ChangePassword(actor, body.OldPassword, body.NewPassword, curSession); err != nil {
		if errors.Is(err, core.ErrInvalidCredentials) {
			s.loginLimiter.recordFailure(ip, now)
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "当前密码不正确", "old_password")
			return
		}
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.loginLimiter.reset(ip)
	keepHash := ""
	if curSession != "" {
		keepHash = core.HashToken(curSession)
	}
	s.csrf.revokeOthers(keepHash)
	s.hub.DisconnectOtherStreams(keepHash)
	s.sseStreams.disconnectOtherSessions(keepHash)
	s.recordAudit(actor, "auth.password_change", "auth", actor, "更新管理员访问密码并清理旧会话")
	writeOK(w, http.StatusOK, map[string]bool{"updated": true})
}

// ---------- 节点接口 ----------

func (s *Server) invalidateNodesResponseCache() {
	if s.nodesResponseCache != nil {
		s.nodesResponseCache.Invalidate()
	}
}

func (s *Server) snapshotNodes(applyMask, maskIP, maskBilling, maskConns bool) ([]protocol.NodeItem, error) {
	if s.snapshotNodesFn != nil {
		return s.snapshotNodesFn(applyMask, maskIP, maskBilling, maskConns)
	}
	return s.hub.SnapshotNodes(applyMask, maskIP, maskBilling, maskConns)
}

func (s *Server) handleListNodes(w http.ResponseWriter, r *http.Request) {
	_, authed := s.currentActor(r)
	applyMask := !authed && !s.hasValidBearerScope(r, scopeNodesRead)
	site, _ := s.core.GetSettings()
	key := makeNodesResponseCacheKey(applyMask, site.MaskIPOnPublic, site.MaskBillingOnPublic, site.MaskConnsOnPublic)
	payload, err := s.nodesResponseCache.getOrLoad(key, func() (nodesResponsePayload, error) {
		nodes, err := s.snapshotNodes(key.applyMask, key.maskIP, key.maskBilling, key.maskConns)
		if err != nil {
			return nodesResponsePayload{}, err
		}
		return encodeNodesResponse(nodes)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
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

func (s *Server) handleGetNode(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	_, authed := s.currentActor(r)
	applyMask := !authed && !s.hasValidBearerScope(r, scopeNodesRead)
	site, _ := s.core.GetSettings()
	target, err := s.hub.SnapshotNode(id, applyMask, site.MaskIPOnPublic, site.MaskBillingOnPublic, site.MaskConnsOnPublic)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if target == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}

	allProbes, _ := s.core.ListProbes()
	matchedProbes := []protocol.ProbeTask{}
	for _, p := range allProbes {
		if matcher.Matches(target.Group, target.Tags, p.Selector) {
			matchedProbes = append(matchedProbes, p)
		}
	}

	matchedRules := []protocol.AlertRule{}
	if authed {
		allRules, _ := s.core.ListAlertRules()
		for _, rule := range allRules {
			if matcher.Matches(target.Group, target.Tags, rule.Selector) {
				matchedRules = append(matchedRules, rule)
			}
		}
	}

	writeOK(w, http.StatusOK, map[string]any{
		"node":   target,
		"probes": matchedProbes,
		"rules":  matchedRules,
	})
}

func (s *Server) handleDeleteNode(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	s.hub.EvictNode(id)
	if err := s.core.DeleteNode(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.invalidateNodesResponseCache()
	s.metricsSummaryCache.Invalidate()
	s.invalidateAllTSReadCaches()
	s.recordAudit(actor, "node.delete", "node", id, fmt.Sprintf("移除节点资产 %s (%s)", node.Name, id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleMigrateNode(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	targetID := r.PathValue("id")
	var body struct {
		SourceID     string `json:"source_id"`
		DeleteSource bool   `json:"delete_source"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "参数格式错误")
		return
	}
	body.SourceID = strings.TrimSpace(body.SourceID)
	if body.SourceID == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "source_id 必填", "source_id")
		return
	}
	if body.SourceID == targetID {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "源节点与目标节点不能相同")
		return
	}
	_ = s.hub.FlushDirty()
	srcNode, _ := s.core.GetNode(body.SourceID)
	if srcNode == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "源节点不存在")
		return
	}
	dstNode, _ := s.core.GetNode(targetID)
	if dstNode == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "目标节点不存在")
		return
	}
	if err := s.core.MigrateNodeData(body.SourceID, targetID, body.DeleteSource); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
		return
	}
	if tsErr := s.ts.MigrateNodeHistory(body.SourceID, targetID); tsErr != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "迁移时序历史失败: "+tsErr.Error())
		return
	}
	s.uptimeCache.Invalidate()
	s.metricsSummaryCache.Invalidate()
	s.invalidateAllTSReadCaches()
	if body.DeleteSource {
		s.hub.EvictNode(body.SourceID)
	}
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	_ = s.hub.PushConfigToNode(targetID)
	s.recordAudit(actor, "node.migrate", "node", targetID, fmt.Sprintf("将旧节点 %s 资产、账本与监控历史迁移至 %s（移除旧节点=%v）", srcNode.Name, dstNode.Name, body.DeleteSource))
	writeOK(w, http.StatusOK, map[string]any{
		"source_id":      body.SourceID,
		"target_id":      targetID,
		"source_name":    srcNode.Name,
		"target_name":    dstNode.Name,
		"deleted_source": body.DeleteSource,
	})
}

func (s *Server) metricsSummaryQueryFn() func(from, to int64) (map[string]ts.NodeMetricsSummary, error) {
	if s.queryNodesMetricsSummary != nil {
		return s.queryNodesMetricsSummary
	}
	return s.ts.QueryNodesMetricsSummary
}

func (s *Server) handleNodesMetricsSummary(w http.ResponseWriter, r *http.Request) {
	now := time.Now().Unix()
	toTS := queryInt64(r, "to", now)
	fromTS := queryInt64(r, "from", toTS-4*3600)

	if fromTS > toTS {
		writeOK(w, http.StatusOK, map[string]protocol.NodeMetricsSummary{})
		return
	}
	const maxMetricsWindowSec = 90 * 24 * 3600
	if toTS > math.MinInt64+maxMetricsWindowSec && fromTS < toTS-maxMetricsWindowSec {
		fromTS = toTS - maxMetricsWindowSec
	}

	payload, err := s.metricsSummaryCache.getOrLoad(fromTS, toTS, func(qFrom, qTo int64) (map[string]protocol.NodeMetricsSummary, error) {
		var (
			nodes []protocol.NodeItem
			err   error
		)
		if s.hub != nil {
			nodes, err = s.hub.CachedNodes()
		} else {
			nodes, err = s.core.ListNodes()
		}
		if err != nil {
			return nil, err
		}
		if len(nodes) == 0 {
			return map[string]protocol.NodeMetricsSummary{}, nil
		}

		rawSummaries, err := s.metricsSummaryQueryFn()(qFrom, qTo)
		if err != nil {
			return nil, err
		}

		out := make(map[string]protocol.NodeMetricsSummary, len(rawSummaries))
		for _, node := range nodes {
			raw, ok := rawSummaries[node.ID]
			if !ok {
				continue
			}
			ramPct := 0.0
			if node.MemTotal > 0 {
				ramPct = math.Round((raw.RAMUsedAvg/float64(node.MemTotal))*1000) / 10
			}
			out[node.ID] = protocol.NodeMetricsSummary{
				CPUAvg:       math.Round(raw.CPUAvg*10) / 10,
				RAMPctAvg:    ramPct,
				NetInBpsAvg:  math.Round(raw.NetInBpsAvg*10) / 10,
				NetOutBpsAvg: math.Round(raw.NetOutBpsAvg*10) / 10,
			}
		}
		return out, nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) lookupNodeMeta(id string) (*protocol.NodeItem, error) {
	if s.hub != nil {
		return s.hub.CachedNode(id)
	}
	return s.core.GetNode(id)
}

func (s *Server) invalidateProbeReadCaches() {
	s.nodeProbesCache.Invalidate()
	s.probeMatrixCache.Invalidate()
}

func (s *Server) invalidateAllTSReadCaches() {
	s.nodeMetricsCache.Invalidate()
	s.nodeProbesCache.Invalidate()
	s.probeMatrixCache.Invalidate()
}

func (s *Server) nodeMetricsQueryFn() func(nodeID string, memTotal, diskTotal int64, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	if s.queryNodeMetrics != nil {
		return s.queryNodeMetrics
	}
	return s.ts.QueryMetrics
}

func (s *Server) nodeProbesQueryFn() func(nodeID string, taskIDs []string, fromTS, toTS, stepSec int64) (map[string]ts.NodeProbeSeries, error) {
	if s.queryNodeProbes != nil {
		return s.queryNodeProbes
	}
	return s.ts.QueryNodeProbes
}

func (s *Server) probeMatrixQueryFn() func(taskID string, fromTS, toTS int64, opts ts.ProbeTaskStatsOptions) (map[string]ts.ProbeTaskNodeSeries, error) {
	if s.queryProbeMatrix != nil {
		return s.queryProbeMatrix
	}
	return s.ts.QueryProbeTaskStatsWithOptions
}

func (s *Server) handleNodeMetrics(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	node, err := s.lookupNodeMeta(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	now := time.Now().Unix()
	toTS := queryInt64(r, "to", now)
	fromTS := queryInt64(r, "from", toTS-4*3600)
	stepSec := queryInt64(r, "step", 0)
	if stepSec < 0 {
		stepSec = 0
	}

	if fromTS > toTS {
		writeOK(w, http.StatusOK, []protocol.MetricPoint{})
		return
	}
	if toTS > math.MinInt64+maxTSReadWindowSec && fromTS < toTS-maxTSReadWindowSec {
		fromTS = toTS - maxTSReadWindowSec
	}

	_, authed := s.currentActor(r)
	maskConns := false
	if !authed && !s.hasValidBearerScope(r, scopeMetricsRead) {
		site, _ := s.core.GetSettings()
		maskConns = site.MaskConnsOnPublic
	}

	qFrom, qTo := quantizeMetricsSummaryWindow(fromTS, toTS)
	key := nodeMetricsCacheKey{
		nodeID:    id,
		fromTS:    qFrom,
		toTS:      qTo,
		stepSec:   stepSec,
		maskConns: maskConns,
	}

	payload, err := s.nodeMetricsCache.getOrLoad(key, func() ([]byte, error) {
		pts, err := s.nodeMetricsQueryFn()(id, node.MemTotal, node.DiskTotal, qFrom, qTo, stepSec)
		if err != nil {
			return nil, err
		}
		if pts == nil {
			pts = []protocol.MetricPoint{}
		}
		if maskConns {
			for i := range pts {
				pts[i].TCPConns = 0
				pts[i].UDPConns = 0
			}
		}
		return encodeAPIJSON(pts)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) handleNodeProbes(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	node, err := s.lookupNodeMeta(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	now := time.Now().Unix()
	toTS := queryInt64(r, "to", now)
	fromTS := queryInt64(r, "from", toTS-4*3600)
	stepSec := queryInt64(r, "step", 0)
	if stepSec < 0 {
		stepSec = 0
	}
	taskFilter := r.URL.Query().Get("task_id")

	if fromTS > toTS {
		writeOK(w, http.StatusOK, []protocol.ProbeSeries{})
		return
	}
	if toTS > math.MinInt64+maxTSReadWindowSec && fromTS < toTS-maxTSReadWindowSec {
		fromTS = toTS - maxTSReadWindowSec
	}

	qFrom, qTo := quantizeMetricsSummaryWindow(fromTS, toTS)
	key := nodeProbesCacheKey{
		nodeID:     id,
		taskFilter: taskFilter,
		fromTS:     qFrom,
		toTS:       qTo,
		stepSec:    stepSec,
	}

	payload, err := s.nodeProbesCache.getOrLoad(key, func() ([]byte, error) {
		allProbes, _ := s.core.ListProbes()
		matchedProbes := make([]protocol.ProbeTask, 0, len(allProbes))
		taskIDs := make([]string, 0, len(allProbes))
		for _, p := range allProbes {
			if taskFilter != "" && p.ID != taskFilter {
				continue
			}
			if !matcher.Matches(node.Group, node.Tags, p.Selector) {
				continue
			}
			matchedProbes = append(matchedProbes, p)
			taskIDs = append(taskIDs, p.ID)
		}

		series := make([]protocol.ProbeSeries, 0, len(matchedProbes))
		if len(taskIDs) == 0 {
			return encodeAPIJSON(series)
		}

		byTask, err := s.nodeProbesQueryFn()(id, taskIDs, qFrom, qTo, stepSec)
		if err != nil {
			return nil, err
		}

		for _, p := range matchedProbes {
			st := byTask[p.ID]
			pts := st.Points
			if pts == nil {
				pts = []protocol.ProbeSeriesPoint{}
			}
			series = append(series, protocol.ProbeSeries{
				TaskID:       p.ID,
				Name:         p.Name,
				Kind:         p.Kind,
				AvgMs:        st.AvgMs,
				LossPct:      st.LossPct,
				CertDaysLeft: s.hub.CertDaysFor(id, p.ID),
				Points:       pts,
			})
		}
		return encodeAPIJSON(series)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) handleNodeTimeline(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	node, err := s.lookupNodeMeta(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	limit := int(queryInt64(r, "limit", 50))
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	events, _ := s.core.ListAlertEventsByNode(id, limit)
	var audits []protocol.AuditLogItem
	if _, hasBearer := extractBearerToken(r); !hasBearer {
		if _, isAdmin := s.currentActor(r); isAdmin {
			audits, _ = s.core.ListAuditLogsByTarget(id, node.Name, limit)
		}
	}

	items := []protocol.TimelineItem{}
	for _, ev := range events {
		sev := "ok"
		tsVal := ev.StartedAt
		if ev.Status == "firing" {
			sev = "danger"
		} else if ev.ResolvedAt > 0 {
			tsVal = ev.ResolvedAt
		}
		items = append(items, protocol.TimelineItem{
			ID:       ev.ID,
			Kind:     "alert",
			Title:    ev.RuleName,
			Detail:   ev.Message,
			Severity: sev,
			TS:       tsVal,
		})
	}
	for _, a := range audits {
		items = append(items, protocol.TimelineItem{
			ID:       fmt.Sprintf("audit-%d", a.ID),
			Kind:     "audit",
			Title:    "操作审计 · " + a.Action,
			Detail:   a.Actor + ": " + a.Summary,
			Severity: "info",
			TS:       a.CreatedAt,
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].TS > items[j].TS })
	if len(items) > limit {
		items = items[:limit]
	}
	writeOK(w, http.StatusOK, items)
}

func (s *Server) handleUpgradeNode(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	var body struct {
		Version   string `json:"version"`
		URL       string `json:"url"`
		SHA256    string `json:"sha256"`
		Signature string `json:"signature"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Version = strings.TrimSpace(body.Version)
	body.URL = strings.TrimSpace(body.URL)
	body.SHA256 = strings.ToLower(strings.TrimSpace(body.SHA256))
	if body.Version == "" || body.URL == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "version 与 url 必填")
		return
	}
	parsedURL, parseErr := url.Parse(body.URL)
	if parseErr != nil || parsedURL.Host == "" || (parsedURL.Scheme != "https" && !(netutil.AllowPrivateWebhooks() && parsedURL.Scheme == "http")) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "升级包 URL 必须为合法 https:// 地址", "url")
		return
	}
	if len(body.SHA256) != 64 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "sha256 必须为 64 位十六进制校验和", "sha256")
		return
	}
	err = s.hub.SendUpgrade(id, protocol.AgentUpgradeMessage{
		Type:      "agent.upgrade",
		Version:   body.Version,
		URL:       body.URL,
		SHA256:    strings.TrimSpace(body.SHA256),
		Signature: strings.TrimSpace(body.Signature),
	})
	if errors.Is(err, hub.ErrAgentOffline) {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "目标节点当前不在线，无法下发升级指令")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "node.upgrade", "node", id, fmt.Sprintf("向节点 %s 下发 Agent 升级指令 (%s)", node.Name, body.Version))
	writeOK(w, http.StatusOK, map[string]string{
		"node_id": id,
		"version": body.Version,
		"status":  "dispatched",
	})
}

func (s *Server) handleNodeDiag(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	var body struct {
		Kind       string `json:"kind"`
		Target     string `json:"target"`
		TimeoutSec int    `json:"timeout_sec"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	if err := diag.ValidateTarget(body.Kind, body.Target); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
		return
	}
	timeoutSec := body.TimeoutSec
	if timeoutSec <= 0 || timeoutSec > 25 {
		timeoutSec = 15
	}
	reqID := "diag-" + core.RandomHex(6)
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(timeoutSec+3)*time.Second)
	defer cancel()

	res, err := s.hub.RunNodeDiag(ctx, id, protocol.AgentDiagRequest{
		ID:         reqID,
		Kind:       strings.ToLower(strings.TrimSpace(body.Kind)),
		Target:     strings.TrimSpace(body.Target),
		TimeoutSec: timeoutSec,
	})
	if errors.Is(err, hub.ErrAgentOffline) {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "目标节点当前不在线，无法发起实时诊断")
		return
	}
	if err != nil {
		writeErr(w, http.StatusGatewayTimeout, protocol.ErrInternal, fmt.Sprintf("诊断超时或失败: %v", err))
		return
	}
	if res.Kind == "route" && res.OK && strings.TrimSpace(res.Output) != "" {
		s.recordManualBackhaulOutput(id, node.Name, res.Output)
	}
	s.recordAudit(actor, "node.diag", "node", id, fmt.Sprintf("在节点 %s 执行 %s 诊断 (%s)", node.Name, strings.ToUpper(res.Kind), res.Target))
	writeOK(w, http.StatusOK, res)
}

func (s *Server) uptimeLoader() func(int) (map[string]protocol.NodeUptimeSummary, error) {
	if s.queryNodesUptime != nil {
		return s.queryNodesUptime
	}
	return s.ts.QueryNodesUptime
}

func (s *Server) handleNodesUptime(w http.ResponseWriter, r *http.Request) {
	days := normalizeUptimeDays(int(queryInt64(r, "days", 30)))
	payload, err := s.uptimeCache.getOrLoad(days, s.uptimeLoader())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) handleNodeOps(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	var body struct {
		Action     string `json:"action"`
		Target     string `json:"target"`
		TimeoutSec int    `json:"timeout_sec"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	if err := ops.Validate(body.Action, body.Target); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
		return
	}
	if strings.EqualFold(strings.TrimSpace(body.Action), "service_restart") {
		if !s.checkStepUp(w, r) {
			return
		}
	}
	timeoutSec := body.TimeoutSec
	if timeoutSec <= 0 || timeoutSec > 25 {
		timeoutSec = 12
	}
	reqID := "ops-" + core.RandomHex(6)
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(timeoutSec+3)*time.Second)
	defer cancel()

	res, err := s.hub.RunNodeOps(ctx, id, protocol.AgentOpsRequest{
		ID:         reqID,
		Action:     strings.ToLower(strings.TrimSpace(body.Action)),
		Target:     strings.TrimSpace(body.Target),
		TimeoutSec: timeoutSec,
	})
	if errors.Is(err, hub.ErrAgentOffline) {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "目标节点当前不在线，无法执行远程指令")
		return
	}
	if err != nil {
		writeErr(w, http.StatusGatewayTimeout, protocol.ErrInternal, fmt.Sprintf("指令执行超时或失败: %v", err))
		return
	}
	summary := fmt.Sprintf("在节点 %s 执行受控指令 %s", node.Name, res.Action)
	if res.Target != "" {
		summary += " (" + res.Target + ")"
	}
	s.recordAudit(actor, "node.ops", "node", id, summary)
	writeOK(w, http.StatusOK, res)
}

func (s *Server) handleSystemBackup(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	_ = s.hub.FlushDirty()
	tmpFile := filepath.Join(os.TempDir(), fmt.Sprintf("beacon-core-backup-%s.db", core.RandomHex(6)))
	defer os.Remove(tmpFile)
	if err := s.core.Backup(tmpFile); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, fmt.Sprintf("生成数据库快照失败: %v", err))
		return
	}
	f, err := os.Open(tmpFile)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	defer f.Close()
	fileName := fmt.Sprintf("beacon-core-%s.db", time.Now().Format("20060102-150405"))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, fileName))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
	s.recordAudit(actor, "system.backup", "system", "core.db", "下载控制面 SQLite 在线备份快照")
}

func (s *Server) handlePatchNode(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var patch core.NodePatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "参数格式错误")
		return
	}
	updated, configChanged, err := s.core.UpdateNode(id, patch)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if updated == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	if patch.SortOrder == nil {
		s.hub.UpdateCachedNode(*updated)
	} else {
		s.hub.InvalidateNodesCache()
	}
	s.invalidateNodesResponseCache()
	s.invalidateAllTSReadCaches()
	if patch.TrafficInUsed != nil || patch.TrafficOutUsed != nil || (patch.TrafficUsed != nil && *patch.TrafficUsed >= 0) {
		_ = s.hub.CalibrateTrafficDirectional(id, patch.TrafficInUsed, patch.TrafficOutUsed, patch.TrafficUsed, updated.TrafficLimitType, updated.TrafficResetDay)
	} else if patch.TrafficResetDay != nil {
		_ = s.hub.SyncTrafficResetDay(id, updated.TrafficResetDay)
	}
	if configChanged {
		_ = s.hub.PushConfigToNode(id)
	}
	s.recordAudit(actor, "node.update", "node", id, fmt.Sprintf("更新节点 %s 自定义配置", updated.Name))

	if snap, err := s.hub.SnapshotNode(id, false, false, false); err == nil && snap != nil {
		writeOK(w, http.StatusOK, snap)
		return
	}
	writeOK(w, http.StatusOK, updated)
}

func (s *Server) handleNodesBatch(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var patch core.NodeBatchPatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "参数格式错误")
		return
	}
	if len(patch.IDs) == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "ids 不能为空", "ids")
		return
	}
	if err := s.core.BatchUpdateNodes(patch); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	s.invalidateAllTSReadCaches()
	if patch.TrafficResetDay != nil {
		_ = s.hub.SyncTrafficResetDayBatch(patch.IDs, *patch.TrafficResetDay)
	}
	if patch.Group != nil || patch.Tags != nil {
		s.hub.SyncAgents(patch.IDs)
	}
	auditSummary := fmt.Sprintf("批量更新 %d 台节点配置", len(patch.IDs))
	if patch.RenewCycle {
		auditSummary = fmt.Sprintf("批量按周期续期 %d 台节点到期时间", len(patch.IDs))
	}
	s.recordAudit(actor, "node.batch_update", "node", strings.Join(patch.IDs, ","), auditSummary)
	writeOK(w, http.StatusOK, map[string]int{"updated": len(patch.IDs)})
}

func (s *Server) handleGetEnrollToken(w http.ResponseWriter, r *http.Request) {
	info, err := s.core.GetActiveEnrollTokenInfo()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, info)
}

func (s *Server) handleRotateEnrollToken(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		TTLSec  int64 `json:"ttl_sec"`
		MaxUses int   `json:"max_uses"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
			return
		}
	}
	if body.TTLSec < 0 || body.MaxUses < 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "ttl_sec 与 max_uses 不能为负数")
		return
	}
	info, err := s.core.RotateEnrollTokenWithOptions(body.TTLSec, body.MaxUses)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	summary := "轮换 Agent 注册密钥并吊销旧注册令牌"
	if info.ExpiresAt > 0 || info.MaxUses > 0 {
		summary = fmt.Sprintf("轮换 Agent 注册密钥并吊销旧令牌（ttl_sec=%d, max_uses=%d）", body.TTLSec, info.MaxUses)
	}
	s.recordAudit(actor, "token.rotate", "enroll_token", "active", summary)
	writeOK(w, http.StatusOK, info)
}

func (s *Server) handleRotateNodeToken(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	newToken, err := s.core.RotateNodeToken(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.EvictNode(id)
	s.invalidateNodesResponseCache()
	s.recordAudit(actor, "node.token_rotate", "node", id, fmt.Sprintf("轮换节点 %s (%s) 通信凭证并断开旧会话", node.Name, id))
	writeOK(w, http.StatusOK, map[string]any{
		"node_id":    id,
		"node_token": newToken,
		"evicted":    true,
	})
}

func (s *Server) handleInstallScript(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ServerURL string   `json:"server_url"`
		Group     string   `json:"group"`
		Tags      []string `json:"tags"`
		Docker    bool     `json:"docker"`
		Services  []string `json:"services"`
		Thermal   bool     `json:"thermal"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
			return
		}
	}

	rawSrv := strings.TrimSpace(body.ServerURL)
	var srv string
	if rawSrv == "" {
		host := sanitizeInstallHost(r.Host)
		if host == "" {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求 Host 无效")
			return
		}
		scheme := "http"
		if s.isHTTPSRequest(r) {
			scheme = "https"
		}
		validated, err := validateInstallServerURL(fmt.Sprintf("%s://%s", scheme, host))
		if err != nil {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
			return
		}
		srv = validated
	} else {
		validated, err := validateInstallServerURL(rawSrv)
		if err != nil {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
			return
		}
		srv = validated
	}

	grp := strings.TrimSpace(body.Group)
	if grp == "" {
		grp = "default"
	}
	if !isValidInstallIdent(grp) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "分组名称包含非法字符")
		return
	}

	var cleanTags []string
	for _, t := range body.Tags {
		if ts := strings.TrimSpace(t); ts != "" {
			if !isValidInstallIdent(ts) {
				writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "标签包含非法字符")
				return
			}
			cleanTags = append(cleanTags, ts)
		}
	}

	var cleanSvcs []string
	for _, sv := range body.Services {
		if sName := strings.TrimSpace(sv); sName != "" {
			if !isValidInstallService(sName) {
				writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "服务名称包含非法字符")
				return
			}
			cleanSvcs = append(cleanSvcs, sName)
		}
	}

	tok, err := s.core.GetOrCreateEnrollToken()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	args := []string{
		"agent",
		"--server", posixShellQuote(srv),
		"--token", posixShellQuote(tok),
		"--group", posixShellQuote(grp),
	}
	if len(cleanTags) > 0 {
		args = append(args, "--tags", posixShellQuote(strings.Join(cleanTags, ",")))
	}
	if body.Docker {
		args = append(args, "--docker")
	}
	if len(cleanSvcs) > 0 {
		args = append(args, "--services", posixShellQuote(strings.Join(cleanSvcs, ",")))
	}
	if body.Thermal {
		args = append(args, "--thermal")
	}

	cmd := fmt.Sprintf("curl -fsSL %s | sh -s -- %s", posixShellQuote(srv+"/install.sh"), strings.Join(args, " "))
	writeOK(w, http.StatusOK, map[string]string{
		"command":      cmd,
		"enroll_token": tok,
	})
}

// ---------- 探测任务 ----------

func (s *Server) handleListProbes(w http.ResponseWriter, r *http.Request) {
	probes, err := s.core.ListProbes()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, probes)
}

func (s *Server) handleCreateProbe(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body protocol.ProbeTask
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Target = strings.TrimSpace(body.Target)
	if body.Name == "" || body.Target == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "任务名称和探测目标必填")
		return
	}
	switch strings.ToLower(body.Kind) {
	case "icmp", "tcp", "http", "tls", "dns", "ws":
		body.Kind = strings.ToLower(body.Kind)
	default:
		body.Kind = "tcp"
	}
	switch strings.ToLower(strings.TrimSpace(body.IPFamily)) {
	case "ipv4", "ipv6":
		body.IPFamily = strings.ToLower(strings.TrimSpace(body.IPFamily))
	default:
		body.IPFamily = "auto"
	}
	body.ID = "probe-" + core.RandomHex(5)
	body.Enabled = true
	body.CreatedAt = time.Now().Unix()

	if err := s.core.CreateProbe(body); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	_ = s.core.BumpAllConfigVersions()
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	s.invalidateProbeReadCaches()
	s.hub.SyncAllAgents()
	s.recordAudit(actor, "probe.create", "probe", body.ID, fmt.Sprintf("新增 %s 探测任务 %s (%s)", strings.ToUpper(body.Kind), body.Name, body.Target))
	writeOK(w, http.StatusCreated, body)
}

func (s *Server) handleUpdateProbe(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	existing, err := s.core.GetProbe(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if existing == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "探测任务不存在")
		return
	}
	var body struct {
		Name        string                 `json:"name"`
		Kind        string                 `json:"kind"`
		Target      string                 `json:"target"`
		IPFamily    string                 `json:"ip_family"`
		IntervalSec int                    `json:"interval_sec"`
		TimeoutMs   int                    `json:"timeout_ms"`
		Selector    *protocol.SelectorRule `json:"selector"`
		Enabled     *bool                  `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	updated := *existing
	if name := strings.TrimSpace(body.Name); name != "" {
		updated.Name = name
	}
	if target := strings.TrimSpace(body.Target); target != "" {
		updated.Target = target
	}
	if body.Kind != "" {
		switch strings.ToLower(body.Kind) {
		case "icmp", "tcp", "http", "tls", "dns", "ws":
			updated.Kind = strings.ToLower(body.Kind)
		default:
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的探测类型", "kind")
			return
		}
	}
	if body.IPFamily != "" {
		switch strings.ToLower(strings.TrimSpace(body.IPFamily)) {
		case "auto", "ipv4", "ipv6":
			updated.IPFamily = strings.ToLower(strings.TrimSpace(body.IPFamily))
		default:
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的 IP 协议族", "ip_family")
			return
		}
	}
	if body.IntervalSec > 0 {
		updated.IntervalSec = body.IntervalSec
	}
	if body.TimeoutMs > 0 {
		updated.TimeoutMs = body.TimeoutMs
	}
	if body.Selector != nil {
		updated.Selector = *body.Selector
	}
	if body.Enabled != nil {
		updated.Enabled = *body.Enabled
	}

	ok, err := s.core.UpdateProbe(updated)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !ok {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "探测任务不存在")
		return
	}
	_ = s.core.BumpAllConfigVersions()
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	s.invalidateProbeReadCaches()
	s.hub.SyncAllAgents()
	s.recordAudit(actor, "probe.update", "probe", id, fmt.Sprintf("更新 %s 探测任务 %s (%s)", strings.ToUpper(updated.Kind), updated.Name, updated.Target))
	writeOK(w, http.StatusOK, updated)
}

func (s *Server) handlePatchProbe(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Enabled == nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "缺少 enabled 字段")
		return
	}
	if err := s.core.SetProbeEnabled(id, *body.Enabled); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	_ = s.core.BumpAllConfigVersions()
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	s.invalidateProbeReadCaches()
	s.hub.SyncAllAgents()
	s.recordAudit(actor, "probe.patch", "probe", id, fmt.Sprintf("切换探测任务 %s 启用状态为 %v", id, *body.Enabled))
	writeOK(w, http.StatusOK, map[string]any{"id": id, "enabled": *body.Enabled})
}

func (s *Server) handleDeleteProbe(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	if err := s.core.DeleteProbe(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	_ = s.core.BumpAllConfigVersions()
	s.hub.InvalidateNodesCache()
	s.invalidateNodesResponseCache()
	s.invalidateProbeReadCaches()
	s.hub.SyncAllAgents()
	s.recordAudit(actor, "probe.delete", "probe", id, fmt.Sprintf("删除探测任务 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleProbeMatrix(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	probe, err := s.core.GetProbe(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if probe == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "探测任务不存在")
		return
	}

	now := time.Now().Unix()
	toTS := queryInt64(r, "to", now)
	fromTS := queryInt64(r, "from", toTS-4*3600)
	stepSec := queryInt64(r, "step", 0)
	isCSV := strings.EqualFold(r.URL.Query().Get("format"), "csv")
	if isCSV || stepSec < 0 {
		stepSec = 0
	}

	if fromTS <= toTS && toTS > math.MinInt64+maxTSReadWindowSec && fromTS < toTS-maxTSReadWindowSec {
		fromTS = toTS - maxTSReadWindowSec
	}

	loadMatrix := func(qFrom, qTo int64) ([]byte, error) {
		nodes, err := s.hub.SnapshotNodes(false, false, false, false)
		if err != nil {
			return nil, err
		}
		matchedNodes := make([]protocol.NodeItem, 0, len(nodes))
		matchedNodeIDs := make([]string, 0, len(nodes))
		for _, n := range nodes {
			if !matcher.Matches(n.Group, n.Tags, probe.Selector) {
				continue
			}
			matchedNodes = append(matchedNodes, n)
			matchedNodeIDs = append(matchedNodeIDs, n.ID)
		}

		var byNode map[string]ts.ProbeTaskNodeSeries
		if len(matchedNodeIDs) > 0 && qFrom <= qTo {
			byNode, err = s.probeMatrixQueryFn()(id, qFrom, qTo, ts.ProbeTaskStatsOptions{
				NodeIDs:       matchedNodeIDs,
				StepSec:       stepSec,
				IncludePoints: !isCSV,
			})
			if err != nil {
				return nil, err
			}
		}

		items := make([]protocol.ProbeMatrixItem, 0, len(matchedNodes))
		for _, n := range matchedNodes {
			st := byNode[n.ID]
			var pts []protocol.ProbeSeriesPoint
			if !isCSV {
				pts = st.Points
				if pts == nil {
					pts = []protocol.ProbeSeriesPoint{}
				}
			}
			items = append(items, protocol.ProbeMatrixItem{
				NodeID:       n.ID,
				NodeName:     n.Name,
				Group:        n.Group,
				Status:       n.Status,
				AvgMs:        st.AvgMs,
				P95Ms:        st.P95Ms,
				P99Ms:        st.P99Ms,
				JitterMs:     st.JitterMs,
				LossPct:      st.LossPct,
				SampleCount:  st.SampleCount,
				CertDaysLeft: s.hub.CertDaysFor(n.ID, id),
				Points:       pts,
			})
		}
		if isCSV {
			return encodeProbeMatrixCSV(items)
		}
		return encodeAPIJSON(items)
	}

	var payload []byte
	if fromTS > toTS {
		payload, err = loadMatrix(fromTS, toTS)
	} else {
		qFrom, qTo := quantizeMetricsSummaryWindow(fromTS, toTS)
		key := probeMatrixCacheKey{
			probeID: id,
			fromTS:  qFrom,
			toTS:    qTo,
			stepSec: stepSec,
			isCSV:   isCSV,
		}
		payload, err = s.probeMatrixCache.getOrLoad(key, func() ([]byte, error) {
			return loadMatrix(qFrom, qTo)
		})
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if isCSV {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="probe-matrix-%s.csv"`, id))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

// ---------- 告警规则、通知渠道与事件 ----------

func (s *Server) handleListAlertRules(w http.ResponseWriter, r *http.Request) {
	rules, err := s.core.ListAlertRules()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, rules)
}

func (s *Server) handleCreateAlertRule(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var rule protocol.AlertRule
	if err := json.NewDecoder(r.Body).Decode(&rule); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	rule.Name = strings.TrimSpace(rule.Name)
	if rule.Name == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "规则名称必填", "name")
		return
	}
	if !alert.IsValidMetric(rule.Metric) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的告警指标类型", "metric")
		return
	}
	switch rule.Operator {
	case "gt", "gte", "lt", "lte":
	default:
		rule.Operator = "gte"
	}
	if rule.DurationSec < 0 {
		rule.DurationSec = 0
	}
	rule.ID = "rule-" + core.RandomHex(5)
	rule.Enabled = true

	if err := s.core.CreateAlertRule(rule); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.Alerts().InvalidateRulesCache()
	s.recordAudit(actor, "alert.rule_create", "alert_rule", rule.ID, fmt.Sprintf("新增告警规则 %s (%s %s %.1f)", rule.Name, rule.Metric, rule.Operator, rule.Threshold))
	writeOK(w, http.StatusCreated, rule)
}

func (s *Server) handleUpdateAlertRule(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var rule protocol.AlertRule
	if err := json.NewDecoder(r.Body).Decode(&rule); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	rule.ID = id
	rule.Name = strings.TrimSpace(rule.Name)
	if rule.Name == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "规则名称必填", "name")
		return
	}
	if !alert.IsValidMetric(rule.Metric) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的告警指标类型", "metric")
		return
	}
	switch rule.Operator {
	case "gt", "gte", "lt", "lte":
	default:
		rule.Operator = "gte"
	}
	if rule.DurationSec < 0 {
		rule.DurationSec = 0
	}

	ok, err := s.core.UpdateAlertRule(rule)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !ok {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "告警规则不存在")
		return
	}
	s.hub.Alerts().InvalidateRulesCache()
	s.recordAudit(actor, "alert.rule_update", "alert_rule", id, fmt.Sprintf("更新告警规则 %s (%s %s %.1f)", rule.Name, rule.Metric, rule.Operator, rule.Threshold))
	writeOK(w, http.StatusOK, rule)
}

func (s *Server) handlePatchAlertRule(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Enabled == nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "缺少 enabled 字段")
		return
	}
	if err := s.core.SetAlertRuleEnabled(id, *body.Enabled); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.Alerts().InvalidateRulesCache()
	s.recordAudit(actor, "alert.rule_patch", "alert_rule", id, fmt.Sprintf("切换告警规则 %s 状态为 %v", id, *body.Enabled))
	writeOK(w, http.StatusOK, map[string]any{"id": id, "enabled": *body.Enabled})
}

func (s *Server) handleDeleteAlertRule(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	if err := s.core.DeleteAlertRule(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.Alerts().InvalidateRulesCache()
	s.recordAudit(actor, "alert.rule_delete", "alert_rule", id, fmt.Sprintf("删除告警规则 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleListChannels(w http.ResponseWriter, r *http.Request) {
	chs, err := s.core.ListChannels()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, chs)
}

func (s *Server) handleCreateChannel(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Name   string                 `json:"name"`
		Kind   string                 `json:"kind"`
		Config protocol.ChannelConfig `json:"config"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Kind = strings.ToLower(strings.TrimSpace(body.Kind))
	if body.Name == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "渠道名称不能为空", "name")
		return
	}
	switch {
	case body.Kind == "webhook" || alert.IsPresetKind(body.Kind):
		if strings.TrimSpace(body.Config.WebhookURL) == "" {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "推送地址 / Key 不能为空", "webhook_url")
			return
		}
	case body.Kind == "telegram":
		if strings.TrimSpace(body.Config.BotToken) == "" || strings.TrimSpace(body.Config.ChatID) == "" {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "Telegram Bot Token 与 Chat ID 必填")
			return
		}
	case body.Kind == "email":
		if err := alert.ValidateEmailConfig(body.Config, true); err != nil {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
			return
		}
	default:
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的通知渠道类型", "kind")
		return
	}

	ch, err := s.core.CreateChannel(body.Name, body.Kind, body.Config)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "alert.channel_create", "channel", ch.ID, fmt.Sprintf("新增 %s 通知渠道 %s", strings.ToUpper(ch.Kind), ch.Name))
	writeOK(w, http.StatusCreated, ch)
}

func (s *Server) handleUpdateChannel(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var body struct {
		Name    string                 `json:"name"`
		Kind    string                 `json:"kind"`
		Enabled *bool                  `json:"enabled"`
		Config  protocol.ChannelConfig `json:"config"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.Kind = strings.ToLower(strings.TrimSpace(body.Kind))
	if body.Kind != "" && body.Kind != "webhook" && body.Kind != "telegram" && body.Kind != "email" && !alert.IsPresetKind(body.Kind) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的通知渠道类型", "kind")
		return
	}
	effectiveKind := body.Kind
	var existing *core.ChannelRecord
	if effectiveKind == "" || effectiveKind == "email" {
		var err error
		existing, err = s.core.GetChannelWithConfig(id)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		if existing == nil {
			writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "通知渠道不存在")
			return
		}
		if effectiveKind == "" {
			effectiveKind = existing.Kind
		}
	}
	if effectiveKind == "email" {
		requireRequired := existing != nil && existing.Kind != "email"
		if err := alert.ValidateEmailConfig(body.Config, requireRequired); err != nil {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
			return
		}
	}
	updated, err := s.core.UpdateChannel(id, body.Name, body.Kind, body.Enabled, body.Config)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if updated == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "通知渠道不存在")
		return
	}
	s.recordAudit(actor, "alert.channel_update", "channel", id, fmt.Sprintf("更新通知渠道 %s", updated.Name))
	writeOK(w, http.StatusOK, updated)
}

func (s *Server) handlePatchChannel(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Enabled == nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "缺少 enabled 字段")
		return
	}
	if err := s.core.SetChannelEnabled(id, *body.Enabled); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "alert.channel_patch", "channel", id, fmt.Sprintf("切换通知渠道 %s 状态为 %v", id, *body.Enabled))
	writeOK(w, http.StatusOK, map[string]any{"id": id, "enabled": *body.Enabled})
}

func (s *Server) handleDeleteChannel(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	if err := s.core.DeleteChannel(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "alert.channel_delete", "channel", id, fmt.Sprintf("删除通知渠道 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleTestChannel(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	rec, err := s.core.GetChannelWithConfig(id)
	if err != nil || rec == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "通知渠道不存在")
		return
	}
	testEv := protocol.AlertEvent{
		ID:        "evt-test-" + core.RandomHex(4),
		RuleID:    "rule-test",
		RuleName:  "渠道连通性测试",
		NodeID:    "control-plane",
		NodeName:  "Beacon 控制面",
		Status:    "firing",
		Value:     1,
		Message:   fmt.Sprintf("管理员 %s 发起的通知渠道连通性验证消息", actor),
		StartedAt: time.Now().Unix(),
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	if err := s.hub.Alerts().Notifier().Send(ctx, *rec, testEv); err != nil {
		log.Printf("alert channel test failed (channel=%s kind=%s actor=%s): %v", rec.ID, rec.Kind, actor, err)
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, sanitizeTestChannelError(err))
		return
	}
	s.recordAudit(actor, "alert.channel_test", "channel", id, fmt.Sprintf("测试通知渠道 %s 发送成功", rec.Name))
	writeOK(w, http.StatusOK, map[string]string{"status": "sent"})
}

func sanitizeTestChannelError(err error) string {
	if err == nil {
		return "通知发送失败"
	}
	msgLower := strings.ToLower(err.Error())
	if strings.Contains(msgLower, "ssrf guard") {
		return "通知发送失败: 目标地址被安全策略拦截（禁止访问内网或回环地址）"
	}
	if errors.Is(err, alert.ErrInvalidEmailConfig) ||
		strings.Contains(msgLower, "不能为空") ||
		strings.Contains(msgLower, "收件人列表为空") ||
		strings.Contains(msgLower, "unsupported notification channel") {
		return "通知发送失败: 渠道配置无效，请检查主机、地址或凭证设置"
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return "通知发送失败: 连接或发送超时"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "通知发送失败: 连接或发送超时"
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) || strings.Contains(msgLower, "resolve host") {
		return "通知发送失败: 目标主机域名解析失败"
	}
	var unknownAuthErr x509.UnknownAuthorityError
	var hostnameErr x509.HostnameError
	var certInvalidErr x509.CertificateInvalidError
	var recHeaderErr tls.RecordHeaderError
	if errors.As(err, &unknownAuthErr) ||
		errors.As(err, &hostnameErr) ||
		errors.As(err, &certInvalidErr) ||
		errors.As(err, &recHeaderErr) ||
		strings.Contains(msgLower, "tls:") ||
		strings.Contains(msgLower, "x509:") {
		return "通知发送失败: TLS 握手或证书校验失败"
	}
	var tpErr *textproto.Error
	if errors.As(err, &tpErr) {
		if tpErr.Code == 530 || tpErr.Code == 534 || tpErr.Code == 535 {
			return "通知发送失败: SMTP 身份认证失败，请检查用户名或密码"
		}
		return "通知发送失败: SMTP 服务器拒绝请求"
	}
	if strings.Contains(msgLower, "unencrypted connection") || strings.Contains(msgLower, "wrong host name") {
		return "通知发送失败: SMTP 身份认证失败，请检查 TLS 与主机配置"
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		return "通知发送失败: 无法连接到目标服务器"
	}
	if strings.Contains(msgLower, "http ") {
		return "通知发送失败: 远端服务返回异常响应"
	}
	return "通知发送失败: 无法完成发送，请查看服务端日志了解详情"
}

func (s *Server) listAlertEvents(limit int) ([]protocol.AlertEvent, error) {
	if s.listAlertEventsFn != nil {
		return s.listAlertEventsFn(limit)
	}
	return s.core.ListAlertEvents(limit)
}

func (s *Server) invalidateAlertEventsResponseCache() {
	if s.alertEventsResponseCache != nil {
		s.alertEventsResponseCache.Invalidate()
	}
}

func (s *Server) handleListAlertEvents(w http.ResponseWriter, r *http.Request) {
	limit := int(queryInt64(r, "limit", 50))
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	_, authed := s.currentActor(r)
	redacted := !authed && !s.hasValidBearerScope(r, scopeEventsRead)
	key := alertEventsResponseCacheKey{
		limit:    limit,
		redacted: redacted,
	}
	payload, err := s.alertEventsResponseCache.getOrLoad(key, func() (gzipResponsePayload, error) {
		evs, err := s.listAlertEvents(limit)
		if err != nil {
			return gzipResponsePayload{}, err
		}
		if redacted {
			redactedEvs := make([]protocol.AlertEvent, len(evs))
			for i := range evs {
				redactedEvs[i] = hub.RedactPublicAlertEvent(evs[i])
			}
			evs = redactedEvs
		}
		return encodeGzipResponse(evs)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeCachedJSONResponse(w, r, payload)
}

func (s *Server) handleResolveAlertEvent(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	if err := s.core.ResolveAlertEvent(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.Alerts().AcknowledgeManualResolve(id)
	s.recordAudit(actor, "alert.resolve", "alert_event", id, fmt.Sprintf("人工确认并关闭告警事件 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"id": id, "status": "resolved"})
}

// ---------- 审计与设置 ----------

func (s *Server) handleListAudits(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cursor := queryInt64(r, "cursor", 0)
	if cursor == 0 {
		cursor = queryInt64(r, "before_id", 0)
	}
	limit := int(queryInt64(r, "limit", 50))
	filter := core.AuditLogFilter{
		Limit:    limit,
		BeforeID: cursor,
		Actor:    q.Get("actor"),
		Action:   q.Get("action"),
		FromTS:   queryInt64(r, "from", 0),
		ToTS:     queryInt64(r, "to", 0),
	}

	if strings.EqualFold(q.Get("format"), "csv") {
		if q.Get("limit") == "" {
			filter.Limit = 500
		}
		page, err := s.core.QueryAuditLogs(filter)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="beacon-audit-logs.csv"`)
		w.WriteHeader(http.StatusOK)
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{"id", "created_at", "actor", "action", "target_type", "target_id", "summary"})
		for _, item := range page.Items {
			_ = cw.Write([]string{
				strconv.FormatInt(item.ID, 10),
				strconv.FormatInt(item.CreatedAt, 10),
				item.Actor,
				item.Action,
				item.TargetType,
				item.TargetID,
				item.Summary,
			})
		}
		cw.Flush()
		return
	}

	page, err := s.core.QueryAuditLogs(filter)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, page)
}

func (s *Server) handlePatchSettings(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	cur, err := s.core.GetSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	var patch map[string]any
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	if v, ok := patch["site_name"].(string); ok && strings.TrimSpace(v) != "" {
		cur.SiteName = strings.TrimSpace(v)
	}
	if v, ok := patch["description"].(string); ok {
		cur.Description = v
	}
	if v, ok := patch["public_view_mode"].(string); ok {
		v = strings.TrimSpace(v)
		if !s.themes.IsValidViewMode(v) {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "不支持的公开视图模式或主题 ID", "public_view_mode")
			return
		}
		cur.PublicViewMode = v
	}
	if v, ok := patch["default_palette"].(string); ok {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "", "rainbow":
			cur.DefaultPalette = "rainbow"
		default:
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "default_palette 仅支持 rainbow", "default_palette")
			return
		}
	}
	if v, ok := patch["logo_url"].(string); ok {
		cleaned, valid := validateLogoURL(v)
		if !valid {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "logo_url 必须为 http(s) 或站内相对路径且不超过 512 字符", "logo_url")
			return
		}
		cur.LogoURL = cleaned
	}
	if v, ok := patch["primary_color"].(string); ok {
		cleaned, valid := validatePrimaryColor(v)
		if !valid {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "primary_color 必须为合法 Hex 颜色（如 #3b82f6）", "primary_color")
			return
		}
		cur.PrimaryColor = cleaned
	}
	if v, ok := patch["custom_css"].(string); ok {
		cleaned, valid := validateCustomCSS(v)
		if !valid {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "custom_css 超过 16KB 限制或包含非法 </style> 标签", "custom_css")
			return
		}
		cur.CustomCSS = cleaned
	}
	if v, ok := patch["mask_ip_on_public"].(bool); ok {
		cur.MaskIPOnPublic = v
	}
	if v, ok := patch["mask_billing_on_public"].(bool); ok {
		cur.MaskBillingOnPublic = v
	}
	if v, ok := patch["mask_conns_on_public"].(bool); ok {
		cur.MaskConnsOnPublic = v
	}
	if v, ok := patch["report_interval_ms"].(float64); ok && v >= 1000 && v <= 60000 {
		cur.ReportIntervalMs = int(v)
	}
	if v, ok := patch["announcement"].(string); ok {
		cleaned := strings.TrimSpace(v)
		if runes := []rune(cleaned); len(runes) > 500 {
			cleaned = string(runes[:500])
		}
		cur.Announcement = cleaned
	}
	if v, ok := patch["announcement_tone"].(string); ok {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "", "info", "warning", "danger":
			cur.AnnouncementTone = strings.ToLower(strings.TrimSpace(v))
		}
	}
	if rawLinks, ok := patch["custom_links"]; ok {
		if arr, ok := rawLinks.([]any); ok {
			links := make([]protocol.SiteLink, 0, len(arr))
			for _, item := range arr {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				label, _ := m["label"].(string)
				linkURL, _ := m["url"].(string)
				label = strings.TrimSpace(label)
				cleanedURL, valid := validateLogoURL(linkURL)
				if label == "" || !valid || cleanedURL == "" {
					continue
				}
				if runes := []rune(label); len(runes) > 32 {
					label = string(runes[:32])
				}
				links = append(links, protocol.SiteLink{Label: label, URL: cleanedURL})
				if len(links) >= 12 {
					break
				}
			}
			cur.CustomLinks = links
		}
	}
	if v, ok := patch["alert_repeat_interval_sec"].(float64); ok {
		sec := int(v)
		if sec < 0 {
			sec = 0
		} else if sec > 86400 {
			sec = 86400
		}
		cur.AlertRepeatIntervalSec = sec
	}
	if v, ok := patch["alert_quiet_hours"].(string); ok {
		cleaned := strings.TrimSpace(v)
		if len(cleaned) > 16 {
			cleaned = cleaned[:16]
		}
		cur.AlertQuietHours = cleaned
	}
	if v, ok := patch["backup_enabled"].(bool); ok {
		cur.BackupEnabled = v
	}
	if v, ok := patch["backup_interval_hours"].(float64); ok && v >= 1 && v <= 720 {
		cur.BackupIntervalHours = int(v)
	}
	if v, ok := patch["backup_retain_count"].(float64); ok && v >= 1 && v <= 100 {
		cur.BackupRetainCount = int(v)
	}
	if v, ok := patch["digest_enabled"].(bool); ok {
		cur.DigestEnabled = v
	}
	if v, ok := patch["digest_schedule"].(string); ok {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "weekly", "monthly":
			cur.DigestSchedule = strings.ToLower(strings.TrimSpace(v))
		}
	}
	if v, ok := patch["digest_weekday"].(float64); ok && v >= 0 && v <= 6 {
		cur.DigestWeekday = int(v)
	}
	if v, ok := patch["digest_hour"].(float64); ok && v >= 0 && v <= 23 {
		cur.DigestHour = int(v)
	}
	if rawChs, ok := patch["digest_channel_ids"]; ok {
		if arr, ok := rawChs.([]any); ok {
			ids := make([]string, 0, len(arr))
			for _, item := range arr {
				if sID, ok := item.(string); ok && strings.TrimSpace(sID) != "" {
					ids = append(ids, strings.TrimSpace(sID))
				}
			}
			cur.DigestChannelIDs = ids
		}
	}
	if v, ok := patch["bg_type"].(string); ok {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "", "none":
			cur.BgType = "none"
		case "image":
			cur.BgType = "image"
		default:
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "bg_type 仅支持 none 或 image", "bg_type")
			return
		}
	}
	for _, urlField := range []struct {
		key string
		dst *string
	}{
		{"bg_url", &cur.BgURL},
		{"bg_poster_url", &cur.BgPosterURL},
		{"mascot_normal_url", &cur.MascotNormalURL},
		{"mascot_warning_url", &cur.MascotWarningURL},
		{"mascot_offline_url", &cur.MascotOfflineURL},
		{"mascot_night_url", &cur.MascotNightURL},
	} {
		if v, ok := patch[urlField.key].(string); ok {
			cleaned, valid := validateLogoURL(v)
			if !valid {
				writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, urlField.key+" 必须为 http(s) 或站内相对路径且不超过 512 字符", urlField.key)
				return
			}
			*urlField.dst = cleaned
		}
	}
	if v, ok := patch["bg_blur"].(float64); ok {
		b := int(v)
		if b < 0 {
			b = 0
		} else if b > 24 {
			b = 24
		}
		cur.BgBlur = b
	}
	if v, ok := patch["bg_overlay_opacity"].(float64); ok {
		o := int(v)
		if o < 0 {
			o = 0
		} else if o > 90 {
			o = 90
		}
		cur.BgOverlayOpacity = o
	}
	if v, ok := patch["mascot_enabled"].(bool); ok {
		cur.MascotEnabled = v
	}
	if v, ok := patch["mascot_name"].(string); ok {
		cleaned := strings.TrimSpace(v)
		if len([]rune(cleaned)) > 32 {
			cleaned = string([]rune(cleaned)[:32])
		}
		cur.MascotName = cleaned
	}
	if v, ok := patch["mascot_greeting"].(string); ok {
		cleaned := strings.TrimSpace(v)
		if len([]rune(cleaned)) > 120 {
			cleaned = string([]rune(cleaned)[:120])
		}
		cur.MascotGreeting = cleaned
	}
	if err := s.core.SaveSettings(cur); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.hub.InvalidateSettingsCache()
	s.invalidateNodesResponseCache()
	s.hub.SyncAllAgents()
	s.recordAudit(actor, "settings.patch", "settings", "site", fmt.Sprintf("更新站点配置（%s）", cur.SiteName))
	writeOK(w, http.StatusOK, cur)
}

// ---------- WebSocket 通道 ----------

func (s *Server) handleAgentWS(w http.ResponseWriter, r *http.Request) {
	initOK, err := s.core.IsInitialized()
	if err != nil || !initOK {
		http.Error(w, "control plane not initialized", http.StatusServiceUnavailable)
		return
	}
	remoteIP := s.clientIP(r)
	if ok, msg := s.agentPreAuthTracker.acquire(remoteIP); !ok {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, msg)
		return
	}
	var releasePreAuthOnce sync.Once
	releasePreAuth := func() {
		releasePreAuthOnce.Do(func() {
			s.agentPreAuthTracker.release(remoteIP)
		})
	}
	defer releasePreAuth()

	conn, err := agentWSUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(1 << 20)

	_ = conn.SetReadDeadline(time.Now().Add(agentPreAuthReadDeadline))
	var hello protocol.AgentHello
	if err := conn.ReadJSON(&hello); err != nil || hello.Type != "agent.hello" {
		return
	}

	var nodeID string
	var issuedToken string

	if hello.NodeToken != "" {
		if n, err := s.core.FindNodeByToken(hello.NodeToken); err == nil && n != nil {
			releasePreAuth()
			nodeID = n.ID
			now := time.Now().Unix()
			if err := s.core.UpdateNodeHello(nodeID, hello, remoteIP); err == nil {
				s.hub.UpsertCachedNode(core.ApplyNodeHello(*n, hello, remoteIP, now))
				s.invalidateNodesResponseCache()
			}
		}
	}
	if nodeID == "" {
		if !s.core.ConsumeEnrollToken(hello.EnrollToken) {
			return
		}
		releasePreAuth()
		n, rawToken, err := s.core.EnrollNode(hello, remoteIP)
		if err != nil {
			return
		}
		nodeID = n.ID
		issuedToken = rawToken
		s.hub.InvalidateNodesCache()
		s.invalidateNodesResponseCache()
		s.metricsSummaryCache.Invalidate()
		s.invalidateAllTSReadCaches()
		s.recordAudit("agent", "node.enroll", "node", nodeID, fmt.Sprintf("新节点 %s 自动接入分组 %s", n.Name, n.Group))
		s.hub.Hooks().Emit(hooks.EventNodeEnroll, map[string]any{
			"node_id":   n.ID,
			"node_name": n.Name,
			"group":     n.Group,
			"region":    n.Region,
			"os":        n.OS,
			"arch":      n.Arch,
			"ipv4":      n.IPv4,
			"ipv6":      n.IPv6,
		})
	}

	if hello.GeoLat == 0 && hello.GeoLon == 0 {
		ipv4 := hello.IPv4
		if ipv4 == "" {
			ipv4 = remoteIP
		}
		s.enrichNodeGeoAsync(nodeID, ipv4, hello.IPv6)
	}

	_ = conn.WriteJSON(protocol.AgentWelcome{
		Type:         "agent.welcome",
		NodeID:       nodeID,
		NodeToken:    issuedToken,
		Capabilities: []string{protocol.CapabilityTelemetryBackfill},
	})

	s.hub.RegisterAgent(nodeID, conn)
	defer s.hub.UnregisterAgent(nodeID, conn)

	for {
		_ = conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}
		s.handleAgentWSFrame(nodeID, raw)
	}
}

func skipJSONSpace(raw []byte, i int) int {
	for i < len(raw) {
		switch raw[i] {
		case ' ', '\t', '\n', '\r':
			i++
		default:
			return i
		}
	}
	return i
}

// peekJSONLeadingType extracts the leading "type" JSON string literal without allocating.
// Returns (nil, false) whenever "type" is not the first key, uses different casing,
// contains escape sequences/control characters, or is not a JSON string.
func peekJSONLeadingType(raw []byte) ([]byte, bool) {
	i := skipJSONSpace(raw, 0)
	if i >= len(raw) || raw[i] != '{' {
		return nil, false
	}
	i = skipJSONSpace(raw, i+1)

	const typeKey = `"type"`
	if len(raw)-i < len(typeKey) || string(raw[i:i+len(typeKey)]) != typeKey {
		return nil, false
	}
	i = skipJSONSpace(raw, i+len(typeKey))
	if i >= len(raw) || raw[i] != ':' {
		return nil, false
	}
	i = skipJSONSpace(raw, i+1)
	if i >= len(raw) || raw[i] != '"' {
		return nil, false
	}
	i++
	start := i
	for i < len(raw) {
		c := raw[i]
		if c == '"' {
			return raw[start:i], true
		}
		if c == '\\' || c < 0x20 {
			return nil, false
		}
		i++
	}
	return nil, false
}

func (s *Server) handleAgentWSFrame(nodeID string, raw []byte) {
	msgType, ok := peekJSONLeadingType(raw)
	if !ok {
		var env struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &env); err != nil {
			return
		}
		msgType = []byte(env.Type)
	}
	switch string(msgType) {
	case "telemetry.report":
		var rep protocol.TelemetryReport
		if err := json.Unmarshal(raw, &rep); err == nil {
			s.hub.HandleTelemetry(nodeID, rep)
		}
	case protocol.CapabilityTelemetryBackfill:
		var batch protocol.TelemetryBackfill
		if err := json.Unmarshal(raw, &batch); err == nil {
			if len(batch.Points) > 0 && len(batch.Points) <= protocol.MaxTelemetryBackfillPoints {
				s.hub.HandleTelemetryBackfill(nodeID, batch)
			}
		}
	case "diag.res":
		var res protocol.AgentDiagResult
		if err := json.Unmarshal(raw, &res); err == nil {
			s.hub.HandleDiagResult(nodeID, res)
		}
	case "ops.res":
		var res protocol.AgentOpsResult
		if err := json.Unmarshal(raw, &res); err == nil {
			s.hub.HandleOpsResult(nodeID, res)
		}
	case "pty.out", "pty.close":
		var msg protocol.AgentPTYMessage
		if err := json.Unmarshal(raw, &msg); err == nil {
			s.hub.HandlePTYMessage(nodeID, msg)
		}
	}
}

func (s *Server) handleStreamWS(w http.ResponseWriter, r *http.Request) {
	_, sessionHash, authed := s.currentActorSession(r)
	ip := s.clientIP(r)
	if !authed {
		if ok, msg := s.wsTracker.acquire(ip); !ok {
			writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, msg)
			return
		}
		defer s.wsTracker.release(ip)
	}
	upgrader := s.streamWSUpgrader()
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(64 << 10)
	const (
		streamPongWait   = 90 * time.Second
		streamPingPeriod = 30 * time.Second
	)
	_ = conn.SetReadDeadline(time.Now().Add(streamPongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(streamPongWait))
	})

	client := s.hub.RegisterStream(conn, authed, sessionHash)
	defer s.hub.UnregisterStream(client)

	done := make(chan struct{})
	defer close(done)
	go func() {
		ticker := time.NewTicker(streamPingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)); err != nil {
					_ = conn.Close()
					return
				}
			case <-done:
				return
			}
		}
	}()

	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
	}
}

// ---------- SPA 静态文件托管（支持外部目录覆盖与单二进制 embed.FS 回退） ----------

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "接口不存在")
		return
	}

	// 外部主题包入口：仅在公开根路径 / 生效，严格隔离 /admin、/setup、/api/*、/ws/* 等控制面路径
	if !isControlPlanePath(r.URL.Path) && (r.URL.Path == "/" || r.URL.Path == "/index.html") {
		if site, err := s.core.GetSettings(); err == nil && !themes.IsBuiltin(site.PublicViewMode) {
			if ext, err := s.themes.GetExternal(site.PublicViewMode); err == nil {
				applyExternalThemeHeaders(w)
				http.ServeFile(w, r, ext.EntryPath)
				return
			}
		}
	}

	// 1. 若用户显式指定了本地静态目录且存在 index.html，则优先从文件系统托管（便于开发调试）
	if s.webDir != "" {
		indexPath := filepath.Join(s.webDir, "index.html")
		if _, err := os.Stat(indexPath); err == nil {
			rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
			if rel != "" {
				candidate := filepath.Join(s.webDir, filepath.FromSlash(rel))
				if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
					setStaticCacheControl(w, rel)
					http.ServeFile(w, r, candidate)
					return
				}
			}
			setStaticCacheControl(w, "index.html")
			http.ServeFile(w, r, indexPath)
			return
		}
	}

	// 2. 单二进制零依赖模式：从内嵌的 embed.FS 提供构建产物与 SPA 路由回退
	if s.embeddedWeb != nil {
		rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if rel != "" {
			if f, err := s.embeddedWeb.Open(rel); err == nil {
				stat, statErr := f.Stat()
				_ = f.Close()
				if statErr == nil && !stat.IsDir() {
					setStaticCacheControl(w, rel)
					s.serveEmbeddedFile(w, r, s.embeddedWeb, rel)
					return
				}
			}
		}
		if _, err := fs.Stat(s.embeddedWeb, "index.html"); err == nil {
			setStaticCacheControl(w, "index.html")
			s.serveEmbeddedFile(w, r, s.embeddedWeb, "index.html")
			return
		}
	}

	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("Beacon Control Plane API running."))
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeOK(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"version": version.Version,
	})
}

func (s *Server) handleReadyz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if err := s.core.Ping(); err != nil {
		writeErr(w, http.StatusServiceUnavailable, protocol.ErrInternal, "core.db not ready")
		return
	}
	if err := s.ts.Ping(); err != nil {
		writeErr(w, http.StatusServiceUnavailable, protocol.ErrInternal, "ts.db not ready")
		return
	}
	initOK, _ := s.core.IsInitialized()
	writeOK(w, http.StatusOK, map[string]any{
		"status":      "ready",
		"initialized": initOK,
		"version":     version.Version,
	})
}

func setStaticCacheControl(w http.ResponseWriter, rel string) {
	switch {
	case strings.HasPrefix(rel, "assets/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	case rel == "" || rel == "index.html" || rel == "sw.js" || rel == "manifest.webmanifest":
		w.Header().Set("Cache-Control", "no-cache")
	default:
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	norm := func(v string) string {
		v = strings.TrimSpace(v)
		v = strings.TrimPrefix(v, "W/")
		return v
	}
	target := norm(etag)
	for _, part := range strings.Split(ifNoneMatch, ",") {
		p := strings.TrimSpace(part)
		if p == "*" || norm(p) == target {
			return true
		}
	}
	return false
}

func (s *Server) embeddedETag(fsys fs.FS, name string) (string, []byte, error) {
	if cached, ok := s.etagCache.Load(name); ok {
		return cached.(string), nil, nil
	}
	data, err := fs.ReadFile(fsys, name)
	if err != nil {
		return "", nil, err
	}
	sum := sha256.Sum256(data)
	etag := fmt.Sprintf(`W/"%s"`, hex.EncodeToString(sum[:8]))
	s.etagCache.Store(name, etag)
	return etag, data, nil
}

func (s *Server) serveEmbeddedFile(w http.ResponseWriter, r *http.Request, fsys fs.FS, name string) {
	etag, preloaded, err := s.embeddedETag(fsys, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if ctype := mime.TypeByExtension(path.Ext(name)); ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if preloaded != nil {
		http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(preloaded))
		return
	}
	f, err := fsys.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, stat.Name(), stat.ModTime(), rs)
		return
	}
	data, err := io.ReadAll(f)
	if err != nil {
		http.Error(w, "read embedded asset failed", http.StatusInternalServerError)
		return
	}
	http.ServeContent(w, r, stat.Name(), stat.ModTime(), bytes.NewReader(data))
}

func queryInt64(r *http.Request, key string, fallback int64) int64 {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return fallback
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return fallback
	}
	return v
}

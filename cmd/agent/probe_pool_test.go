package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/probe"
	"beacon/internal/protocol"
)

func TestTLSCertCacheNegativeAndPositiveTTL(t *testing.T) {
	cache := newTLSCertCache(6*time.Hour, 5*time.Minute)
	key := "probe-1|https://unreachable.example.test"
	base := int64(1_700_000_000)

	var fallbackCalls int
	failedLookup := func() probe.CertInfo {
		fallbackCalls++
		return probe.CertInfo{Valid: false, Error: "dial timeout"}
	}

	// 1. Initial failed lookup writes a negative cache entry.
	if got := cache.Resolve(key, nil, base, failedLookup); got != nil {
		t.Fatalf("expected nil cert days on failed lookup, got %v", *got)
	}
	if fallbackCalls != 1 {
		t.Fatalf("expected 1 lookup call, got %d", fallbackCalls)
	}
	entry, ok := cache.Entry(key)
	if !ok || entry.hasCert || entry.checkedAt != base {
		t.Fatalf("expected negative cache entry at %d, got (%+v, %v)", base, entry, ok)
	}

	// 2. Repeated checks before negative TTL (5m) expires are skipped.
	if got := cache.Resolve(key, nil, base+60, failedLookup); got != nil {
		t.Fatalf("expected nil cert days during negative TTL, got %v", *got)
	}
	if got := cache.Resolve(key, nil, base+299, failedLookup); got != nil {
		t.Fatalf("expected nil cert days right before negative TTL expiry, got %v", *got)
	}
	if fallbackCalls != 1 {
		t.Fatalf("expected negative cache to skip repeated checks, got %d calls", fallbackCalls)
	}

	// 3. After negative TTL expires, lookup is attempted again.
	if got := cache.Resolve(key, nil, base+300, failedLookup); got != nil {
		t.Fatalf("expected nil cert days on second failed lookup, got %v", *got)
	}
	if fallbackCalls != 2 {
		t.Fatalf("expected lookup retry after negative TTL expiry, got %d calls", fallbackCalls)
	}

	// 4. Valid handshake cert info immediately replaces negative entry with 6h positive TTL.
	validInfo := &probe.CertInfo{Valid: true, DaysLeft: 42}
	got := cache.Resolve(key, validInfo, base+310, failedLookup)
	if got == nil || *got != 42 {
		t.Fatalf("expected 42 days left from valid cert info, got %v", got)
	}

	// Positive cache entry is served for up to 6 hours even if a subsequent probe fails.
	gotCached := cache.Resolve(key, nil, base+310+6*3600-1, failedLookup)
	if gotCached == nil || *gotCached != 42 {
		t.Fatalf("expected cached 42 days left within 6h TTL, got %v", gotCached)
	}
	if fallbackCalls != 2 {
		t.Fatalf("expected no lookup during positive 6h TTL, got %d calls", fallbackCalls)
	}

	// After 6h positive TTL expires, failed lookup falls back to negative cache.
	if gotExpired := cache.Resolve(key, nil, base+310+6*3600, failedLookup); gotExpired != nil {
		t.Fatalf("expected nil after positive TTL expiry and failed lookup, got %v", *gotExpired)
	}
	if fallbackCalls != 3 {
		t.Fatalf("expected lookup after 6h positive TTL expiry, got %d calls", fallbackCalls)
	}

	// 5. Prune removes stale entries.
	cache.Prune(map[string]struct{}{"other|https://other.example": {}})
	if _, exists := cache.Entry(key); exists {
		t.Fatalf("expected stale cert cache entry to be pruned")
	}
}

func TestProbePoolDeduplicationAndWorkerCap(t *testing.T) {
	const maxWorkers = 3
	const totalProbes = 10

	var (
		activeWorkers atomic.Int32
		peakWorkers   atomic.Int32
		inFlightMu    sync.Mutex
		runningByID   = map[string]int{}
		overlapFound  atomic.Bool
		completed     atomic.Int32
	)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	pool := newProbePool(ctx, probePoolConfig{
		Workers:      maxWorkers,
		ScheduleTick: 20 * time.Millisecond,
		RunProbe: func(ctx context.Context, spec protocol.AgentProbeSpec) probe.Result {
			cur := activeWorkers.Add(1)
			for {
				peak := peakWorkers.Load()
				if cur <= peak || peakWorkers.CompareAndSwap(peak, cur) {
					break
				}
			}

			inFlightMu.Lock()
			runningByID[spec.ID]++
			if runningByID[spec.ID] > 1 {
				overlapFound.Store(true)
			}
			inFlightMu.Unlock()

			select {
			case <-ctx.Done():
			case <-time.After(120 * time.Millisecond):
			}

			inFlightMu.Lock()
			runningByID[spec.ID]--
			inFlightMu.Unlock()
			activeWorkers.Add(-1)
			completed.Add(1)
			return probe.Result{LatencyMs: 12.5}
		},
	})
	defer pool.Close()

	specs := make([]protocol.AgentProbeSpec, totalProbes)
	for i := 0; i < totalProbes; i++ {
		specs[i] = protocol.AgentProbeSpec{
			ID:          "probe-" + string(rune('a'+i)),
			Kind:        "tcp",
			Target:      "127.0.0.1:80",
			IntervalSec: 1,
			TimeoutMs:   500,
		}
	}
	pool.SyncConfig(specs)

	deadline := time.Now().Add(3 * time.Second)
	for completed.Load() < totalProbes && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if completed.Load() < totalProbes {
		t.Fatalf("expected at least %d completed probes, got %d", totalProbes, completed.Load())
	}
	if peak := peakWorkers.Load(); peak > maxWorkers {
		t.Fatalf("peak concurrency = %d, exceeded worker cap %d", peak, maxWorkers)
	}
	if overlapFound.Load() {
		t.Fatalf("detected overlapping in-flight execution for the same probe ID")
	}
	results := pool.DrainResults()
	if len(results) < totalProbes {
		t.Fatalf("expected at least %d drained results, got %d", totalProbes, len(results))
	}
	if again := pool.DrainResults(); again != nil {
		t.Fatalf("expected nil on second DrainResults(), got %v", again)
	}
}

func TestProbePoolBoundedResultQueue(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	pool := newProbePool(ctx, probePoolConfig{
		Workers:    1,
		MaxResults: 4,
	})
	defer pool.Close()

	for i := 1; i <= 10; i++ {
		pool.pushResult(protocol.AgentProbeResult{
			TaskID:    "p",
			TS:        int64(i),
			LatencyMs: float64(i),
		})
	}

	got := pool.DrainResults()
	if len(got) != 4 {
		t.Fatalf("expected 4 buffered results, got %d", len(got))
	}
	for i, wantTS := range []int64{7, 8, 9, 10} {
		if got[i].TS != wantTS {
			t.Fatalf("got[%d].TS = %d, want %d (oldest should be dropped)", i, got[i].TS, wantTS)
		}
	}
}

func TestProbePoolConfigSyncAndShutdown(t *testing.T) {
	baseGoroutines := runtime.NumGoroutine()

	ctx, cancel := context.WithCancel(context.Background())
	pool := newProbePool(ctx, probePoolConfig{
		Workers:      4,
		ScheduleTick: 10 * time.Millisecond,
		RunProbe: func(ctx context.Context, spec protocol.AgentProbeSpec) probe.Result {
			select {
			case <-ctx.Done():
				return probe.Result{LatencyMs: -1}
			case <-time.After(80 * time.Millisecond):
				days := 30
				return probe.Result{
					LatencyMs: 5.0,
					CertInfo:  &probe.CertInfo{Valid: true, DaysLeft: days},
				}
			}
		},
	})

	var syncWG sync.WaitGroup
	for g := 0; g < 4; g++ {
		syncWG.Add(1)
		go func(worker int) {
			defer syncWG.Done()
			for i := 0; i < 25; i++ {
				if i%2 == 0 {
					pool.SyncConfig([]protocol.AgentProbeSpec{
						{ID: "p1", Kind: "http", Target: "https://a.example", IntervalSec: 1},
						{ID: "p2", Kind: "tls", Target: "b.example:443", IntervalSec: 1},
					})
				} else {
					pool.SyncConfig([]protocol.AgentProbeSpec{
						{ID: "p2", Kind: "tls", Target: "c.example:443", IntervalSec: 1},
						{ID: "p3", Kind: "tcp", Target: "127.0.0.1:443", IntervalSec: 1},
					})
				}
				_ = pool.DrainResults()
				time.Sleep(2 * time.Millisecond)
			}
		}(g)
	}
	syncWG.Wait()

	cancel()
	done := make(chan struct{})
	go func() {
		pool.Close()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("probePool.Close() timed out waiting for workers to exit")
	}

	// Allow runtime scheduler to reclaim exited goroutines.
	deadline := time.Now().Add(500 * time.Millisecond)
	for runtime.NumGoroutine() > baseGoroutines+2 && time.Now().Before(deadline) {
		runtime.Gosched()
		time.Sleep(10 * time.Millisecond)
	}
	if after := runtime.NumGoroutine(); after > baseGoroutines+2 {
		t.Fatalf("goroutine leak detected: before=%d after=%d", baseGoroutines, after)
	}
}

func TestRunSessionHeartbeatsUnblockedByBlackholedHTTPSProbe(t *testing.T) {
	// Blackhole TCP listener: accepts connections and stalls without completing TLS handshake.
	blackholeLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("blackhole listen: %v", err)
	}
	defer blackholeLn.Close()

	var stalledConnsMu sync.Mutex
	var stalledConns []net.Conn
	defer func() {
		stalledConnsMu.Lock()
		for _, c := range stalledConns {
			_ = c.Close()
		}
		stalledConnsMu.Unlock()
	}()
	go func() {
		for {
			c, err := blackholeLn.Accept()
			if err != nil {
				return
			}
			stalledConnsMu.Lock()
			stalledConns = append(stalledConns, c)
			stalledConnsMu.Unlock()
		}
	}()

	type receivedReport struct {
		at  time.Time
		raw string
		rep protocol.TelemetryReport
	}

	var (
		reportsMu sync.Mutex
		reports   []receivedReport
		gotFourth = make(chan struct{})
		once      sync.Once
	)

	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		var hello protocol.AgentHello
		if err := conn.ReadJSON(&hello); err != nil {
			return
		}
		if err := conn.WriteJSON(protocol.AgentWelcome{
			Type:   "agent.welcome",
			NodeID: "node-test",
		}); err != nil {
			return
		}

		// Sync a blackholed HTTPS probe with a 3s timeout while heartbeat stays at 2s.
		if err := conn.WriteJSON(protocol.ConfigSyncMessage{
			Type:             "config.sync",
			ConfigVersion:    1,
			ReportIntervalMs: 2000,
			Probes: []protocol.AgentProbeSpec{
				{
					ID:          "p-blackhole",
					Kind:        "http",
					Target:      "https://" + blackholeLn.Addr().String() + "/health",
					IntervalSec: 60,
					TimeoutMs:   3000,
				},
			},
		}); err != nil {
			return
		}

		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var rep protocol.TelemetryReport
			if err := json.Unmarshal(raw, &rep); err != nil || rep.Type != "telemetry.report" {
				continue
			}
			reportsMu.Lock()
			reports = append(reports, receivedReport{
				at:  time.Now(),
				raw: string(raw),
				rep: rep,
			})
			count := len(reports)
			reportsMu.Unlock()

			// Wait until we have 3 scheduled heartbeats plus at least one after the 3s probe timeout.
			if count >= 4 {
				once.Do(func() { close(gotFourth) })
			}
		}
	}))
	defer srv.Close()

	wsURL, err := toAgentWSURL(srv.URL)
	if err != nil {
		t.Fatalf("toAgentWSURL: %v", err)
	}

	col := collector.New()
	ctx, cancel := context.WithCancel(context.Background())
	sessionDone := make(chan error, 1)
	go func() {
		sessionDone <- runSession(ctx, col, sessionConfig{
			WSURL:     wsURL,
			Name:      "test-agent",
			StatePath: filepath.Join(t.TempDir(), "state.json"),
			DetectIP:  false,
			NoGeo:     true,
		})
	}()

	select {
	case <-gotFourth:
	case <-time.After(10 * time.Second):
		cancel()
		t.Fatalf("timed out waiting for telemetry heartbeats")
	}

	cancel()
	select {
	case err := <-sessionDone:
		if err != nil {
			t.Fatalf("runSession returned error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("runSession did not exit cleanly after context cancellation")
	}

	reportsMu.Lock()
	defer reportsMu.Unlock()

	if len(reports) < 3 {
		t.Fatalf("expected at least 3 heartbeats, got %d", len(reports))
	}

	// Verify 3 consecutive heartbeats fired on the 2s cadence (not stalled by the 3s+5s probe).
	for i := 1; i < 3; i++ {
		delta := reports[i].at.Sub(reports[i-1].at)
		if delta > 2600*time.Millisecond {
			t.Fatalf("heartbeat %d->%d stalled: delta=%v (want <= 2.6s)", i-1, i, delta)
		}
	}

	// Verify empty ProbeResults is omitted from JSON payload.
	if strings.Contains(reports[0].raw, `"probe_results"`) {
		t.Fatalf("expected probe_results to be omitted when empty, got: %s", reports[0].raw)
	}

	// Verify the failed blackholed probe result eventually arrived in a subsequent heartbeat.
	foundProbeResult := false
	for _, r := range reports {
		for _, pr := range r.rep.ProbeResults {
			if pr.TaskID == "p-blackhole" {
				foundProbeResult = true
				if pr.LatencyMs != -1 {
					t.Fatalf("expected LatencyMs=-1 for blackholed probe, got %v", pr.LatencyMs)
				}
				if pr.TS <= 0 {
					t.Fatalf("expected positive TS on probe result, got %d", pr.TS)
				}
				if pr.CertDaysLeft != nil {
					t.Fatalf("expected nil CertDaysLeft for failed probe, got %v", *pr.CertDaysLeft)
				}
			}
		}
	}
	if !foundProbeResult {
		t.Fatalf("expected failed probe result for p-blackhole to be reported after timeout")
	}
}

func BenchmarkSendReportWithUnreachableProbe(b *testing.B) {
	// Blackhole TCP listener simulating an unreachable probe target.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		b.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				time.Sleep(200 * time.Millisecond)
				_ = conn.Close()
			}(c)
		}
	}()

	spec := protocol.AgentProbeSpec{
		ID:          "p-bench",
		Kind:        "http",
		Target:      "https://" + ln.Addr().String() + "/health",
		IntervalSec: 1,
		TimeoutMs:   50,
	}

	b.Run("Before_SyncWait", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				_ = probe.Run(spec)
			}()
			wg.Wait()
		}
	})

	b.Run("After_AsyncDrain", func(b *testing.B) {
		ctx, cancel := context.WithCancel(context.Background())
		pool := newProbePool(ctx, probePoolConfig{
			Workers:      defaultProbeWorkers,
			ScheduleTick: 50 * time.Millisecond,
		})
		pool.SyncConfig([]protocol.AgentProbeSpec{spec})
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			_ = pool.DrainResults()
		}
		b.StopTimer()
		cancel()
		pool.Close()
	})
}

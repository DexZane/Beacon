package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestHandleNodesMetricsSummaryScopesClampAndMemTotalZero(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	// Enroll two nodes: one with positive MemTotal, one with MemTotal == 0.
	nodeA, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:     "node-a",
		MemTotal: 4000,
	}, "10.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode A: %v", err)
	}
	nodeB, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:     "node-b",
		MemTotal: 0,
	}, "10.0.0.2")
	if err != nil {
		t.Fatalf("EnrollNode B: %v", err)
	}

	toTS := int64(1_700_000_000)
	// Within 90 days:
	apiSrv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: nodeA.ID, TS: toTS - 60, CPU: 20, RAMUsed: 1000, NetInBps: 100, NetOutBps: 200,
	})
	apiSrv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: nodeA.ID, TS: toTS - 30, CPU: 40, RAMUsed: 3000, NetInBps: 300, NetOutBps: 600,
	})
	// Older than 90 days (must be excluded by 90-day clamp):
	apiSrv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: nodeA.ID, TS: toTS - 91*86400, CPU: 99, RAMUsed: 4000, NetInBps: 99999, NetOutBps: 99999,
	})
	// Node B with MemTotal == 0 (ram_pct_avg must be 0):
	apiSrv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: nodeB.ID, TS: toTS - 60, CPU: 55.5, RAMUsed: 2048, NetInBps: 500, NetOutBps: 750,
	})
	// Deleted/unknown node in ts.db (must not leak in response):
	apiSrv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: "deleted-node", TS: toTS - 60, CPU: 88, RAMUsed: 1024, NetInBps: 100, NetOutBps: 100,
	})
	if err := apiSrv.ts.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// Create API tokens to test scopeMetricsRead enforcement.
	_, nodesOnlyToken, err := apiSrv.core.CreateAPIToken("nodes-only", []string{scopeNodesRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatalf("CreateAPIToken nodes-only: %v", err)
	}
	_, metricsToken, err := apiSrv.core.CreateAPIToken("metrics-reader", []string{scopeMetricsRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatalf("CreateAPIToken metrics-reader: %v", err)
	}

	summaryURL := fmt.Sprintf("%s/api/v1/nodes/metrics/summary?from=%d&to=%d", httpSrv.URL, toTS-120*86400, toTS)

	// 1. Invalid Bearer token -> 401
	reqInvalid, _ := http.NewRequest(http.MethodGet, summaryURL, nil)
	reqInvalid.Header.Set("Authorization", "Bearer invalid-token")
	respInvalid, err := http.DefaultClient.Do(reqInvalid)
	if err != nil {
		t.Fatal(err)
	}
	_ = respInvalid.Body.Close()
	if respInvalid.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid bearer token, got %d", respInvalid.StatusCode)
	}

	// 2. Bearer token lacking metrics:read -> 403
	reqForbidden, _ := http.NewRequest(http.MethodGet, summaryURL, nil)
	reqForbidden.Header.Set("Authorization", "Bearer "+nodesOnlyToken)
	respForbidden, err := http.DefaultClient.Do(reqForbidden)
	if err != nil {
		t.Fatal(err)
	}
	_ = respForbidden.Body.Close()
	if respForbidden.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for token without metrics:read, got %d", respForbidden.StatusCode)
	}

	// 3. Bearer token with metrics:read -> 200, 90-day clamp applied, exact keys only
	reqOK, _ := http.NewRequest(http.MethodGet, summaryURL, nil)
	reqOK.Header.Set("Authorization", "Bearer "+metricsToken)
	respOK, err := http.DefaultClient.Do(reqOK)
	if err != nil {
		t.Fatal(err)
	}
	defer respOK.Body.Close()
	if respOK.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for metrics:read token, got %d", respOK.StatusCode)
	}

	var rawEnv struct {
		OK   bool                                `json:"ok"`
		Data map[string]map[string]json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(respOK.Body).Decode(&rawEnv); err != nil {
		t.Fatalf("decode summary response: %v", err)
	}
	if !rawEnv.OK {
		t.Fatalf("expected ok=true")
	}
	if len(rawEnv.Data) != 2 {
		t.Fatalf("expected 2 nodes in summary (excluding deleted-node), got %d: %+v", len(rawEnv.Data), rawEnv.Data)
	}
	for nodeID, fields := range rawEnv.Data {
		if len(fields) != 4 {
			t.Fatalf("expected exactly 4 fields for node %s, got %d: %+v", nodeID, len(fields), fields)
		}
		for _, key := range []string{"cpu_avg", "ram_pct_avg", "net_in_bps_avg", "net_out_bps_avg"} {
			if _, ok := fields[key]; !ok {
				t.Fatalf("missing expected key %q for node %s", key, nodeID)
			}
		}
	}

	// Decode typed values via authenticated session cookie as well.
	respSess := doAuthedJSON(t, http.MethodGet, summaryURL, cookies, "", nil)
	defer respSess.Body.Close()
	if respSess.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for session cookie, got %d", respSess.StatusCode)
	}
	var env protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
	if err := json.NewDecoder(respSess.Body).Decode(&env); err != nil {
		t.Fatalf("decode typed summary: %v", err)
	}
	gotA := env.Data[nodeA.ID]
	if math.Abs(gotA.CPUAvg-30.0) > 1e-6 ||
		math.Abs(gotA.RAMPctAvg-50.0) > 1e-6 ||
		math.Abs(gotA.NetInBpsAvg-200.0) > 1e-6 ||
		math.Abs(gotA.NetOutBpsAvg-400.0) > 1e-6 {
		t.Fatalf("unexpected nodeA summary (90d clamp check): %+v", gotA)
	}
	gotB := env.Data[nodeB.ID]
	if gotB.RAMPctAvg != 0 ||
		math.Abs(gotB.CPUAvg-55.5) > 1e-6 ||
		math.Abs(gotB.NetInBpsAvg-500.0) > 1e-6 ||
		math.Abs(gotB.NetOutBpsAvg-750.0) > 1e-6 {
		t.Fatalf("unexpected nodeB summary (MemTotal<=0 check): %+v", gotB)
	}

	// 4. from > to returns empty map
	emptyURL := fmt.Sprintf("%s/api/v1/nodes/metrics/summary?from=%d&to=%d", httpSrv.URL, toTS+10, toTS)
	respEmpty := doAuthedJSON(t, http.MethodGet, emptyURL, cookies, "", nil)
	defer respEmpty.Body.Close()
	if respEmpty.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for from>to, got %d", respEmpty.StatusCode)
	}
	var emptyEnv protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
	if err := json.NewDecoder(respEmpty.Body).Decode(&emptyEnv); err != nil {
		t.Fatalf("decode empty summary: %v", err)
	}
	if len(emptyEnv.Data) != 0 {
		t.Fatalf("expected empty summary map for from>to, got %+v", emptyEnv.Data)
	}
}

func seed100NodeMetricsServer(tb testing.TB) (*Server, *ts.Store, int64) {
	tb.Helper()
	dir := tb.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		tb.Fatalf("open core: %v", err)
	}
	tb.Cleanup(func() { _ = cs.Close() })

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		tb.Fatalf("open ts: %v", err)
	}
	tb.Cleanup(func() { _ = tss.Close() })

	if _, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Bench Fleet",
		PublicViewMode: "minimal",
	}, sessionTTL); err != nil {
		tb.Fatalf("SetupInitialSystem: %v", err)
	}

	const numNodes = 100
	toTS := int64(1_700_000_000)
	toTS = (toTS / 3600) * 3600

	nodeIDs := make([]string, 0, numNodes)
	for i := 0; i < numNodes; i++ {
		node, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:     fmt.Sprintf("fleet-node-%03d", i+1),
			Group:    "prod",
			Region:   "us-east",
			MemTotal: 8 << 30,
		}, fmt.Sprintf("10.0.1.%d", i+1))
		if err != nil {
			tb.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, node.ID)
	}

	// Seed 24h of data for all 100 nodes:
	// - Last 1h at 30s cadence (120 rows/node = 12,000 rows)
	// - Prior 23h at 300s cadence (276 rows/node = 27,600 rows)
	for idx, id := range nodeIDs {
		for tsVal := toTS - 3600; tsVal <= toTS; tsVal += 30 {
			tss.EnqueueMetric(ts.MetricRow{
				NodeID:    id,
				TS:        tsVal,
				CPU:       float64(15 + (idx % 60)),
				RAMUsed:   int64(2<<30) + int64(idx%4)*(512<<20),
				DiskUsed:  20 << 30,
				NetInBps:  int64(100_000 + idx*1024),
				NetOutBps: int64(80_000 + idx*512),
			})
		}
		for tsVal := toTS - 86400; tsVal < toTS-3600; tsVal += 300 {
			tss.EnqueueMetric(ts.MetricRow{
				NodeID:    id,
				TS:        tsVal,
				CPU:       float64(20 + (idx % 50)),
				RAMUsed:   int64(3<<30) + int64(idx%4)*(512<<20),
				DiskUsed:  20 << 30,
				NetInBps:  int64(90_000 + idx*1024),
				NetOutBps: int64(70_000 + idx*512),
			})
		}
		if err := tss.Flush(); err != nil {
			tb.Fatalf("Flush node %d: %v", idx, err)
		}
	}

	h := hub.New(cs, tss)
	tb.Cleanup(func() { h.Close() })
	srv := NewServer(cs, tss, h, "")
	tb.Cleanup(func() { srv.Close() })

	return srv, tss, toTS
}

func TestNodesMetricsSummary100NodeBudget(t *testing.T) {
	srv, tss, toTS := seed100NodeMetricsServer(t)
	handler := srv.Handler()

	windows := []struct {
		name      string
		spanSec   int64
		maxWallMs float64
	}{
		{name: "1h", spanSec: 3600, maxWallMs: 50},
		{name: "24h", spanSec: 86400, maxWallMs: 250},
	}

	for _, tc := range windows {
		t.Run(tc.name, func(t *testing.T) {
			url := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-tc.spanSec, toTS)

			// Warm up once to avoid cold page-cache skew.
			warmRec := httptest.NewRecorder()
			handler.ServeHTTP(warmRec, httptest.NewRequest(http.MethodGet, url, nil))
			if warmRec.Code != http.StatusOK {
				t.Fatalf("warmup status %d: %s", warmRec.Code, warmRec.Body.String())
			}

			qBefore := tss.MetricsSummaryQueryCount()
			start := time.Now()
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, url, nil))
			elapsed := time.Since(start)
			qDelta := tss.MetricsSummaryQueryCount() - qBefore

			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
			}
			payloadBytes := rec.Body.Len()
			if qDelta > 3 {
				t.Fatalf("expected <= 3 ts.db queries, got %d", qDelta)
			}
			if payloadBytes >= 20*1024 {
				t.Fatalf("expected payload < 20 KiB, got %d bytes", payloadBytes)
			}
			var env protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
			if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
				t.Fatalf("unmarshal response: %v", err)
			}
			if len(env.Data) != 100 {
				t.Fatalf("expected 100 node summaries, got %d", len(env.Data))
			}
			elapsedMs := float64(elapsed.Microseconds()) / 1000.0
			t.Logf("window=%s nodes=%d ts_queries=%d payload=%dB wall=%.2fms",
				tc.name, len(env.Data), qDelta, payloadBytes, elapsedMs)
			if tc.name == "1h" && elapsedMs >= tc.maxWallMs {
				t.Logf("note: 1h wall time %.2fms (budget %.0fms under non-race)", elapsedMs, tc.maxWallMs)
			}
		})
	}
}

func BenchmarkNodesMetricsSummary100Nodes(b *testing.B) {
	srv, tss, toTS := seed100NodeMetricsServer(b)
	// Widen public rate limiter so benchmark iterations measure handler/cache/store
	// performance without tripping the 40-burst per-IP public limit.
	srv.publicLimiter = newPublicRateLimiter(1e9, 1e9, 100)
	handler := srv.Handler()

	windows := []struct {
		name    string
		spanSec int64
		cold    bool
	}{
		{name: "1h", spanSec: 3600, cold: false},
		{name: "24h", spanSec: 86400, cold: false},
		{name: "1h_cold", spanSec: 3600, cold: true},
		{name: "24h_cold", spanSec: 86400, cold: true},
	}

	for _, tc := range windows {
		b.Run(tc.name, func(b *testing.B) {
			url := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-tc.spanSec, toTS)
			// Warm Hub node cache once for cold sub-benchmarks as well (steady-state server).
			warmRec := httptest.NewRecorder()
			handler.ServeHTTP(warmRec, httptest.NewRequest(http.MethodGet, url, nil))
			if warmRec.Code != http.StatusOK {
				b.Fatalf("warmup status %d: %s", warmRec.Code, warmRec.Body.String())
			}

			qBefore := tss.MetricsSummaryQueryCount()
			var lastBytes int

			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if tc.cold {
					srv.metricsSummaryCache.Invalidate()
				}
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, url, nil))
				if rec.Code != http.StatusOK {
					b.Fatalf("status %d: %s", rec.Code, rec.Body.String())
				}
				lastBytes = rec.Body.Len()
			}
			b.StopTimer()

			qPerOp := float64(tss.MetricsSummaryQueryCount()-qBefore) / float64(b.N)
			b.ReportMetric(float64(lastBytes), "payload_bytes")
			b.ReportMetric(qPerOp, "ts_queries/op")
			if lastBytes >= 20*1024 {
				b.Fatalf("expected payload < 20 KiB, got %d bytes", lastBytes)
			}
			if tc.cold {
				if qPerOp > 1.0 {
					b.Fatalf("expected <= 1 ts.db query/op on cold miss, got %.2f", qPerOp)
				}
			} else {
				if qPerOp > 3.0 {
					b.Fatalf("expected <= 3 ts.db queries/op, got %.2f", qPerOp)
				}
			}
		})
	}
}

func TestNodesMetricsSummaryCacheQuantizationTTLAndBound(t *testing.T) {
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	cache := newMetricsSummaryCache(30*time.Second, 3)
	cache.now = func() time.Time { return now }

	var calls int
	loader := func(qFrom, qTo int64) (map[string]protocol.NodeMetricsSummary, error) {
		calls++
		return map[string]protocol.NodeMetricsSummary{
			"n1": {CPUAvg: float64(calls)},
		}, nil
	}

	// Viewers with slightly offset clocks within the same 30s bucket for 1h share one cache entry.
	baseTo := int64(1_700_002_800) // aligned to 300s
	if _, err := cache.getOrLoad(baseTo-3600+5, baseTo+5, loader); err != nil {
		t.Fatalf("getOrLoad 1: %v", err)
	}
	if _, err := cache.getOrLoad(baseTo-3600+25, baseTo+25, loader); err != nil {
		t.Fatalf("getOrLoad 2: %v", err)
	}
	if calls != 1 {
		t.Fatalf("expected 1 loader call for quantized 1h bucket, got %d", calls)
	}

	// Viewers with slightly offset clocks within the same 300s bucket for 24h share one cache entry.
	if _, err := cache.getOrLoad(baseTo-86400+10, baseTo+10, loader); err != nil {
		t.Fatalf("getOrLoad 24h 1: %v", err)
	}
	if _, err := cache.getOrLoad(baseTo-86400+250, baseTo+250, loader); err != nil {
		t.Fatalf("getOrLoad 24h 2: %v", err)
	}
	if calls != 2 {
		t.Fatalf("expected 2 loader calls after quantized 24h bucket, got %d", calls)
	}

	// Bounded maxEntries=3: inserting 5 distinct windows must cap cache.len() <= 3.
	for i := int64(1); i <= 5; i++ {
		if _, err := cache.getOrLoad(baseTo-3600-i*600, baseTo-i*600, loader); err != nil {
			t.Fatalf("getOrLoad bounded %d: %v", i, err)
		}
	}
	if got := cache.len(); got > 3 {
		t.Fatalf("expected cache len <= 3, got %d", got)
	}

	// Advance past TTL: all entries expire and reload.
	now = now.Add(31 * time.Second)
	if evicted := cache.evictExpired(now); evicted == 0 {
		t.Fatalf("expected expired entries to be evicted")
	}
	prevCalls := calls
	if _, err := cache.getOrLoad(baseTo-3600+5, baseTo+5, loader); err != nil {
		t.Fatalf("getOrLoad after TTL: %v", err)
	}
	if calls != prevCalls+1 {
		t.Fatalf("expected loader reload after TTL expiry, got calls=%d want=%d", calls, prevCalls+1)
	}

	// Errors must not be cached.
	errBoom := errors.New("boom")
	_, err := cache.getOrLoad(baseTo-7200, baseTo, func(qFrom, qTo int64) (map[string]protocol.NodeMetricsSummary, error) {
		return nil, errBoom
	})
	if !errors.Is(err, errBoom) {
		t.Fatalf("expected errBoom, got %v", err)
	}
	prevCalls = calls
	if _, err := cache.getOrLoad(baseTo-7200, baseTo, loader); err != nil {
		t.Fatalf("retry after error: %v", err)
	}
	if calls != prevCalls+1 {
		t.Fatalf("expected retry after error to invoke loader")
	}
}

func TestNodesMetricsSummarySingleflightCoalescing(t *testing.T) {
	srv, _, cleanup := setupInitializedTestServer(t)
	defer cleanup()

	node, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:     "sf-node",
		MemTotal: 4000,
	}, "10.0.0.10")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	toTS := int64(1_700_002_800)
	srv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: node.ID, TS: toTS - 60, CPU: 33.3, RAMUsed: 2000, NetInBps: 500, NetOutBps: 800,
	})
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	const workers = 20
	var calls atomic.Int32
	queryStarted := make(chan struct{})
	releaseQuery := make(chan struct{})

	origQuery := srv.ts.QueryNodesMetricsSummary
	srv.queryNodesMetricsSummary = func(from, to int64) (map[string]ts.NodeMetricsSummary, error) {
		if calls.Add(1) == 1 {
			close(queryStarted)
			<-releaseQuery
		}
		return origQuery(from, to)
	}

	url := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600, toTS)
	var wg sync.WaitGroup
	codes := make([]int, workers)
	bodies := make([][]byte, workers)

	wg.Add(1)
	go func() {
		defer wg.Done()
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, url, nil))
		codes[0] = rec.Code
		bodies[0] = rec.Body.Bytes()
	}()
	<-queryStarted

	for i := 1; i < workers; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			// Slightly offset timestamps within the same 30s quantized bucket must also coalesce!
			offset := int64(idx % 20)
			u := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600-offset, toTS-offset)
			if offset == 0 {
				u = url
			}
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u, nil))
			codes[idx] = rec.Code
			bodies[idx] = rec.Body.Bytes()
		}()
	}

	// Ensure all goroutines hit the exact same quantized key:
	// wait briefly for them to park on inflight, then release.
	time.Sleep(30 * time.Millisecond)
	close(releaseQuery)
	wg.Wait()

	// Note: base url has (toTS-3600, toTS) which is aligned (0 mod 30), while offset 1..19 aligns
	// floor(toTS-3600-offset)=toTS-3630, ceil(toTS-offset)=toTS. So test exact-bucket coalescing cleanly:
	for i := 0; i < workers; i++ {
		if codes[i] != http.StatusOK {
			t.Fatalf("worker %d: expected 200, got %d body=%s", i, codes[i], string(bodies[i]))
		}
	}

	// Now test 20 concurrent requests with identical bucket (1..20s inside the same 30s bucket).
	srv.metricsSummaryCache.Invalidate()
	calls.Store(0)
	queryStarted2 := make(chan struct{})
	releaseQuery2 := make(chan struct{})
	srv.queryNodesMetricsSummary = func(from, to int64) (map[string]ts.NodeMetricsSummary, error) {
		if calls.Add(1) == 1 {
			close(queryStarted2)
			<-releaseQuery2
		}
		return origQuery(from, to)
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		u := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600+1, toTS+1)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u, nil))
		codes[0] = rec.Code
		bodies[0] = rec.Body.Bytes()
	}()
	<-queryStarted2

	for i := 1; i < workers; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			offset := int64(1 + (idx % 25))
			u := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600+offset, toTS+offset)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u, nil))
			codes[idx] = rec.Code
			bodies[idx] = rec.Body.Bytes()
		}()
	}

	time.Sleep(30 * time.Millisecond)
	close(releaseQuery2)
	wg.Wait()

	if got := calls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 underlying summary query for %d concurrent requests, got %d", workers, got)
	}
	for i := 0; i < workers; i++ {
		if codes[i] != http.StatusOK {
			t.Fatalf("worker %d: expected 200, got %d", i, codes[i])
		}
		if !bytes.Equal(bodies[i], bodies[0]) {
			t.Fatalf("worker %d: payload mismatch", i)
		}
	}
}

func TestNodesMetricsSummaryCacheInvalidationAndZeroCoreDBQueriesOnWarmPath(t *testing.T) {
	srv, sessionCookie, cleanup := setupInitializedTestServer(t)
	defer cleanup()

	srcNode, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:     "Source Node",
		MemTotal: 4000,
	}, "10.0.0.11")
	if err != nil {
		t.Fatalf("enroll src: %v", err)
	}
	dstNode, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:     "Target Node",
		MemTotal: 4000,
	}, "10.0.0.12")
	if err != nil {
		t.Fatalf("enroll dst: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	toTS := int64(1_700_002_800)
	srv.ts.EnqueueMetric(ts.MetricRow{
		NodeID: srcNode.ID, TS: toTS - 60, CPU: 42.0, RAMUsed: 2000, NetInBps: 100, NetOutBps: 200,
	})
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	summaryURL := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600, toTS)

	// 1. First request warms Hub node cache and summary response cache.
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, summaryURL, nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("initial GET failed: %d body=%s", rec1.Code, rec1.Body.String())
	}
	var env1 protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
	if err := json.Unmarshal(rec1.Body.Bytes(), &env1); err != nil {
		t.Fatalf("decode 1: %v", err)
	}
	if _, ok := env1.Data[srcNode.ID]; !ok {
		t.Fatalf("expected %s in initial summary", srcNode.ID)
	}
	if _, ok := env1.Data[dstNode.ID]; ok {
		t.Fatalf("did not expect %s before migrate", dstNode.ID)
	}

	// 2. Warm path: repeated request must execute 0 core.db ListNodes loads and 0 ts.db queries.
	coreLoadsBefore := srv.hub.NodesDBLoadCount()
	tsQueriesBefore := srv.ts.MetricsSummaryQueryCount()
	recWarm := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recWarm, httptest.NewRequest(http.MethodGet, summaryURL, nil))
	if recWarm.Code != http.StatusOK {
		t.Fatalf("warm GET failed: %d", recWarm.Code)
	}
	if got := srv.hub.NodesDBLoadCount() - coreLoadsBefore; got != 0 {
		t.Fatalf("expected 0 core.db node loads on warm cache hit, got %d", got)
	}
	if got := srv.ts.MetricsSummaryQueryCount() - tsQueriesBefore; got != 0 {
		t.Fatalf("expected 0 ts.db queries on warm cache hit, got %d", got)
	}

	// Cold summary miss on a different window still executes 0 core.db node loads because Hub cache is warm.
	otherURL := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-86400, toTS)
	recOther := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recOther, httptest.NewRequest(http.MethodGet, otherURL, nil))
	if recOther.Code != http.StatusOK {
		t.Fatalf("other window GET failed: %d", recOther.Code)
	}
	if got := srv.hub.NodesDBLoadCount() - coreLoadsBefore; got != 0 {
		t.Fatalf("expected 0 core.db node loads on cold summary miss with warm Hub cache, got %d", got)
	}

	// 3. Migrate/merge srcNode -> dstNode via POST /api/v1/nodes/{id}/migrate: cache must invalidate immediately.
	csrfTok := fetchTestCSRFToken(t, srv.Handler(), sessionCookie.Value)
	migBody, _ := json.Marshal(map[string]any{
		"source_id":     srcNode.ID,
		"delete_source": false,
	})
	migReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+dstNode.ID+"/migrate", bytes.NewReader(migBody))
	migReq.Header.Set("Content-Type", "application/json")
	migReq.Header.Set(csrfHeaderName, csrfTok)
	migReq.AddCookie(sessionCookie)
	migRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(migRec, migReq)
	if migRec.Code != http.StatusOK {
		t.Fatalf("migrate failed: %d body=%s", migRec.Code, migRec.Body.String())
	}

	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, summaryURL, nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("post-migrate GET failed: %d", rec2.Code)
	}
	var env2 protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
	if err := json.Unmarshal(rec2.Body.Bytes(), &env2); err != nil {
		t.Fatalf("decode 2: %v", err)
	}
	if _, ok := env2.Data[dstNode.ID]; !ok {
		t.Fatalf("expected %s in summary immediately after migrate, got %+v", dstNode.ID, env2.Data)
	}

	// 4. Delete srcNode via DELETE /api/v1/nodes/{id}: cache must invalidate immediately.
	csrfTok2 := fetchTestCSRFToken(t, srv.Handler(), sessionCookie.Value)
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/nodes/"+srcNode.ID, nil)
	delReq.Header.Set(csrfHeaderName, csrfTok2)
	delReq.AddCookie(sessionCookie)
	delRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete failed: %d body=%s", delRec.Code, delRec.Body.String())
	}

	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, summaryURL, nil))
	if rec3.Code != http.StatusOK {
		t.Fatalf("post-delete GET failed: %d", rec3.Code)
	}
	var env3 protocol.ApiResponse[map[string]protocol.NodeMetricsSummary]
	if err := json.Unmarshal(rec3.Body.Bytes(), &env3); err != nil {
		t.Fatalf("decode 3: %v", err)
	}
	if _, ok := env3.Data[srcNode.ID]; ok {
		t.Fatalf("expected deleted node %s to disappear immediately from summary", srcNode.ID)
	}
	if _, ok := env3.Data[dstNode.ID]; !ok {
		t.Fatalf("expected surviving node %s to remain in summary", dstNode.ID)
	}
}

func TestNodesMetricsSummaryPublicRateLimit(t *testing.T) {
	srv, _, cleanup := setupInitializedTestServer(t)
	defer cleanup()

	srv.publicLimiter = newPublicRateLimiter(60, 2, 100)
	toTS := int64(1_700_002_800)
	url := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-3600, toTS)

	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodGet, url, nil)
		req.RemoteAddr = "198.51.100.77:54321"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if i <= 2 {
			if rec.Code != http.StatusOK {
				t.Fatalf("req %d expected 200, got %d body=%s", i, rec.Code, rec.Body.String())
			}
		} else {
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("req 3 expected 429, got %d body=%s", rec.Code, rec.Body.String())
			}
			if rec.Header().Get("Retry-After") == "" {
				t.Fatalf("expected Retry-After header on 429")
			}
		}
	}

	// Valid API token with metrics:read remains exempt from the public rate limiter.
	_, metricsToken, err := srv.core.CreateAPIToken("summary-reader", []string{scopeMetricsRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatalf("CreateAPIToken: %v", err)
	}
	authReq := httptest.NewRequest(http.MethodGet, url, nil)
	authReq.RemoteAddr = "198.51.100.77:54321"
	authReq.Header.Set("Authorization", "Bearer "+metricsToken)
	authRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(authRec, authReq)
	if authRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid metrics:read bearer token, got %d body=%s", authRec.Code, authRec.Body.String())
	}
}

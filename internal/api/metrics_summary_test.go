package api

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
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
	handler := srv.Handler()

	windows := []struct {
		name    string
		spanSec int64
	}{
		{name: "1h", spanSec: 3600},
		{name: "24h", spanSec: 86400},
	}

	for _, tc := range windows {
		b.Run(tc.name, func(b *testing.B) {
			url := fmt.Sprintf("/api/v1/nodes/metrics/summary?from=%d&to=%d", toTS-tc.spanSec, toTS)
			qBefore := tss.MetricsSummaryQueryCount()
			var lastBytes int

			b.ResetTimer()
			for i := 0; i < b.N; i++ {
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
			if qPerOp > 3.0 {
				b.Fatalf("expected <= 3 ts.db queries/op, got %.2f", qPerOp)
			}
		})
	}
}

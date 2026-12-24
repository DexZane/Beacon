package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestPrometheusConnMetricsAndPublicConnsMasking(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(dir + "/core.db")
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer cs.Close()

	tsStore, err := ts.Open(dir + "/ts.db")
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer tsStore.Close()

	sessionTok, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "password123",
		SiteName:       "Beacon Test",
		PublicViewMode: "minimal",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	h := hub.New(cs, tsStore)
	defer h.Close()

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "nat-jp-01",
		Group: "nat",
		OS:    "linux",
		Arch:  "amd64",
	}, "203.0.113.10")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	h.InvalidateNodesCache()

	h.HandleTelemetry(node.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{
			TS:       time.Now().Unix(),
			TCPConns: 42,
			UDPConns: 9,
			NetConns: &protocol.NetConnStat{
				TCPTotal:       210,
				TCPEstablished: 42,
				TCPTimeWait:    88,
				UDPActive:      9,
				ConntrackUsed:  4096,
				ConntrackMax:   16384,
			},
		},
	})

	// Verify MaskConnsOnPublic strips connection counts for unauthenticated snapshots.
	masked, err := h.SnapshotNodes(true, false, false, true)
	if err != nil || len(masked) != 1 {
		t.Fatalf("snapshot masked nodes failed: %v", err)
	}
	if masked[0].Live.TCPConns != 0 || masked[0].Live.UDPConns != 0 || masked[0].Live.NetConns != nil {
		t.Fatalf("expected public masked snapshot to clear conns, got %+v", masked[0].Live)
	}

	// Verify Prometheus metrics output includes active TCP/UDP, total, TIME_WAIT, and conntrack.
	srv := NewServer(cs, tsStore, h, "")
	defer srv.Close()

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessionTok})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from /metrics, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{
		`beacon_node_tcp_conns{id="` + node.ID + `",name="nat-jp-01",group="nat"} 42`,
		`beacon_node_udp_conns{id="` + node.ID + `",name="nat-jp-01",group="nat"} 9`,
		`beacon_node_tcp_total{id="` + node.ID + `",name="nat-jp-01",group="nat"} 210`,
		`beacon_node_tcp_time_wait{id="` + node.ID + `",name="nat-jp-01",group="nat"} 88`,
		`beacon_node_conntrack_used{id="` + node.ID + `",name="nat-jp-01",group="nat"} 4096`,
		`beacon_node_conntrack_max{id="` + node.ID + `",name="nat-jp-01",group="nat"} 16384`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("prometheus output missing %q\nbody:\n%s", want, body)
		}
	}
}

func TestPublicHistoricalMetricsConnsMasking(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(dir + "/core.db")
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer cs.Close()

	tsStore, err := ts.Open(dir + "/ts.db")
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer tsStore.Close()

	sessionTok, _, site, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "password123",
		SiteName:       "Beacon Test",
		PublicViewMode: "minimal",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	site.MaskConnsOnPublic = true
	if err := cs.SaveSettings(site); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	_, metricsToken, err := cs.CreateAPIToken("metrics-reader", []string{scopeMetricsRead}, 0)
	if err != nil {
		t.Fatalf("create api token: %v", err)
	}

	h := hub.New(cs, tsStore)
	defer h.Close()

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "nat-jp-02",
		Group: "nat",
		OS:    "linux",
		Arch:  "amd64",
	}, "203.0.113.11")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	h.HandleTelemetry(node.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{
			TS:       now,
			CPU:      12.5,
			TCPConns: 42,
			UDPConns: 9,
		},
	})
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("flush ts store: %v", err)
	}

	srv := NewServer(cs, tsStore, h, "")
	defer srv.Close()

	queryMetrics := func(t *testing.T, modify func(*http.Request)) []protocol.MetricPoint {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/"+node.ID+"/metrics", nil)
		if modify != nil {
			modify(req)
		}
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 from metrics endpoint, got %d: %s", rec.Code, rec.Body.String())
		}
		var resp struct {
			Data []protocol.MetricPoint `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if len(resp.Data) == 0 {
			t.Fatalf("expected at least 1 metric point, got 0")
		}
		return resp.Data
	}

	// 1. Unauthenticated request with MaskConnsOnPublic=true must zero TCPConns and UDPConns.
	publicPts := queryMetrics(t, nil)
	for i, pt := range publicPts {
		if pt.TCPConns != 0 || pt.UDPConns != 0 {
			t.Fatalf("point[%d]: expected masked conns (0,0) for unauthenticated request, got tcp=%d udp=%d", i, pt.TCPConns, pt.UDPConns)
		}
	}

	// 2. Authenticated admin session must receive unmasked TCPConns and UDPConns.
	adminPts := queryMetrics(t, func(r *http.Request) {
		r.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessionTok})
	})
	if adminPts[0].TCPConns != 42 || adminPts[0].UDPConns != 9 {
		t.Fatalf("expected unmasked conns (42,9) for admin session, got tcp=%d udp=%d", adminPts[0].TCPConns, adminPts[0].UDPConns)
	}

	// 3. Valid metrics:read API token must receive unmasked TCPConns and UDPConns.
	tokenPts := queryMetrics(t, func(r *http.Request) {
		r.Header.Set("Authorization", "Bearer "+metricsToken)
	})
	if tokenPts[0].TCPConns != 42 || tokenPts[0].UDPConns != 9 {
		t.Fatalf("expected unmasked conns (42,9) for metrics:read token, got tcp=%d udp=%d", tokenPts[0].TCPConns, tokenPts[0].UDPConns)
	}

	// 4. Unauthenticated request with MaskConnsOnPublic=false keeps existing unmasked behavior.
	site.MaskConnsOnPublic = false
	if err := cs.SaveSettings(site); err != nil {
		t.Fatalf("disable mask setting: %v", err)
	}
	unmaskedPublicPts := queryMetrics(t, nil)
	if unmaskedPublicPts[0].TCPConns != 42 || unmaskedPublicPts[0].UDPConns != 9 {
		t.Fatalf("expected unmasked conns (42,9) when MaskConnsOnPublic=false, got tcp=%d udp=%d", unmaskedPublicPts[0].TCPConns, unmaskedPublicPts[0].UDPConns)
	}
}

func TestHandleNodeMetricsParamNormalizationAndStepClamping(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core db: %v", err)
	}
	defer cs.Close()

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts db: %v", err)
	}
	defer tsStore.Close()

	if _, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "password123",
		SiteName:       "Beacon Test",
		PublicViewMode: "minimal",
	}, time.Hour); err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	h := hub.New(cs, tsStore)
	defer h.Close()

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "metrics-norm-01",
		Group: "prod",
		OS:    "linux",
		Arch:  "amd64",
	}, "203.0.113.20")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	h.InvalidateNodesCache()

	toTS := (time.Now().Unix() / 3600) * 3600
	const daySec = int64(86400)

	// Seed a point older than 90 days (should be excluded by 90d span cap),
	// a point inside 90 days, and dense 24h points (every 30s = 2,880 points).
	tsStore.EnqueueMetric(ts.MetricRow{
		NodeID: node.ID, TS: toTS - 100*daySec, CPU: 99.0, TCPConns: 10, UDPConns: 5,
	})
	tsStore.EnqueueMetric(ts.MetricRow{
		NodeID: node.ID, TS: toTS - 80*daySec, CPU: 15.0, TCPConns: 11, UDPConns: 6,
	})
	for off := int64(0); off < daySec; off += 30 {
		tsStore.EnqueueMetric(ts.MetricRow{
			NodeID: node.ID, TS: toTS - daySec + off, CPU: 25.0, TCPConns: 12, UDPConns: 7,
		})
	}
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("flush ts store: %v", err)
	}

	srv := NewServer(cs, tsStore, h, "")
	defer srv.Close()

	callMetrics := func(query string) ([]protocol.MetricPoint, string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/"+node.ID+"/metrics?"+query, nil)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET metrics (%s): status=%d body=%s", query, rec.Code, rec.Body.String())
		}
		var resp struct {
			Data []protocol.MetricPoint `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode response (%s): %v", query, err)
		}
		return resp.Data, rec.Body.String()
	}

	// 1. from > to returns 200 with empty JSON array [].
	emptyPts, rawBody := callMetrics(fmt.Sprintf("from=%d&to=%d", toTS+100, toTS))
	if len(emptyPts) != 0 {
		t.Fatalf("expected 0 points for from > to, got %d", len(emptyPts))
	}
	if !strings.Contains(rawBody, `"data":[]`) {
		t.Fatalf("expected JSON empty array for from > to, got: %s", rawBody)
	}

	// 2. Span > 90 days is capped to 90 days before toTS (excludes the 100d-old point).
	cappedPts, _ := callMetrics(fmt.Sprintf("from=%d&to=%d", toTS-180*daySec, toTS))
	if len(cappedPts) == 0 {
		t.Fatalf("expected points within 90d window")
	}
	minAllowedTS := ((toTS - 90*daySec) / 31104) * 31104
	for _, pt := range cappedPts {
		if pt.TS < minAllowedTS {
			t.Fatalf("expected 100d-old point to be excluded by 90d cap, got ts=%d < %d", pt.TS, minAllowedTS)
		}
	}

	// 3. Explicit step=1 over dense 24h window is clamped to <= 1000 points.
	clampedPts, _ := callMetrics(fmt.Sprintf("from=%d&to=%d&step=1", toTS-daySec, toTS))
	if len(clampedPts) == 0 || len(clampedPts) > 1000 {
		t.Fatalf("expected 1..1000 clamped points for 24h step=1, got %d", len(clampedPts))
	}
}

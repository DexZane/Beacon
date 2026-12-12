package api

import (
	"net/http"
	"net/http/httptest"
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

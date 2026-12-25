package api

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func setupAgentWSTestServer(t *testing.T) (*Server, *core.Store, *ts.Store, *hub.Hub, string, string) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.Open(dir + "/core.db")
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })

	tsStore, err := ts.Open(dir + "/ts.db")
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	t.Cleanup(func() { _ = tsStore.Close() })

	if _, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "password123",
		SiteName:       "Beacon Backfill Test",
		PublicViewMode: "minimal",
	}, time.Hour); err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	h := hub.New(cs, tsStore)
	t.Cleanup(h.Close)

	srv := NewServer(cs, tsStore, h, "")
	t.Cleanup(srv.Close)

	httpSrv := httptest.NewServer(srv.Handler())
	t.Cleanup(httpSrv.Close)

	enrollTok, err := cs.GetOrCreateEnrollToken()
	if err != nil {
		t.Fatalf("GetOrCreateEnrollToken: %v", err)
	}

	wsURL := "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws/agent"
	return srv, cs, tsStore, h, wsURL, enrollTok
}

func TestAgentWSBackfillHandshakeAndHandling(t *testing.T) {
	_, _, tsStore, h, wsURL, enrollTok := setupAgentWSTestServer(t)

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer conn.Close()

	if err := conn.WriteJSON(protocol.AgentHello{
		Type:        "agent.hello",
		EnrollToken: enrollTok,
		Name:        "backfill-node",
		Group:       "prod",
		OS:          "linux",
		Arch:        "amd64",
		Version:     "v1.0.0",
	}); err != nil {
		t.Fatalf("write hello: %v", err)
	}

	var welcome protocol.AgentWelcome
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if err := conn.ReadJSON(&welcome); err != nil {
		t.Fatalf("read welcome: %v", err)
	}
	if !welcome.HasCapability(protocol.CapabilityTelemetryBackfill) {
		t.Fatalf("expected server welcome to advertise %q, got capabilities=%v",
			protocol.CapabilityTelemetryBackfill, welcome.Capabilities)
	}

	const count = 150
	baseTS := time.Now().Unix() - int64(count*2) - 5
	points := make([]protocol.TelemetryBackfillPoint, count)
	for i := 0; i < count; i++ {
		points[i] = protocol.TelemetryBackfillPoint{
			TS:          baseTS + int64(i*2),
			CPU:         20.0 + float64(i%10),
			RAMUsed:     1_000_000_000,
			DiskUsed:    10_000_000_000,
			NetInBps:    1000,
			NetOutBps:   2000,
			NetTotalIn:  1_000_000 + int64(i*1000),
			NetTotalOut: 2_000_000 + int64(i*2000),
			Load1:       0.5,
			Uptime:      3600 + int64(i*2),
			TCPConns:    25,
			UDPConns:    4,
		}
	}

	// Send 1 batched backfill frame followed by 1 full live telemetry.report.
	if err := conn.WriteJSON(protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 3,
		Points:        points,
	}); err != nil {
		t.Fatalf("write telemetry.backfill: %v", err)
	}

	liveTS := time.Now().Unix()
	if err := conn.WriteJSON(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 3,
		Live: protocol.LiveSnapshot{
			TS:          liveTS,
			CPU:         35.5,
			RAMUsed:     1_500_000_000,
			DiskUsed:    10_000_000_000,
			NetTotalIn:  1_200_000,
			NetTotalOut: 2_400_000,
			Uptime:      3900,
			NetConns:    &protocol.NetConnStat{TCPEstablished: 30, UDPActive: 6},
			NICs:        []protocol.NICStat{{Name: "eth0", RxBps: 5000}},
		},
	}); err != nil {
		t.Fatalf("write telemetry.report: %v", err)
	}

	// Wait until hub processes both frames.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		node, err := h.SnapshotNode(welcome.NodeID, false, false, false)
		if err == nil && node != nil && node.Live.TS == liveTS && len(node.Live.NICs) == 1 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	node, err := h.SnapshotNode(welcome.NodeID, false, false, false)
	if err != nil || node == nil {
		t.Fatalf("SnapshotNode: %v", err)
	}
	if node.Live.TS != liveTS || len(node.Live.NICs) != 1 || node.Live.NetConns == nil {
		t.Fatalf("expected full live snapshot after backfill, got %+v", node.Live)
	}

	if err := tsStore.Flush(); err != nil {
		t.Fatalf("flush tsStore: %v", err)
	}
	gotPts, err := tsStore.QueryMetrics(welcome.NodeID, 4_000_000_000, 100_000_000_000, baseTS-10, liveTS+10, 1)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	if len(gotPts) != count+1 {
		t.Fatalf("expected %d persisted metric points (150 backfill + 1 live), got %d", count+1, len(gotPts))
	}
}

func TestAgentWSOlderAgentAndOversizedBackfillGuardrail(t *testing.T) {
	_, _, tsStore, h, wsURL, enrollTok := setupAgentWSTestServer(t)

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer conn.Close()

	if err := conn.WriteJSON(protocol.AgentHello{
		Type:        "agent.hello",
		EnrollToken: enrollTok,
		Name:        "legacy-agent-node",
		Group:       "prod",
		OS:          "linux",
		Arch:        "amd64",
		Version:     "v0.9.0",
	}); err != nil {
		t.Fatalf("write hello: %v", err)
	}

	var welcome protocol.AgentWelcome
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if err := conn.ReadJSON(&welcome); err != nil {
		t.Fatalf("read welcome: %v", err)
	}

	// Send an oversized backfill frame (> MaxTelemetryBackfillPoints) — server must drop it.
	oversized := make([]protocol.TelemetryBackfillPoint, protocol.MaxTelemetryBackfillPoints+1)
	for i := range oversized {
		oversized[i] = protocol.TelemetryBackfillPoint{
			TS:  time.Now().Unix() - 500 + int64(i),
			CPU: 10.0,
		}
	}
	if err := conn.WriteJSON(protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 1,
		Points:        oversized,
	}); err != nil {
		t.Fatalf("write oversized backfill: %v", err)
	}

	// Older agent sends standard full telemetry.report frames — must succeed normally.
	nowTS := time.Now().Unix()
	if err := conn.WriteJSON(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 1,
		Live: protocol.LiveSnapshot{
			TS:          nowTS,
			CPU:         41.0,
			RAMUsed:     512_000_000,
			DiskUsed:    5_000_000_000,
			NetTotalIn:  100_000,
			NetTotalOut: 200_000,
			Uptime:      600,
			NICs:        []protocol.NICStat{{Name: "eth0", RxBps: 100}},
		},
	}); err != nil {
		t.Fatalf("write legacy telemetry.report: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		node, err := h.SnapshotNode(welcome.NodeID, false, false, false)
		if err == nil && node != nil && node.Live.TS == nowTS {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	if err := tsStore.Flush(); err != nil {
		t.Fatalf("flush tsStore: %v", err)
	}
	pts, err := tsStore.QueryMetrics(welcome.NodeID, 2_000_000_000, 50_000_000_000, nowTS-1000, nowTS+10, 1)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	if len(pts) != 1 {
		t.Fatalf("expected only 1 persisted point (oversized backfill dropped, legacy report accepted), got %d", len(pts))
	}
}

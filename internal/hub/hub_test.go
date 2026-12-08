package hub

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newTestHub(t *testing.T) (*Hub, *core.Store, *ts.Store) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		_ = cs.Close()
		t.Fatalf("open ts.db: %v", err)
	}
	h := New(cs, tsStore)
	t.Cleanup(func() {
		h.Close()
		_ = tsStore.Close()
		_ = cs.Close()
	})
	return h, cs, tsStore
}

func makeWSPair(t *testing.T) (serverConn *websocket.Conn, clientConn *websocket.Conn, cleanup func()) {
	t.Helper()
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	srvConnCh := make(chan *websocket.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		srvConnCh <- c
	}))
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	cli, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		srv.Close()
		t.Fatalf("dial ws: %v", err)
	}
	sc := <-srvConnCh
	return sc, cli, func() {
		_ = cli.Close()
		_ = sc.Close()
		srv.Close()
	}
}

func TestHubFourStateMachineAndMasking(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:   "n-online",
		Group:  "prod",
		IPv4:   "203.0.113.55",
		IPv6:   "2001:db8::55",
		Region: "JP",
	}, "203.0.113.55")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	price := 12.5
	exp := time.Now().Add(30 * 24 * time.Hour).Unix()
	rem := "internal-note"
	_, _, _ = cs.UpdateNode(n1.ID, core.NodePatch{
		Price:     &price,
		ExpiredAt: &exp,
		Remark:    &rem,
	})
	h.InvalidateNodesCache()

	sc, cli, cleanup := makeWSPair(t)
	defer cleanup()

	// 1. Connected & fresh -> online
	h.RegisterAgent(n1.ID, sc)
	// Drain initial config.sync pushed by RegisterAgent
	var syncMsg protocol.ConfigSyncMessage
	_ = cli.SetReadDeadline(time.Now().Add(2 * time.Second))
	if err := cli.ReadJSON(&syncMsg); err != nil || syncMsg.Type != "config.sync" {
		t.Fatalf("expected config.sync on register, got err=%v msg=%+v", err, syncMsg)
	}

	snaps, err := h.SnapshotNodes(true, true, true)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("SnapshotNodes: %+v err=%v", snaps, err)
	}
	if snaps[0].Status != "online" {
		t.Fatalf("expected online, got %s", snaps[0].Status)
	}
	if snaps[0].IPv4 != "203.xx.xx.55" || snaps[0].IPv6 != "" || snaps[0].Price != 0 || snaps[0].Remark != "" {
		t.Fatalf("masking failed: %+v", snaps[0])
	}

	// 2. Muted while connected -> muted
	mutedUntil := time.Now().Add(10 * time.Minute).Unix()
	_, _, _ = cs.UpdateNode(n1.ID, core.NodePatch{MutedUntil: &mutedUntil})
	h.InvalidateNodesCache()
	snaps, _ = h.SnapshotNodes(false, false, false)
	if snaps[0].Status != "muted" {
		t.Fatalf("expected muted, got %s", snaps[0].Status)
	}

	// Unmute -> back to online, then simulate grace (lastSeen 10s ago)
	unmute := int64(0)
	_, _, _ = cs.UpdateNode(n1.ID, core.NodePatch{MutedUntil: &unmute})
	h.InvalidateNodesCache()

	h.mu.Lock()
	h.hot[n1.ID].lastSeenAt = time.Now().Unix() - 10
	h.mu.Unlock()
	_ = cs.UpdateNodeSync(n1.ID, 1, time.Now().Unix()-10)
	h.InvalidateNodesCache()
	snaps, _ = h.SnapshotNodes(false, false, false)
	if snaps[0].Status != "grace" {
		t.Fatalf("expected grace, got %s", snaps[0].Status)
	}

	// 3. Disconnected & stale -> offline
	h.UnregisterAgent(n1.ID, sc)
	h.mu.Lock()
	h.hot[n1.ID].lastSeenAt = time.Now().Unix() - 120
	h.mu.Unlock()
	_ = cs.UpdateNodeSync(n1.ID, 1, time.Now().Unix()-120)
	h.InvalidateNodesCache()
	snaps, _ = h.SnapshotNodes(false, false, false)
	if snaps[0].Status != "offline" {
		t.Fatalf("expected offline, got %s", snaps[0].Status)
	}

	if maskIPv4("") != "" || maskIPv4("invalid") != "invalid" {
		t.Fatalf("maskIPv4 edge cases failed")
	}
}

func TestHubTelemetryBatchFlushAndCalibrate(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	h := New(cs, tsStore)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-batch", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	// Send telemetry: should stay in memory until FlushDirty / Close (M4 P1)
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 3,
		Live:          protocol.LiveSnapshot{CPU: 33.3, NetTotalIn: 1000, NetTotalOut: 2000},
		ProbeResults:  []protocol.AgentProbeResult{{TaskID: "probe-cf-icmp", LatencyMs: 15.2}},
	})
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 4,
		Live:          protocol.LiveSnapshot{CPU: 44.4, NetTotalIn: 3000, NetTotalOut: 5000},
	})

	// Before flush, core.db should NOT have the traffic ledger yet
	ledgersBefore, _ := cs.LoadTrafficLedgers()
	if _, exists := ledgersBefore[n1.ID]; exists {
		t.Fatalf("expected ledger to be buffered in memory before flush")
	}

	// Close() must flush dirty state to core.db
	h.Close()

	ledgersAfter, err := cs.LoadTrafficLedgers()
	if err != nil {
		t.Fatalf("LoadTrafficLedgers: %v", err)
	}
	if l, ok := ledgersAfter[n1.ID]; !ok || l.AccIn != 3000 || l.AccOut != 5000 {
		t.Fatalf("expected flushed ledger (3000/5000), got %+v", ledgersAfter[n1.ID])
	}
	reloaded, _ := cs.GetNode(n1.ID)
	if reloaded.SyncedVersion != 4 {
		t.Fatalf("expected flushed SyncedVersion=4, got %d", reloaded.SyncedVersion)
	}

	// Re-open hub and test CalibrateTraffic across all limit types
	h2 := New(cs, tsStore)
	defer h2.Close()
	for _, lt := range []string{"sum", "up", "down", "max", "min"} {
		if err := h2.CalibrateTraffic(n1.ID, 1000, lt, 1); err != nil {
			t.Fatalf("CalibrateTraffic(%s): %v", lt, err)
		}
	}
	h2.InvalidateSettingsCache()
}

func TestHubUpgradeEvictAndStreamSessionDisconnect(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-upg", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	// Offline upgrade returns ErrAgentOffline
	if err := h.SendUpgrade(n1.ID, protocol.AgentUpgradeMessage{Version: "v1.2.0", URL: "https://example.com/agent"}); err != ErrAgentOffline {
		t.Fatalf("expected ErrAgentOffline, got %v", err)
	}

	agentSrv, agentCli, cleanupAgent := makeWSPair(t)
	defer cleanupAgent()
	h.RegisterAgent(n1.ID, agentSrv)

	// Drain initial config.sync
	var syncMsg protocol.ConfigSyncMessage
	_ = agentCli.SetReadDeadline(time.Now().Add(2 * time.Second))
	_ = agentCli.ReadJSON(&syncMsg)

	// SyncAllAgents pushes another config.sync
	h.SyncAllAgents()
	_ = agentCli.ReadJSON(&syncMsg)

	// SendUpgrade sends agent.upgrade frame
	if err := h.SendUpgrade(n1.ID, protocol.AgentUpgradeMessage{
		Version:   "v1.2.0",
		URL:       "https://example.com/agent",
		SHA256:    "abc123",
		Signature: "sig456",
	}); err != nil {
		t.Fatalf("SendUpgrade: %v", err)
	}
	var upg protocol.AgentUpgradeMessage
	if err := agentCli.ReadJSON(&upg); err != nil || upg.Type != "agent.upgrade" || upg.Version != "v1.2.0" {
		t.Fatalf("expected agent.upgrade frame, got err=%v msg=%+v", err, upg)
	}

	// Stream clients with session hashes
	s1Srv, s1Cli, c1 := makeWSPair(t)
	defer c1()
	s2Srv, s2Cli, c2 := makeWSPair(t)
	defer c2()
	pubSrv, pubCli, c3 := makeWSPair(t)
	defer c3()

	h.RegisterStream(s1Srv, true, "hash-sess-1")
	h.RegisterStream(s2Srv, true, "hash-sess-2")
	h.RegisterStream(pubSrv, false, "")

	h.BroadcastAlert(protocol.AlertEvent{ID: "ev-1", RuleName: "CPU", Status: "firing"})
	h.BroadcastAudit(protocol.AuditLogItem{ID: 1, Actor: "admin", Action: "node.update"})

	_ = s1Cli.SetReadDeadline(time.Now().Add(1 * time.Second))
	var m1 protocol.StreamMessage
	if err := s1Cli.ReadJSON(&m1); err != nil || m1.Type != "alert" {
		t.Fatalf("expected alert on s1, got err=%v msg=%+v", err, m1)
	}
	if err := s1Cli.ReadJSON(&m1); err != nil || m1.Type != "audit" {
		t.Fatalf("expected audit on s1, got err=%v msg=%+v", err, m1)
	}

	// DisconnectStreamBySession closes s1 only
	h.DisconnectStreamBySession("hash-sess-1")
	_ = s1Cli.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	if _, _, err := s1Cli.ReadMessage(); err == nil {
		t.Fatalf("expected s1 to be closed after DisconnectStreamBySession")
	}

	// s2 should still receive messages
	_ = s2Cli.SetReadDeadline(time.Now().Add(1 * time.Second))
	var m2 protocol.StreamMessage
	if err := s2Cli.ReadJSON(&m2); err != nil {
		t.Fatalf("expected s2 to stay open: %v", err)
	}

	// DisconnectOtherStreams keeping non-matching hash closes s2 but not public stream
	h.DisconnectOtherStreams("hash-sess-keep")
	_ = s2Cli.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	for {
		if _, _, err := s2Cli.ReadMessage(); err != nil {
			break
		}
	}
	// Public stream still receives alert
	_ = pubCli.SetReadDeadline(time.Now().Add(1 * time.Second))
	var mp protocol.StreamMessage
	if err := pubCli.ReadJSON(&mp); err != nil || mp.Type != "alert" {
		t.Fatalf("expected public stream to stay open and receive alert, got err=%v msg=%+v", err, mp)
	}

	// EvictNode disconnects agent
	h.EvictNode(n1.ID)
	if err := h.SendUpgrade(n1.ID, protocol.AgentUpgradeMessage{Version: "v1.3.0", URL: "https://example.com"}); err != ErrAgentOffline {
		t.Fatalf("expected ErrAgentOffline after EvictNode, got %v", err)
	}
}

func TestHubOfflineCalibrationAndSyncTrafficResetDay(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-cal", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	// Calibrate offline node (no telemetry in h.hot yet) to 50_000 bytes.
	if err := h.CalibrateTraffic(n1.ID, 50_000, "sum", 1); err != nil {
		t.Fatalf("CalibrateTraffic: %v", err)
	}

	// First telemetry reconnects with large lifetime boot counters; must not inflate Acc.
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{NetTotalIn: 1_000_000, NetTotalOut: 2_000_000},
	})
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{NetTotalIn: 1_001_500, NetTotalOut: 2_002_500},
	})

	nodes, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(nodes) != 1 {
		t.Fatalf("SnapshotNodes: err=%v len=%d", err, len(nodes))
	}
	if nodes[0].QuotaUsed != 54_000 {
		t.Fatalf("expected QuotaUsed=54000 (50000 calibrated + 4000 delta), got %d", nodes[0].QuotaUsed)
	}

	// Change reset_day on the node and sync ledger PeriodKey so usage isn't zeroed.
	newResetDay := 20
	if _, _, err := cs.UpdateNode(n1.ID, core.NodePatch{TrafficResetDay: &newResetDay}); err != nil {
		t.Fatalf("UpdateNode: %v", err)
	}
	h.InvalidateNodesCache()
	if err := h.SyncTrafficResetDay(n1.ID, newResetDay); err != nil {
		t.Fatalf("SyncTrafficResetDay: %v", err)
	}

	nodesAfter, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(nodesAfter) != 1 {
		t.Fatalf("SnapshotNodes after reset-day sync: err=%v len=%d", err, len(nodesAfter))
	}
	if nodesAfter[0].QuotaUsed != 54_000 {
		t.Fatalf("expected QuotaUsed=54000 after reset day sync, got %d", nodesAfter[0].QuotaUsed)
	}
}

func TestHubDirectionalCalibrationAndUptimeReboot(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-dir", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	// Initial telemetry with uptime
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{NetTotalIn: 100_000, NetTotalOut: 50_000, Uptime: 3600},
	})

	// Directional calibration: set in=392_120, out=172_350 independently
	inCal := int64(392_120)
	outCal := int64(172_350)
	if err := h.CalibrateTrafficDirectional(n1.ID, &inCal, &outCal, nil, "sum", 1); err != nil {
		t.Fatalf("CalibrateTrafficDirectional: %v", err)
	}

	nodes, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(nodes) != 1 {
		t.Fatalf("SnapshotNodes: err=%v len=%d", err, len(nodes))
	}
	if nodes[0].PeriodIn != 392_120 || nodes[0].PeriodOut != 172_350 || nodes[0].QuotaUsed != 564_470 {
		t.Fatalf("unexpected directional calibration snapshot: in=%d out=%d used=%d",
			nodes[0].PeriodIn, nodes[0].PeriodOut, nodes[0].QuotaUsed)
	}

	// Simulate host reboot (uptime drops 3600 -> 20) with new post-reboot counters
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{NetTotalIn: 10_000, NetTotalOut: 5_000, Uptime: 20},
	})

	nodesAfter, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(nodesAfter) != 1 {
		t.Fatalf("SnapshotNodes after reboot: err=%v len=%d", err, len(nodesAfter))
	}
	if nodesAfter[0].PeriodIn != 402_120 || nodesAfter[0].PeriodOut != 177_350 || nodesAfter[0].QuotaUsed != 579_470 {
		t.Fatalf("expected directional offsets preserved across reboot: in=%d out=%d used=%d",
			nodesAfter[0].PeriodIn, nodesAfter[0].PeriodOut, nodesAfter[0].QuotaUsed)
	}
}

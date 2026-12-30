package hub

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	"beacon/internal/traffic"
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

func TestSnapshotNodeMatchesSnapshotNodes(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:   "n-single-match",
		Group:  "prod",
		Tags:   []string{"edge", "jp"},
		IPv4:   "203.0.113.42",
		IPv6:   "2001:db8::42",
		Region: "JP",
	}, "203.0.113.42")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}

	price := 19.99
	cycle := 30
	currency := "USD"
	exp := time.Now().Add(30 * 24 * time.Hour).Unix()
	autoRenew := true
	rem := "secret-remark"
	limit := int64(1_000_000)
	limitType := "sum"
	resetDay := 1
	if _, _, err := cs.UpdateNode(n1.ID, core.NodePatch{
		BillingCycle:     &cycle,
		Price:            &price,
		Currency:         &currency,
		ExpiredAt:        &exp,
		AutoRenew:        &autoRenew,
		Remark:           &rem,
		TrafficLimit:     &limit,
		TrafficLimitType: &limitType,
		TrafficResetDay:  &resetDay,
	}); err != nil {
		t.Fatalf("UpdateNode: %v", err)
	}
	h.InvalidateNodesCache()

	sc, cli, cleanup := makeWSPair(t)
	defer cleanup()
	h.RegisterAgent(n1.ID, sc)
	var syncMsg protocol.ConfigSyncMessage
	_ = cli.SetReadDeadline(time.Now().Add(2 * time.Second))
	if err := cli.ReadJSON(&syncMsg); err != nil {
		t.Fatalf("drain config.sync: %v", err)
	}

	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 7,
		Live: protocol.LiveSnapshot{
			CPU:         25.5,
			NetTotalIn:  120_000,
			NetTotalOut: 80_000,
			TCPConns:    42,
			UDPConns:    9,
			NetConns: &protocol.NetConnStat{
				TCPTotal:       42,
				TCPEstablished: 30,
				UDPTotal:       9,
			},
		},
	})

	assertMatches := func(label, wantStatus string) {
		t.Helper()
		maskCases := []struct {
			name        string
			applyMask   bool
			maskIP      bool
			maskBilling bool
			maskConns   bool
		}{
			{name: "authed", applyMask: false},
			{name: "public-all", applyMask: true, maskIP: true, maskBilling: true, maskConns: true},
			{name: "public-ip-only", applyMask: true, maskIP: true, maskBilling: false, maskConns: false},
		}

		for _, mc := range maskCases {
			// Cold cache path
			h.InvalidateNodesCache()
			coldSnap, err := h.SnapshotNode(n1.ID, mc.applyMask, mc.maskIP, mc.maskBilling, mc.maskConns)
			if err != nil {
				t.Fatalf("[%s/%s] cold SnapshotNode err: %v", label, mc.name, err)
			}
			if coldSnap == nil {
				t.Fatalf("[%s/%s] cold SnapshotNode returned nil", label, mc.name)
			}
			if coldSnap.Status != wantStatus {
				t.Fatalf("[%s/%s] cold status = %q, want %q", label, mc.name, coldSnap.Status, wantStatus)
			}

			// Warm cache via SnapshotNodes
			allSnaps, err := h.SnapshotNodes(mc.applyMask, mc.maskIP, mc.maskBilling, mc.maskConns)
			if err != nil || len(allSnaps) != 1 {
				t.Fatalf("[%s/%s] SnapshotNodes err=%v len=%d", label, mc.name, err, len(allSnaps))
			}

			warmSnap, err := h.SnapshotNode(n1.ID, mc.applyMask, mc.maskIP, mc.maskBilling, mc.maskConns)
			if err != nil || warmSnap == nil {
				t.Fatalf("[%s/%s] warm SnapshotNode err=%v snap=%+v", label, mc.name, err, warmSnap)
			}

			if !reflect.DeepEqual(*coldSnap, allSnaps[0]) {
				t.Fatalf("[%s/%s] cold SnapshotNode mismatch:\ngot:  %+v\nwant: %+v", label, mc.name, *coldSnap, allSnaps[0])
			}
			if !reflect.DeepEqual(*warmSnap, allSnaps[0]) {
				t.Fatalf("[%s/%s] warm SnapshotNode mismatch:\ngot:  %+v\nwant: %+v", label, mc.name, *warmSnap, allSnaps[0])
			}
		}
	}

	// 1. online
	assertMatches("online", "online")

	// 2. muted
	mutedUntil := time.Now().Add(10 * time.Minute).Unix()
	_, _, _ = cs.UpdateNode(n1.ID, core.NodePatch{MutedUntil: &mutedUntil})
	assertMatches("muted", "muted")

	// 3. grace
	unmute := int64(0)
	_, _, _ = cs.UpdateNode(n1.ID, core.NodePatch{MutedUntil: &unmute})
	graceTS := time.Now().Unix() - 10
	h.mu.Lock()
	h.hot[n1.ID].lastSeenAt = graceTS
	h.mu.Unlock()
	_ = cs.UpdateNodeSync(n1.ID, 7, graceTS)
	assertMatches("grace", "grace")

	// 4. offline
	h.UnregisterAgent(n1.ID, sc)
	offlineTS := time.Now().Unix() - 120
	h.mu.Lock()
	h.hot[n1.ID].lastSeenAt = offlineTS
	h.mu.Unlock()
	_ = cs.UpdateNodeSync(n1.ID, 7, offlineTS)
	assertMatches("offline", "offline")

	// Missing node returns (nil, nil) on both warm and cold caches
	if missingWarm, err := h.SnapshotNode("non-existent-id", false, false, false); err != nil || missingWarm != nil {
		t.Fatalf("expected (nil, nil) on warm cache miss, got (%+v, %v)", missingWarm, err)
	}
	h.InvalidateNodesCache()
	if missingCold, err := h.SnapshotNode("non-existent-id", false, false, false); err != nil || missingCold != nil {
		t.Fatalf("expected (nil, nil) on cold cache miss, got (%+v, %v)", missingCold, err)
	}
}

func TestUpdateCachedNode(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "node-a", Group: "prod"}, "198.51.100.1")
	if err != nil {
		t.Fatalf("EnrollNode n1: %v", err)
	}
	n2, _, err := cs.EnrollNode(protocol.AgentHello{Name: "node-b", Group: "prod"}, "198.51.100.2")
	if err != nil {
		t.Fatalf("EnrollNode n2: %v", err)
	}

	// Warm the cache
	snaps, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(snaps) != 2 {
		t.Fatalf("SnapshotNodes: err=%v len=%d", err, len(snaps))
	}

	// Seed SSE cached frames and record cache generation
	h.cacheMu.Lock()
	h.latestSSEAuthed = []byte("authed-frame")
	h.latestSSEPublic = []byte("public-frame")
	genBefore := h.nodesCacheGen
	h.cacheMu.Unlock()

	// 1. In-place update when SortOrder is unchanged
	newName := "node-a-renamed"
	updated1, _, err := cs.UpdateNode(n1.ID, core.NodePatch{Name: &newName})
	if err != nil || updated1 == nil {
		t.Fatalf("UpdateNode n1: err=%v updated=%+v", err, updated1)
	}
	h.UpdateCachedNode(*updated1)

	h.cacheMu.RLock()
	loaded := h.nodesLoaded
	genAfter := h.nodesCacheGen
	sseAuthed := h.latestSSEAuthed
	ssePublic := h.latestSSEPublic
	h.cacheMu.RUnlock()

	if !loaded {
		t.Fatalf("expected nodesLoaded to remain true on in-place update")
	}
	if genAfter != genBefore+1 {
		t.Fatalf("expected nodesCacheGen=%d, got %d", genBefore+1, genAfter)
	}
	if sseAuthed != nil || ssePublic != nil {
		t.Fatalf("expected SSE frames to be cleared on UpdateCachedNode")
	}

	single, err := h.SnapshotNode(n1.ID, false, false, false)
	if err != nil || single == nil || single.Name != newName {
		t.Fatalf("SnapshotNode after in-place update: err=%v node=%+v", err, single)
	}
	all, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(all) != 2 || all[0].ID != n1.ID || all[0].Name != newName || all[1].ID != n2.ID {
		t.Fatalf("SnapshotNodes after in-place update: err=%v all=%+v", err, all)
	}

	// 2. SortOrder change falls back to full invalidation
	h.cacheMu.Lock()
	h.latestSSEAuthed = []byte("authed-frame-2")
	h.latestSSEPublic = []byte("public-frame-2")
	genBefore = h.nodesCacheGen
	h.cacheMu.Unlock()

	higherOrder := 100
	updated2, _, err := cs.UpdateNode(n2.ID, core.NodePatch{SortOrder: &higherOrder})
	if err != nil || updated2 == nil {
		t.Fatalf("UpdateNode n2 SortOrder: err=%v updated=%+v", err, updated2)
	}
	h.UpdateCachedNode(*updated2)

	h.cacheMu.RLock()
	loaded = h.nodesLoaded
	genAfter = h.nodesCacheGen
	sseAuthed = h.latestSSEAuthed
	ssePublic = h.latestSSEPublic
	cacheLen := len(h.nodesCache)
	mapLen := len(h.nodeByID)
	h.cacheMu.RUnlock()

	if loaded || cacheLen != 0 || mapLen != 0 {
		t.Fatalf("expected full cache invalidation on SortOrder change, got loaded=%v cacheLen=%d mapLen=%d", loaded, cacheLen, mapLen)
	}
	if genAfter != genBefore+1 {
		t.Fatalf("expected nodesCacheGen=%d, got %d", genBefore+1, genAfter)
	}
	if sseAuthed != nil || ssePublic != nil {
		t.Fatalf("expected SSE frames to be cleared on SortOrder change")
	}

	// Reload verifies new sort order (n2 first)
	reloaded, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(reloaded) != 2 || reloaded[0].ID != n2.ID || reloaded[1].ID != n1.ID {
		t.Fatalf("expected n2 ordered first after SortOrder update, got %+v", reloaded)
	}

	// 3. Missing node on loaded cache falls back to full invalidation
	h.UpdateCachedNode(protocol.NodeItem{ID: "unknown-node", Name: "ghost"})
	h.cacheMu.RLock()
	loaded = h.nodesLoaded
	h.cacheMu.RUnlock()
	if loaded {
		t.Fatalf("expected full invalidation when updating node absent from loaded cache")
	}

	// 4. Cold cache still bumps generation and clears SSE frames
	h.cacheMu.Lock()
	h.latestSSEAuthed = []byte("cold-authed")
	h.latestSSEPublic = []byte("cold-public")
	genBefore = h.nodesCacheGen
	h.cacheMu.Unlock()

	h.UpdateCachedNode(*updated1)
	h.cacheMu.RLock()
	loaded = h.nodesLoaded
	genAfter = h.nodesCacheGen
	sseAuthed = h.latestSSEAuthed
	ssePublic = h.latestSSEPublic
	h.cacheMu.RUnlock()

	if loaded {
		t.Fatalf("expected nodesLoaded to remain false on cold cache update")
	}
	if genAfter != genBefore+1 {
		t.Fatalf("expected nodesCacheGen=%d on cold cache update, got %d", genBefore+1, genAfter)
	}
	if sseAuthed != nil || ssePublic != nil {
		t.Fatalf("expected SSE frames to be cleared on cold cache update")
	}
}

func TestSyncTrafficResetDayBatch(t *testing.T) {
	h, cs, _ := newTestHub(t)

	// Empty nodeIDs is a no-op.
	if err := h.SyncTrafficResetDayBatch(nil, 15); err != nil {
		t.Fatalf("SyncTrafficResetDayBatch(nil): %v", err)
	}

	targetDay := 15
	targetPK := traffic.PeriodKey(time.Now(), targetDay)
	oldPK := "1999-01-01"

	h.mu.Lock()
	h.ledgers["node-1"] = traffic.Ledger{PeriodKey: oldPK, AccIn: 100, AccOut: 200, Initialized: true}
	h.ledgers["node-2"] = traffic.Ledger{PeriodKey: oldPK, AccIn: 300, AccOut: 400, Initialized: true}
	h.ledgers["node-already"] = traffic.Ledger{PeriodKey: targetPK, AccIn: 50, AccOut: 60, Initialized: true}
	h.ledgers["node-uninit"] = traffic.Ledger{PeriodKey: oldPK, Initialized: false}
	h.dirtyLedgers["node-1"] = struct{}{}
	h.dirtyLedgers["node-2"] = struct{}{}
	h.mu.Unlock()

	// Duplicate IDs, unknown ID, unchanged ID, and uninitialized ID should all be handled cleanly.
	ids := []string{"node-1", "node-2", "node-1", "node-already", "node-uninit", "node-missing"}
	if err := h.SyncTrafficResetDayBatch(ids, targetDay); err != nil {
		t.Fatalf("SyncTrafficResetDayBatch: %v", err)
	}

	h.mu.RLock()
	l1 := h.ledgers["node-1"]
	l2 := h.ledgers["node-2"]
	lUninit := h.ledgers["node-uninit"]
	_, dirty1 := h.dirtyLedgers["node-1"]
	_, dirty2 := h.dirtyLedgers["node-2"]
	h.mu.RUnlock()

	if l1.PeriodKey != targetPK || l2.PeriodKey != targetPK {
		t.Fatalf("expected node-1 and node-2 PeriodKey=%q, got %q and %q", targetPK, l1.PeriodKey, l2.PeriodKey)
	}
	if lUninit.PeriodKey != oldPK {
		t.Fatalf("expected uninitialized ledger unchanged, got %q", lUninit.PeriodKey)
	}
	if dirty1 || dirty2 {
		t.Fatalf("expected dirtyLedgers cleared after successful batch save, got dirty1=%v dirty2=%v", dirty1, dirty2)
	}

	persisted, err := cs.LoadTrafficLedgers()
	if err != nil {
		t.Fatalf("LoadTrafficLedgers: %v", err)
	}
	if len(persisted) != 2 || persisted["node-1"].PeriodKey != targetPK || persisted["node-2"].PeriodKey != targetPK {
		t.Fatalf("unexpected persisted ledgers: %+v", persisted)
	}

	// Verify failure recovery: when BatchSaveTrafficLedgers fails, affected node IDs are re-marked dirty for FlushDirty retry.
	failDir := t.TempDir()
	csFail, err := core.Open(filepath.Join(failDir, "core.db"))
	if err != nil {
		t.Fatalf("open fail core.db: %v", err)
	}
	tsFail, err := ts.Open(filepath.Join(failDir, "ts.db"))
	if err != nil {
		_ = csFail.Close()
		t.Fatalf("open fail ts.db: %v", err)
	}
	hFail := New(csFail, tsFail)
	t.Cleanup(func() {
		hFail.Close()
		_ = tsFail.Close()
	})
	hFail.mu.Lock()
	hFail.ledgers["node-1"] = traffic.Ledger{PeriodKey: oldPK, AccIn: 100, AccOut: 200, Initialized: true}
	hFail.ledgers["node-2"] = traffic.Ledger{PeriodKey: oldPK, AccIn: 300, AccOut: 400, Initialized: true}
	hFail.mu.Unlock()
	if err := csFail.Close(); err != nil {
		t.Fatalf("close core store to simulate write failure: %v", err)
	}
	err = hFail.SyncTrafficResetDayBatch([]string{"node-1", "node-2", "node-missing"}, targetDay)
	if err == nil {
		t.Fatalf("expected error from SyncTrafficResetDayBatch after closing core store")
	}
	hFail.mu.RLock()
	_, dirty1 = hFail.dirtyLedgers["node-1"]
	_, dirty2 = hFail.dirtyLedgers["node-2"]
	_, dirtyMissing := hFail.dirtyLedgers["node-missing"]
	hFail.mu.RUnlock()
	if !dirty1 || !dirty2 || dirtyMissing {
		t.Fatalf("expected affected nodes re-marked in dirtyLedgers on failure, got dirty1=%v dirty2=%v dirtyMissing=%v", dirty1, dirty2, dirtyMissing)
	}
}

func BenchmarkSyncTrafficResetDayBatch(b *testing.B) {
	const count = 100
	nodeIDs := make([]string, count)
	for i := 0; i < count; i++ {
		nodeIDs[i] = fmt.Sprintf("bench-node-%03d", i)
	}

	newBenchHub := func(b *testing.B) *Hub {
		b.Helper()
		dir := b.TempDir()
		cs, err := core.Open(filepath.Join(dir, "core.db"))
		if err != nil {
			b.Fatalf("open core.db: %v", err)
		}
		tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
		if err != nil {
			_ = cs.Close()
			b.Fatalf("open ts.db: %v", err)
		}
		h := New(cs, tsStore)
		b.Cleanup(func() {
			h.Close()
			_ = tsStore.Close()
			_ = cs.Close()
		})
		h.mu.Lock()
		for i, id := range nodeIDs {
			h.ledgers[id] = traffic.Ledger{
				PeriodKey:   "1999-01-01",
				AccIn:       int64(i * 1000),
				AccOut:      int64(i * 2000),
				Initialized: true,
			}
		}
		h.mu.Unlock()
		return h
	}

	b.Run("PerNodeLoop_100", func(b *testing.B) {
		h := newBenchHub(b)
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			day := 1
			if i%2 == 1 {
				day = 15
			}
			for _, id := range nodeIDs {
				if err := h.SyncTrafficResetDay(id, day); err != nil {
					b.Fatalf("SyncTrafficResetDay: %v", err)
				}
			}
		}
	})

	b.Run("Batch_100", func(b *testing.B) {
		h := newBenchHub(b)
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			day := 1
			if i%2 == 1 {
				day = 15
			}
			if err := h.SyncTrafficResetDayBatch(nodeIDs, day); err != nil {
				b.Fatalf("SyncTrafficResetDayBatch: %v", err)
			}
		}
	})
}

func TestRedactPublicAlertEvent(t *testing.T) {
	firing := protocol.AlertEvent{
		ID:        "ev-1",
		RuleID:    "rule-1",
		RuleName:  "High CPU",
		NodeID:    "node-1",
		NodeName:  "prod-1",
		Status:    "firing",
		Message:   "cpu 当前值 95.0 >= 阈值 80.0（持续 30s）",
		StartedAt: 1700000000,
	}
	redactedFiring := RedactPublicAlertEvent(firing)
	if redactedFiring.Message != "触发状态异常告警" {
		t.Fatalf("expected firing redacted message, got %q", redactedFiring.Message)
	}
	if firing.Message != "cpu 当前值 95.0 >= 阈值 80.0（持续 30s）" {
		t.Fatalf("expected original AlertEvent value not to be mutated")
	}
	if redactedFiring.ID != firing.ID || redactedFiring.RuleID != firing.RuleID || redactedFiring.NodeID != firing.NodeID || redactedFiring.Status != "firing" {
		t.Fatalf("expected non-message fields preserved, got %+v", redactedFiring)
	}

	resolved := firing
	resolved.Status = "resolved"
	resolved.Message = "cpu 已恢复正常，当前值 12.0"
	redactedResolved := RedactPublicAlertEvent(resolved)
	if redactedResolved.Message != "告警已恢复正常" {
		t.Fatalf("expected resolved redacted message, got %q", redactedResolved.Message)
	}
}

func TestHubBroadcastAlertRedactsPublicStream(t *testing.T) {
	h, _, _ := newTestHub(t)

	authedSrv, authedCli, cleanupAuthed := makeWSPair(t)
	defer cleanupAuthed()
	publicSrv, publicCli, cleanupPublic := makeWSPair(t)
	defer cleanupPublic()

	authedClient := h.RegisterStream(authedSrv, true, "sess-admin")
	defer h.UnregisterStream(authedClient)
	publicClient := h.RegisterStream(publicSrv, false, "")
	defer h.UnregisterStream(publicClient)

	events := []struct {
		ev            protocol.AlertEvent
		wantAuthedMsg string
		wantPublicMsg string
	}{
		{
			ev: protocol.AlertEvent{
				ID:        "ev-firing",
				RuleID:    "rule-cpu",
				RuleName:  "CPU High",
				NodeID:    "node-1",
				NodeName:  "edge-1",
				Status:    "firing",
				Message:   "cpu 当前值 98.5 >= 阈值 85.0（持续 60s）",
				StartedAt: 1700000100,
			},
			wantAuthedMsg: "cpu 当前值 98.5 >= 阈值 85.0（持续 60s）",
			wantPublicMsg: "触发状态异常告警",
		},
		{
			ev: protocol.AlertEvent{
				ID:         "ev-resolved",
				RuleID:     "rule-cpu",
				RuleName:   "CPU High",
				NodeID:     "node-1",
				NodeName:   "edge-1",
				Status:     "resolved",
				Message:    "cpu 已恢复正常，当前值 22.1",
				StartedAt:  1700000100,
				ResolvedAt: 1700000200,
			},
			wantAuthedMsg: "cpu 已恢复正常，当前值 22.1",
			wantPublicMsg: "告警已恢复正常",
		},
	}

	readAlert := func(cli *websocket.Conn) protocol.StreamMessage {
		t.Helper()
		_ = cli.SetReadDeadline(time.Now().Add(2 * time.Second))
		for {
			var msg protocol.StreamMessage
			if err := cli.ReadJSON(&msg); err != nil {
				t.Fatalf("ReadJSON: %v", err)
			}
			if msg.Type == "alert" {
				return msg
			}
		}
	}

	for _, tc := range events {
		h.BroadcastAlert(tc.ev)

		gotAuthed := readAlert(authedCli)
		if gotAuthed.Event == nil {
			t.Fatalf("authed client received nil event for %s", tc.ev.ID)
		}
		if gotAuthed.Event.Message != tc.wantAuthedMsg {
			t.Fatalf("authed client message mismatch for %s: got %q, want %q", tc.ev.ID, gotAuthed.Event.Message, tc.wantAuthedMsg)
		}
		if gotAuthed.Event.Status != tc.ev.Status || gotAuthed.Event.ID != tc.ev.ID {
			t.Fatalf("authed client metadata mismatch: got %+v, want %+v", gotAuthed.Event, tc.ev)
		}

		gotPublic := readAlert(publicCli)
		if gotPublic.Event == nil {
			t.Fatalf("public client received nil event for %s", tc.ev.ID)
		}
		if gotPublic.Event.Message != tc.wantPublicMsg {
			t.Fatalf("public client message mismatch for %s: got %q, want %q", tc.ev.ID, gotPublic.Event.Message, tc.wantPublicMsg)
		}
		if gotPublic.Event.Status != tc.ev.Status || gotPublic.Event.ID != tc.ev.ID {
			t.Fatalf("public client metadata mismatch: got %+v, want %+v", gotPublic.Event, tc.ev)
		}
	}
}

func TestHubHandleTelemetryBatchedProbesValidationAndCertDays(t *testing.T) {
	h, cs, tsStore := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-probes", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	certDays := 42
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{CPU: 10.0},
		ProbeResults: []protocol.AgentProbeResult{
			{TaskID: "probe-cf-icmp", TS: now - 1, LatencyMs: 11.5, CertDaysLeft: &certDays},
			{TaskID: "probe-cf-icmp", TS: 0, LatencyMs: 18.5},                   // TS=0 defaults to now
			{TaskID: "unknown-task", TS: now, LatencyMs: 5.0},                   // filtered out
			{TaskID: "probe-cf-icmp", TS: now - 999999, LatencyMs: 9.0},         // too old, filtered out
			{TaskID: "probe-cf-icmp", TS: now + 999999, LatencyMs: 9.0},         // too far future, filtered out
		},
	})

	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	pts, avgMs, lossPct, err := tsStore.QueryProbes(n1.ID, "probe-cf-icmp", now-60, now+60)
	if err != nil {
		t.Fatalf("QueryProbes: %v", err)
	}
	if len(pts) != 2 || avgMs != 15.0 || lossPct != 0 {
		t.Fatalf("expected 2 valid probe points with avg=15.0 loss=0, got len=%d avg=%v loss=%v", len(pts), avgMs, lossPct)
	}

	h.mu.RLock()
	gotCert, ok := h.certDays[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-cf-icmp"}]
	h.mu.RUnlock()
	if !ok || gotCert != certDays {
		t.Fatalf("expected certDays=%d, got ok=%v val=%d", certDays, ok, gotCert)
	}
}

func BenchmarkHubHandleTelemetryBatchedProbes(b *testing.B) {
	dir := b.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		b.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	h := New(cs, tsStore)
	defer h.Close()

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-bench", Group: "prod"}, "127.0.0.1")
	if err != nil {
		b.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	probes := make([]protocol.AgentProbeResult, 256)
	for i := range probes {
		probes[i] = protocol.AgentProbeResult{
			TaskID:    "probe-cf-icmp",
			TS:        now,
			LatencyMs: 12.5,
		}
	}
	rep := protocol.TelemetryReport{
		Type:         "telemetry.report",
		Live:         protocol.LiveSnapshot{CPU: 25.0, RAMUsed: 1024},
		ProbeResults: probes,
	}

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			h.HandleTelemetry(n1.ID, rep)
		}
	})
}


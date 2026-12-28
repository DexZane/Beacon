package hub

import (
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestProbeStatsWindowParityWithSQLite(t *testing.T) {
	st, err := ts.Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	now := int64(1_700_001_000)
	sinceTS := now - probeStatsWindowSec

	// Phase 1: Historical samples persisted in SQLite before a simulated Hub restart.
	// Includes out-of-window, exact boundary (ts == sinceTS), normal, lost, empty TaskID,
	// and duplicate (node_id, task_id, ts) keys with replacement semantics.
	seededSamples := []ts.ProbeRow{
		{NodeID: "n1", TaskID: "t1", TS: sinceTS - 1, LatencyMs: 999.0},  // out-of-window (excluded)
		{NodeID: "n1", TaskID: "t1", TS: sinceTS, LatencyMs: 10.2},       // exact lower boundary (included)
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 1, LatencyMs: -1},     // lost
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 2, LatencyMs: 50.0},   // will be replaced by 20.4
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 2, LatencyMs: 20.4},   // duplicate key: normal -> normal
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 3, LatencyMs: 30.0},   // will be replaced by -1
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 3, LatencyMs: -1},     // duplicate key: normal -> lost
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 4, LatencyMs: -1},     // will be replaced by 12.6
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 4, LatencyMs: 12.6},   // duplicate key: lost -> normal
		{NodeID: "n1", TaskID: "", TS: sinceTS + 5, LatencyMs: 20.0},     // empty TaskID (included in byNode, omitted from byTask)
		{NodeID: "n1", TaskID: "", TS: sinceTS + 5, LatencyMs: 25.0},     // duplicate key with empty TaskID
		{NodeID: "n2", TaskID: "t2", TS: sinceTS + 6, LatencyMs: -1},     // all-lost node/task
		{NodeID: "n4", TaskID: "t4", TS: sinceTS - 50, LatencyMs: 100.0}, // entirely out-of-window node
	}
	for _, r := range seededSamples {
		st.EnqueueProbe(r)
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush seeded samples: %v", err)
	}

	// Simulate Hub startup seeding from SQLite.
	seedRows, err := st.QueryRecentProbePoints(sinceTS, now)
	if err != nil {
		t.Fatalf("QueryRecentProbePoints: %v", err)
	}
	win := newProbeStatsWindow(probeStatsWindowSec)
	win.Seed(seedRows, now)

	// Phase 2: Live samples arriving after restart (including stale out-of-window,
	// duplicate timestamp replacing a seeded row, lost, empty TaskID, and new node).
	liveSamples := []ts.ProbeRow{
		{NodeID: "n1", TaskID: "t1", TS: sinceTS - 10, LatencyMs: 500.0}, // stale out-of-window
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 10, LatencyMs: 15.0},  // normal live
		{NodeID: "n1", TaskID: "t1", TS: sinceTS + 1, LatencyMs: 18.0},   // replaces seeded lost sample at sinceTS+1
		{NodeID: "n1", TaskID: "", TS: sinceTS + 11, LatencyMs: -1},      // empty TaskID lost
		{NodeID: "n3", TaskID: "t3", TS: sinceTS + 12, LatencyMs: 33.34}, // rounding check (33.3)
		{NodeID: "n3", TaskID: "t3", TS: sinceTS + 12, LatencyMs: 33.36}, // duplicate live replacement (33.4)
		{NodeID: "n3", TaskID: "t3", TS: sinceTS + 13, LatencyMs: 0.0},   // 0 ms counts as success (latency_ms >= 0)
	}
	for _, r := range liveSamples {
		st.EnqueueProbe(r)
		win.Add(r.NodeID, r.TaskID, r.TS, r.LatencyMs, now)
	}
	// Flush SQLite so INSERT OR REPLACE semantics apply to duplicate keys before comparing.
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush live samples: %v", err)
	}

	wantNode, wantTask, err := st.QueryRecentProbeStats(sinceTS)
	if err != nil {
		t.Fatalf("QueryRecentProbeStats: %v", err)
	}
	gotNode, gotTask := win.Snapshot(now)

	if !reflect.DeepEqual(gotNode, wantNode) {
		t.Fatalf("byNode mismatch at now:\n got: %+v\nwant: %+v", gotNode, wantNode)
	}
	if !reflect.DeepEqual(gotTask, wantTask) {
		t.Fatalf("byTask mismatch at now:\n got: %+v\nwant: %+v", gotTask, wantTask)
	}
	if _, exists := gotTask[ts.NodeTaskKey{NodeID: "n1", TaskID: ""}]; exists {
		t.Fatalf("expected empty TaskID to be omitted from byTask")
	}

	// Phase 3: Advance time so some seeded points expire while newer ones remain,
	// verifying exact parity with SQLite as seeded and live points roll out of the 180s window.
	laterNow := now + 7
	laterSince := laterNow - probeStatsWindowSec
	wantNodeLater, wantTaskLater, err := st.QueryRecentProbeStats(laterSince)
	if err != nil {
		t.Fatalf("QueryRecentProbeStats(later): %v", err)
	}
	gotNodeLater, gotTaskLater := win.Snapshot(laterNow)
	if !reflect.DeepEqual(gotNodeLater, wantNodeLater) {
		t.Fatalf("byNode mismatch after expiration:\n got: %+v\nwant: %+v", gotNodeLater, wantNodeLater)
	}
	if !reflect.DeepEqual(gotTaskLater, wantTaskLater) {
		t.Fatalf("byTask mismatch after expiration:\n got: %+v\nwant: %+v", gotTaskLater, wantTaskLater)
	}
	if _, exists := gotNodeLater["n2"]; exists {
		t.Fatalf("expected expired node n2 to be pruned from byNode")
	}
}

func TestProbeStatsWindowEvictionAndPruning(t *testing.T) {
	win := newProbeStatsWindow(probeStatsWindowSec)
	base := int64(1_700_000_000)

	// Feed samples across 600 seconds without calling Snapshot() to verify Add() itself
	// evicts expired buckets and prunes empty keys so memory stays strictly bounded.
	for sec := base; sec < base+600; sec++ {
		nodeID := fmt.Sprintf("node-%d", sec/100)
		win.Add(nodeID, "task-1", sec, 12.5, sec)
	}

	win.mu.Lock()
	bucketCount := len(win.buckets)
	nodeCount := len(win.byNode)
	taskCount := len(win.byTask)
	win.mu.Unlock()

	if bucketCount > probeStatsWindowSec+1 {
		t.Fatalf("expected at most %d retained buckets, got %d", probeStatsWindowSec+1, bucketCount)
	}
	// At sec = base+599, window is [base+419, base+599] => only node-4 and node-5 should remain.
	if nodeCount != 2 || taskCount != 2 {
		t.Fatalf("expected old node/task keys to be pruned (want 2, 2), got nodes=%d tasks=%d", nodeCount, taskCount)
	}

	// Advance past all retained samples and confirm everything is pruned cleanly.
	byNode, byTask := win.Snapshot(base + 1000)
	if len(byNode) != 0 || len(byTask) != 0 {
		t.Fatalf("expected empty snapshot after full expiry, got nodes=%d tasks=%d", len(byNode), len(byTask))
	}
	win.mu.Lock()
	if len(win.buckets) != 0 || len(win.byNode) != 0 || len(win.byTask) != 0 {
		win.mu.Unlock()
		t.Fatalf("expected all internal maps to be empty after full expiry")
	}
	win.mu.Unlock()
}

func TestHubHandleTelemetryStaleProbeIgnoredInWindowButEnqueued(t *testing.T) {
	h, cs, tsStore := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-stale", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	if err := cs.CreateProbe(protocol.ProbeTask{
		ID:          "t1",
		Name:        "Test Probe",
		Kind:        "icmp",
		Target:      "1.1.1.1",
		IntervalSec: 10,
		TimeoutMs:   2000,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	staleTS := now - probeStatsWindowSec - 30
	freshTS := now - 5

	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{TS: now, CPU: 10},
		ProbeResults: []protocol.AgentProbeResult{
			{TaskID: "t1", TS: staleTS, LatencyMs: 500.0},
			{TaskID: "t1", TS: freshTS, LatencyMs: 20.0},
		},
	})

	byNode, byTask := h.probeStats.Snapshot(now)
	want := ts.NodeProbeWindowStat{AvgLatencyMs: 20.0, LossPct: 0.0, SampleCount: 1}
	if byNode[n1.ID] != want || byTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "t1"}] != want {
		t.Fatalf("expected stale sample to be ignored by rolling window; got node=%+v task=%+v", byNode[n1.ID], byTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "t1"}])
	}

	// Verify the stale sample was still enqueued and persisted to SQLite.
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	pts, _, _, err := tsStore.QueryProbes(n1.ID, "t1", staleTS-1, now+1)
	if err != nil {
		t.Fatalf("QueryProbes: %v", err)
	}
	if len(pts) != 2 || pts[0].TS != staleTS || pts[1].TS != freshTS {
		t.Fatalf("expected both stale and fresh samples persisted in SQLite, got %+v", pts)
	}
}

// TestHubStartLoopZeroProbeQueriesDuringTicks is a regression test verifying that:
//  1. Hub.New seeds the rolling aggregator once from SQLite (preserving recent history across restarts).
//  2. Hub.startLoop with default rule-ping-loss enabled executes zero SQLite probe_points queries
//     during both direct ticks and real 2-second ticker firings.
//  3. Reverting Hub.startLoop to call h.ts.QueryRecentProbeStats would fail the ProbeQueryCount assertion.
func TestHubStartLoopZeroProbeQueriesDuringTicks(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	// Initialize system so core.IsInitialized() is true and default rule-ping-loss is active.
	if _, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon Test",
	}, 24*time.Hour); err != nil {
		t.Fatalf("SetupInitialSystem: %v", err)
	}

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "n-probe", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	// Pre-populate SQLite with recent probe samples prior to Hub.New (simulating server restart).
	now := time.Now().Unix()
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: n1.ID, TaskID: "probe-1", TS: now - 30, LatencyMs: 12.0})
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: n1.ID, TaskID: "probe-1", TS: now - 20, LatencyMs: -1})
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	queriesBeforeNew := tsStore.ProbeQueryCount()
	h := New(cs, tsStore)
	defer h.Close()

	if got := tsStore.ProbeQueryCount() - queriesBeforeNew; got != 1 {
		t.Fatalf("expected exactly 1 SQLite probe query during Hub.New startup seed, got %d", got)
	}
	if !h.alerts.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats() to be true with default rule-ping-loss enabled")
	}

	// Verify startup-seeded samples are present in the rolling aggregator.
	byNode, byTask := h.probeStats.Snapshot(time.Now().Unix())
	wantSeeded := ts.NodeProbeWindowStat{AvgLatencyMs: 12.0, LossPct: 50.0, SampleCount: 2}
	if byNode[n1.ID] != wantSeeded || byTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-1"}] != wantSeeded {
		t.Fatalf("unexpected seeded stats: node=%+v task=%+v want=%+v", byNode[n1.ID], byTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-1"}], wantSeeded)
	}

	// Feed live telemetry and execute multiple ticks (both direct and real 2s startLoop ticker).
	queriesBeforeTicks := tsStore.ProbeQueryCount()
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{TS: time.Now().Unix(), CPU: 15.0},
		ProbeResults: []protocol.AgentProbeResult{
			{TaskID: "probe-1", TS: time.Now().Unix(), LatencyMs: 18.0},
		},
	})

	h.runTick()
	h.runTick()
	// Wait for at least one real 2-second ticker firing inside Hub.startLoop.
	time.Sleep(2200 * time.Millisecond)

	if delta := tsStore.ProbeQueryCount() - queriesBeforeTicks; delta != 0 {
		t.Fatalf("expected 0 SQLite probe_points queries during Hub ticks, got %d", delta)
	}
}

func TestProbeStatsWindowRejectsFutureTimestampsAndCapsCardinality(t *testing.T) {
	win := newProbeStatsWindow(probeStatsWindowSec)
	win.maxTasksPerNode = 4
	now := int64(1_700_000_500)

	// Samples beyond now + probeMaxFutureSkewSec must be rejected across Add, AddTelemetry, and Seed.
	win.Add("n1", "t-future-add", now+probeMaxFutureSkewSec+1, 10.0, now)
	win.AddTelemetry("n1", []protocol.AgentProbeResult{
		{TaskID: "t-future-tel", TS: now + 86400, LatencyMs: 12.0},
	}, now)
	win.Seed([]ts.ProbeRow{
		{NodeID: "n1", TaskID: "t-future-seed", TS: now + 3600, LatencyMs: 15.0},
	}, now)

	byNode, byTask := win.Snapshot(now)
	if len(byNode) != 0 || len(byTask) != 0 {
		t.Fatalf("expected all far-future samples to be rejected, got nodes=%+v tasks=%+v", byNode, byTask)
	}

	// Small skew within probeMaxFutureSkewSec is allowed, and per-node task cardinality is capped.
	for i := 0; i < 10; i++ {
		win.Add("n1", fmt.Sprintf("task-%d", i), now+probeMaxFutureSkewSec, 20.0, now)
	}
	// Updating an existing task at the cap must still succeed.
	win.Add("n1", "task-0", now, 10.0, now)

	_, gotTask := win.Snapshot(now)
	if len(gotTask) != 4 {
		t.Fatalf("expected per-node task cardinality cap of 4, got %d", len(gotTask))
	}
	if stat := gotTask[ts.NodeTaskKey{NodeID: "n1", TaskID: "task-0"}]; stat.SampleCount != 2 {
		t.Fatalf("expected existing task-0 to accept additional samples at cap, got %+v", stat)
	}

	// Once time advances past windowSec + probeMaxFutureSkewSec, evictLocked must reclaim everything.
	afterExpiry := now + probeStatsWindowSec + probeMaxFutureSkewSec + 1
	endNode, endTask := win.Snapshot(afterExpiry)
	if len(endNode) != 0 || len(endTask) != 0 {
		t.Fatalf("expected full eviction after expiry, got nodes=%d tasks=%d", len(endNode), len(endTask))
	}
	win.mu.Lock()
	if len(win.buckets) != 0 || len(win.byNode) != 0 || len(win.byTask) != 0 || len(win.nodeTaskCount) != 0 {
		win.mu.Unlock()
		t.Fatalf("expected all internal maps empty after eviction")
	}
	win.mu.Unlock()
}

func BenchmarkProbeStatsSnapshot(b *testing.B) {
	datasets := []struct {
		name      string
		numNodes  int
		numProbes int
		interval  int
	}{
		{name: "50nodes_20probes_18k", numNodes: 50, numProbes: 20, interval: 10},  // 50 * 20 * 18 = 18,000 samples
		{name: "100nodes_20probes_72k", numNodes: 100, numProbes: 20, interval: 5}, // 100 * 20 * 36 = 72,000 samples
	}

	for _, ds := range datasets {
		b.Run(ds.name, func(b *testing.B) {
			st, err := ts.Open(filepath.Join(b.TempDir(), "ts.db"))
			if err != nil {
				b.Fatalf("open ts.db: %v", err)
			}
			defer st.Close()

			win := newProbeStatsWindow(probeStatsWindowSec)
			numSamples := probeStatsWindowSec / ds.interval
			now := int64(1_700_000_180)
			sinceTS := now - probeStatsWindowSec

			for n := 0; n < ds.numNodes; n++ {
				nodeID := fmt.Sprintf("node-%03d", n)
				for p := 0; p < ds.numProbes; p++ {
					taskID := fmt.Sprintf("probe-%02d", p)
					for i := 0; i < numSamples; i++ {
						lat := float64(10 + (n+p+i)%40)
						if (n+p+i)%15 == 0 {
							lat = -1
						}
						sampleTS := sinceTS + int64(i*ds.interval)
						st.EnqueueProbe(ts.ProbeRow{
							NodeID:    nodeID,
							TaskID:    taskID,
							TS:        sampleTS,
							LatencyMs: lat,
						})
						win.Add(nodeID, taskID, sampleTS, lat, now)
					}
				}
				if (n+1)%25 == 0 {
					if err := st.Flush(); err != nil {
						b.Fatalf("flush probe points: %v", err)
					}
				}
			}
			if err := st.Flush(); err != nil {
				b.Fatalf("flush probe points: %v", err)
			}

			wantTasks := ds.numNodes * ds.numProbes

			b.Run("SQLite_Before", func(b *testing.B) {
				b.ReportAllocs()
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					byNode, byTask, err := st.QueryRecentProbeStats(sinceTS)
					if err != nil {
						b.Fatalf("QueryRecentProbeStats: %v", err)
					}
					if len(byNode) != ds.numNodes || len(byTask) != wantTasks {
						b.Fatalf("unexpected sizes: nodes=%d tasks=%d", len(byNode), len(byTask))
					}
				}
			})

			b.Run("InMemory_After", func(b *testing.B) {
				queriesBefore := st.ProbeQueryCount()
				b.ReportAllocs()
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					byNode, byTask := win.Snapshot(now)
					if len(byNode) != ds.numNodes || len(byTask) != wantTasks {
						b.Fatalf("unexpected sizes: nodes=%d tasks=%d", len(byNode), len(byTask))
					}
				}
				b.StopTimer()
				if delta := st.ProbeQueryCount() - queriesBefore; delta != 0 {
					b.Fatalf("expected 0 SQLite probe queries, got %d", delta)
				}
			})
		})
	}
}

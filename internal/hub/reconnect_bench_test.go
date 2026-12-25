package hub

import (
	"fmt"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestRegisterAgentNonBlockingAndCoalescedSync(t *testing.T) {
	h, cs, _ := newTestHub(t)

	const agentCount = 24
	nodeIDs := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		grp := "prod"
		tags := []string{"asia"}
		if i%2 == 1 {
			grp = "edge"
			tags = []string{"eu"}
		}
		n, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("reg-%02d", i),
			Group: grp,
			Tags:  tags,
		}, "198.51.100.10")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
	}

	for i := 0; i < 20; i++ {
		grp := "prod"
		if i%2 == 1 {
			grp = "edge"
		}
		p := protocol.ProbeTask{
			ID:          fmt.Sprintf("reg-probe-%02d", i),
			Name:        fmt.Sprintf("Probe %d", i),
			Kind:        "tcp",
			Target:      "1.1.1.1:443",
			IntervalSec: 30,
			TimeoutMs:   2000,
			Enabled:     i < 16,
			Selector:    protocol.SelectorRule{Groups: []string{grp}},
		}
		if err := cs.CreateProbe(p); err != nil {
			t.Fatalf("CreateProbe %d: %v", i, err)
		}
	}

	// Warm caches before measuring.
	if _, err := h.getNodesCached(); err != nil {
		t.Fatalf("warm nodes cache: %v", err)
	}
	if _, err := cs.ListProbes(); err != nil {
		t.Fatalf("warm probes cache: %v", err)
	}
	nodeQueriesBefore := cs.NodeListQueryCount()
	probeQueriesBefore := cs.ProbeListQueryCount()

	gate := make(chan struct{})
	var recvMu sync.Mutex
	received := make(map[string]protocol.ConfigSyncMessage, agentCount)
	doneCh := make(chan struct{}, agentCount)

	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		<-gate
		recvMu.Lock()
		received[ac.nodeID] = msg
		recvMu.Unlock()
		doneCh <- struct{}{}
		return nil
	}

	// RegisterAgent must return immediately even while config.sync delivery is blocked.
	start := time.Now()
	for _, id := range nodeIDs {
		h.RegisterAgent(id, nil)
	}
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("RegisterAgent blocked for %v across %d agents; expected non-blocking enqueue", elapsed, agentCount)
	}

	close(gate)

	timeout := time.After(3 * time.Second)
	for i := 0; i < agentCount; i++ {
		select {
		case <-doneCh:
		case <-timeout:
			t.Fatalf("timed out waiting for %d/%d agents to receive config.sync", i, agentCount)
		}
	}

	if delta := cs.NodeListQueryCount() - nodeQueriesBefore; delta != 0 {
		t.Fatalf("expected 0 ListNodes SQLite queries on warm cache, got %d", delta)
	}
	if delta := cs.ProbeListQueryCount() - probeQueriesBefore; delta != 0 {
		t.Fatalf("expected 0 ListProbes SQLite queries on warm cache, got %d", delta)
	}

	settings, err := cs.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	allProbes, err := cs.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes: %v", err)
	}
	enabledProbes := filterEnabledProbes(allProbes)

	recvMu.Lock()
	defer recvMu.Unlock()
	for _, id := range nodeIDs {
		msg, ok := received[id]
		if !ok {
			t.Fatalf("agent %s did not receive config.sync", id)
		}
		node, err := cs.GetNode(id)
		if err != nil || node == nil {
			t.Fatalf("GetNode %s: %v", id, err)
		}
		want := buildConfigSyncMessage(*node, settings, enabledProbes)
		if msg.Type != want.Type || msg.ConfigVersion != want.ConfigVersion || msg.ReportIntervalMs != want.ReportIntervalMs || len(msg.Probes) != len(want.Probes) {
			t.Fatalf("agent %s config.sync mismatch:\n  got:  %+v\n  want: %+v", id, msg, want)
		}
	}
}

func TestUpsertCachedNodeInPlaceAndAppend(t *testing.T) {
	h, cs, _ := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{Name: "upsert-1", Group: "prod", Version: "v1.0.0"}, "198.51.100.1")
	if err != nil {
		t.Fatalf("EnrollNode n1: %v", err)
	}
	n2, _, err := cs.EnrollNode(protocol.AgentHello{Name: "upsert-2", Group: "prod", Version: "v1.0.0"}, "198.51.100.2")
	if err != nil {
		t.Fatalf("EnrollNode n2: %v", err)
	}

	// Warm cache.
	if _, err := h.SnapshotNodes(false, false, false); err != nil {
		t.Fatalf("SnapshotNodes warm: %v", err)
	}

	h.cacheMu.Lock()
	h.latestSSEAuthed = []byte("authed")
	h.latestSSEPublic = []byte("public")
	genBefore := h.nodesCacheGen
	h.cacheMu.Unlock()
	listQueriesBefore := cs.NodeListQueryCount()

	// 1. Reconnecting known node updates in place without bumping nodesCacheGen or clearing nodesLoaded.
	updatedN1 := core.ApplyNodeHello(n1, protocol.AgentHello{
		OS:      "linux",
		Arch:    "arm64",
		Version: "v2.0.0",
		IPv6:    "2001:db8::1",
	}, "198.51.100.11", time.Now().Unix())
	h.UpsertCachedNode(updatedN1)

	h.cacheMu.RLock()
	loaded := h.nodesLoaded
	genAfter := h.nodesCacheGen
	sseAuthed := h.latestSSEAuthed
	ssePublic := h.latestSSEPublic
	h.cacheMu.RUnlock()

	if !loaded {
		t.Fatalf("expected nodesLoaded to remain true on UpsertCachedNode")
	}
	if genAfter != genBefore {
		t.Fatalf("expected nodesCacheGen to remain %d on UpsertCachedNode, got %d", genBefore, genAfter)
	}
	if sseAuthed != nil || ssePublic != nil {
		t.Fatalf("expected SSE cached frames to be cleared on UpsertCachedNode")
	}

	gotN1, err := h.SnapshotNode(n1.ID, false, false, false)
	if err != nil || gotN1 == nil || gotN1.AgentVersion != "v2.0.0" || gotN1.IPv6 != "2001:db8::1" {
		t.Fatalf("SnapshotNode did not reflect in-place upsert: err=%v node=%+v", err, gotN1)
	}
	if cs.NodeListQueryCount() != listQueriesBefore {
		t.Fatalf("expected 0 ListNodes queries after in-place upsert, got %d", cs.NodeListQueryCount()-listQueriesBefore)
	}

	// 2. Appending a new node when order allows preserves nodesLoaded and nodesCacheGen.
	n3, _, err := cs.EnrollNode(protocol.AgentHello{Name: "upsert-3", Group: "prod", Version: "v1.0.0"}, "198.51.100.3")
	if err != nil {
		t.Fatalf("EnrollNode n3: %v", err)
	}
	h.UpsertCachedNode(n3)

	h.cacheMu.RLock()
	loaded = h.nodesLoaded
	genAfter = h.nodesCacheGen
	h.cacheMu.RUnlock()
	if !loaded || genAfter != genBefore {
		t.Fatalf("expected append upsert to keep nodesLoaded=true and gen=%d, got loaded=%v gen=%d", genBefore, loaded, genAfter)
	}
	all, err := h.SnapshotNodes(false, false, false)
	if err != nil || len(all) != 3 || all[0].ID != n1.ID || all[1].ID != n2.ID || all[2].ID != n3.ID {
		t.Fatalf("unexpected SnapshotNodes after append upsert: err=%v len=%d", err, len(all))
	}
	if cs.NodeListQueryCount() != listQueriesBefore {
		t.Fatalf("expected 0 ListNodes queries after append upsert, got %d", cs.NodeListQueryCount()-listQueriesBefore)
	}

	// 3. Cold cache upsert leaves nodesLoaded=false and does not bump nodesCacheGen.
	h.InvalidateNodesCache()
	h.cacheMu.RLock()
	coldGen := h.nodesCacheGen
	h.cacheMu.RUnlock()

	h.UpsertCachedNode(updatedN1)
	h.cacheMu.RLock()
	loaded = h.nodesLoaded
	genAfter = h.nodesCacheGen
	h.cacheMu.RUnlock()
	if loaded || genAfter != coldGen {
		t.Fatalf("expected cold upsert to keep loaded=false and gen=%d, got loaded=%v gen=%d", coldGen, loaded, genAfter)
	}
}

func TestGetNodesCachedSingleflightCoalescesColdLoads(t *testing.T) {
	h, cs, _ := newTestHub(t)

	for i := 0; i < 10; i++ {
		if _, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("sf-%02d", i),
			Group: "prod",
		}, "198.51.100.1"); err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
	}
	h.InvalidateNodesCache()

	var dbCalls atomic.Int64
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	h.listNodesFn = func() ([]protocol.NodeItem, error) {
		dbCalls.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		<-release
		return cs.ListNodes()
	}

	queriesBefore := cs.NodeListQueryCount()
	const callers = 50
	var wg sync.WaitGroup
	errCh := make(chan error, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			nodes, err := h.getNodesCached()
			if err != nil {
				errCh <- err
				return
			}
			if len(nodes) != 10 {
				errCh <- fmt.Errorf("expected 10 nodes, got %d", len(nodes))
			}
		}()
	}

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for singleflight load to start")
	}
	// Let remaining callers pile onto the in-flight load.
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Fatalf("concurrent getNodesCached failed: %v", err)
	}
	if got := dbCalls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 singleflight ListNodes call for %d concurrent callers, got %d", callers, got)
	}
	if got := cs.NodeListQueryCount() - queriesBefore; got != 1 {
		t.Fatalf("expected exactly 1 SQLite ListNodes query, got %d", got)
	}
}

type reconnectWaveMetrics struct {
	wallTime         time.Duration
	p95Latency       time.Duration
	maxLatency       time.Duration
	listNodesQueries int64
	listProbeQueries int64
}

func setupReconnectFixture(tb testing.TB, agentCount, probeCount int) (*Hub, *core.Store, []string, []string, *atomic.Int64, chan struct{}) {
	tb.Helper()
	dir := tb.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		tb.Fatalf("open core.db: %v", err)
	}
	tb.Cleanup(func() { _ = cs.Close() })

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		tb.Fatalf("open ts.db: %v", err)
	}
	tb.Cleanup(func() { _ = tsStore.Close() })

	nodeIDs := make([]string, 0, agentCount)
	tokens := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		grp := "prod"
		tags := []string{"asia"}
		if i%2 == 1 {
			grp = "edge"
			tags = []string{"eu"}
		}
		n, rawTok, err := cs.EnrollNode(protocol.AgentHello{
			Name:    fmt.Sprintf("wave-%03d", i),
			Group:   grp,
			Tags:    tags,
			OS:      "linux",
			Arch:    "amd64",
			Version: "v1.0.0",
		}, "198.51.100.10")
		if err != nil {
			tb.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
		tokens = append(tokens, rawTok)
	}

	for i := 0; i < probeCount; i++ {
		grp := "prod"
		if i%2 == 1 {
			grp = "edge"
		}
		p := protocol.ProbeTask{
			ID:          fmt.Sprintf("wave-probe-%02d", i),
			Name:        fmt.Sprintf("Wave Probe %d", i),
			Kind:        "tcp",
			Target:      "1.1.1.1:443",
			IntervalSec: 30,
			TimeoutMs:   2000,
			Enabled:     i < probeCount-2,
			Selector:    protocol.SelectorRule{Groups: []string{grp}},
		}
		if err := cs.CreateProbe(p); err != nil {
			tb.Fatalf("CreateProbe %d: %v", i, err)
		}
	}

	h := New(cs, tsStore)
	tb.Cleanup(h.Close)

	var syncRemaining atomic.Int64
	waveDoneCh := make(chan struct{}, 1)
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		if msg.Type != "config.sync" {
			return fmt.Errorf("unexpected msg type %q", msg.Type)
		}
		if syncRemaining.Add(-1) == 0 {
			select {
			case waveDoneCh <- struct{}{}:
			default:
			}
		}
		return nil
	}
	return h, cs, nodeIDs, tokens, &syncRemaining, waveDoneCh
}

func runConcurrentReconnectWave(tb testing.TB, h *Hub, cs *core.Store, nodeIDs, tokens []string, syncRemaining *atomic.Int64, waveDoneCh chan struct{}) reconnectWaveMetrics {
	tb.Helper()
	agentCount := len(nodeIDs)

	// Drain any leftover signal and reset counter for this wave.
	select {
	case <-waveDoneCh:
	default:
	}
	syncRemaining.Store(int64(agentCount))

	// Simulate server restart cold node cache.
	h.InvalidateNodesCache()
	nodesBefore := cs.NodeListQueryCount()
	probesBefore := cs.ProbeListQueryCount()

	stopReaders := make(chan struct{})
	var readerWG sync.WaitGroup
	// Concurrent SnapshotNodes readers (live dashboard)
	for r := 0; r < 4; r++ {
		readerWG.Add(1)
		go func() {
			defer readerWG.Done()
			for {
				select {
				case <-stopReaders:
					return
				default:
					_, _ = h.SnapshotNodes(false, false, false)
					time.Sleep(1 * time.Millisecond)
				}
			}
		}()
	}
	// Concurrent HandleTelemetry readers
	for r := 0; r < 4; r++ {
		readerWG.Add(1)
		go func(idx int) {
			defer readerWG.Done()
			nid := nodeIDs[idx%agentCount]
			for {
				select {
				case <-stopReaders:
					return
				default:
					h.HandleTelemetry(nid, protocol.TelemetryReport{
						Type: "telemetry.report",
						Live: protocol.LiveSnapshot{CPU: 12.5, NetTotalIn: 1024, NetTotalOut: 2048},
					})
					time.Sleep(1 * time.Millisecond)
				}
			}
		}(r)
	}

	latencies := make([]time.Duration, agentCount)
	startBarrier := make(chan struct{})
	var waveWG sync.WaitGroup
	for i := 0; i < agentCount; i++ {
		waveWG.Add(1)
		go func(idx int) {
			defer waveWG.Done()
			<-startBarrier
			t0 := time.Now()
			hello := protocol.AgentHello{
				Type:      "agent.hello",
				NodeToken: tokens[idx],
				OS:        "linux",
				Arch:      "amd64",
				Version:   "v1.1.0",
			}
			n, err := cs.FindNodeByToken(hello.NodeToken)
			if err != nil || n == nil {
				tb.Errorf("FindNodeByToken %d: err=%v", idx, err)
				return
			}
			now := time.Now().Unix()
			if err := cs.UpdateNodeHello(n.ID, hello, "198.51.100.10"); err != nil {
				tb.Errorf("UpdateNodeHello %d: %v", idx, err)
				return
			}
			h.UpsertCachedNode(core.ApplyNodeHello(*n, hello, "198.51.100.10", now))
			h.RegisterAgent(n.ID, nil)
			latencies[idx] = time.Since(t0)
		}(i)
	}

	wallStart := time.Now()
	close(startBarrier)
	waveWG.Wait()
	wallElapsed := time.Since(wallStart)

	select {
	case <-waveDoneCh:
	case <-time.After(5 * time.Second):
		close(stopReaders)
		readerWG.Wait()
		tb.Fatalf("timed out waiting for %d agents to receive config.sync (remaining=%d)", agentCount, syncRemaining.Load())
	}

	close(stopReaders)
	readerWG.Wait()

	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	p95Idx := int(float64(agentCount-1) * 0.95)
	return reconnectWaveMetrics{
		wallTime:         wallElapsed,
		p95Latency:       latencies[p95Idx],
		maxLatency:       latencies[agentCount-1],
		listNodesQueries: cs.NodeListQueryCount() - nodesBefore,
		listProbeQueries: cs.ProbeListQueryCount() - probesBefore,
	}
}

func TestConcurrentReconnectWaveRegression(t *testing.T) {
	for _, agentCount := range []int{50, 100, 200} {
		t.Run(fmt.Sprintf("%d_agents", agentCount), func(t *testing.T) {
			h, cs, nodeIDs, tokens, syncRemaining, waveDoneCh := setupReconnectFixture(t, agentCount, 20)
			m := runConcurrentReconnectWave(t, h, cs, nodeIDs, tokens, syncRemaining, waveDoneCh)
			t.Logf("agents=%d wall=%v p95=%v max=%v listNodes=%d listProbes=%d",
				agentCount, m.wallTime, m.p95Latency, m.maxLatency, m.listNodesQueries, m.listProbeQueries)

			if m.listNodesQueries > 1 {
				t.Fatalf("expected at most 1 ListNodes SQLite query during cold reconnect wave, got %d", m.listNodesQueries)
			}
			if m.listProbeQueries > 1 {
				t.Fatalf("expected at most 1 ListProbes SQLite query during reconnect wave, got %d", m.listProbeQueries)
			}
		})
	}
}

func BenchmarkConcurrentAgentReconnect(b *testing.B) {
	for _, agentCount := range []int{50, 100, 200} {
		b.Run(fmt.Sprintf("%d_agents", agentCount), func(b *testing.B) {
			h, cs, nodeIDs, tokens, syncRemaining, waveDoneCh := setupReconnectFixture(b, agentCount, 20)
			// Warm probes once before timing steady-state reconnect waves.
			if _, err := cs.ListProbes(); err != nil {
				b.Fatalf("warm ListProbes: %v", err)
			}

			var totalP95Ms, totalMaxMs float64
			var totalListNodes, totalListProbes int64

			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				m := runConcurrentReconnectWave(b, h, cs, nodeIDs, tokens, syncRemaining, waveDoneCh)
				totalP95Ms += float64(m.p95Latency.Microseconds()) / 1000.0
				totalMaxMs += float64(m.maxLatency.Microseconds()) / 1000.0
				totalListNodes += m.listNodesQueries
				totalListProbes += m.listProbeQueries
			}
			b.StopTimer()
			if b.N > 0 {
				b.ReportMetric(totalP95Ms/float64(b.N), "p95_ms")
				b.ReportMetric(totalMaxMs/float64(b.N), "max_ms")
				b.ReportMetric(float64(totalListNodes)/float64(b.N), "list_nodes/op")
				b.ReportMetric(float64(totalListProbes)/float64(b.N), "list_probes/op")
			}
		})
	}
}

package hub

import (
	"fmt"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestSyncAllAgentsConstantQueryCountAndFiltering(t *testing.T) {
	h, cs, _ := newTestHub(t)

	const agentCount = 25
	nodeIDs := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		grp := "prod"
		tags := []string{"asia"}
		if i%2 == 1 {
			grp = "edge"
			tags = []string{"eu"}
		}
		n, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("node-%02d", i),
			Group: grp,
			Tags:  tags,
		}, "127.0.0.1")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
	}

	// Create enabled and disabled probes with different selectors.
	probes := []protocol.ProbeTask{
		{
			ID: "probe-prod-only", Name: "Prod Only", Kind: "tcp", Target: "1.1.1.1:443",
			IntervalSec: 30, TimeoutMs: 2000, Enabled: true,
			Selector: protocol.SelectorRule{Groups: []string{"prod"}},
		},
		{
			ID: "probe-eu-tag", Name: "EU Tag", Kind: "icmp", Target: "8.8.8.8",
			IntervalSec: 30, TimeoutMs: 2000, Enabled: true,
			Selector: protocol.SelectorRule{Tags: []string{"eu"}},
		},
		{
			ID: "probe-disabled", Name: "Disabled", Kind: "tcp", Target: "9.9.9.9:53",
			IntervalSec: 30, TimeoutMs: 2000, Enabled: false,
			Selector: protocol.SelectorRule{},
		},
	}
	for _, p := range probes {
		if err := cs.CreateProbe(p); err != nil {
			t.Fatalf("CreateProbe %s: %v", p.ID, err)
		}
	}
	// Ensure disabled probe stays disabled in SQLite.
	if err := cs.SetProbeEnabled("probe-disabled", false); err != nil {
		t.Fatalf("SetProbeEnabled: %v", err)
	}
	if err := cs.BumpAllConfigVersions(); err != nil {
		t.Fatalf("BumpAllConfigVersions: %v", err)
	}
	h.InvalidateNodesCache()

	var nodeLoads atomic.Int64
	var probeLoads atomic.Int64
	h.loadNodesFn = func() ([]protocol.NodeItem, error) {
		nodeLoads.Add(1)
		return h.getNodesCached()
	}
	h.loadProbesFn = func() ([]protocol.ProbeTask, error) {
		probeLoads.Add(1)
		return cs.ListProbes()
	}

	var recvMu sync.Mutex
	received := make(map[string]protocol.ConfigSyncMessage, agentCount)
	doneCh := make(chan struct{}, agentCount)
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		recvMu.Lock()
		received[ac.nodeID] = msg
		recvMu.Unlock()
		doneCh <- struct{}{}
		return nil
	}

	h.mu.Lock()
	for _, id := range nodeIDs {
		h.agents[id] = &agentConn{nodeID: id}
	}
	h.mu.Unlock()

	h.SyncAllAgents()

	timeout := time.After(3 * time.Second)
	for i := 0; i < agentCount; i++ {
		select {
		case <-doneCh:
		case <-timeout:
			t.Fatalf("timed out waiting for %d/%d agents to receive config.sync", i, agentCount)
		}
	}

	if got := nodeLoads.Load(); got != 1 {
		t.Fatalf("expected exactly 1 node snapshot load for %d agents, got %d", agentCount, got)
	}
	if got := probeLoads.Load(); got != 1 {
		t.Fatalf("expected exactly 1 ListProbes query for %d agents, got %d", agentCount, got)
	}

	recvMu.Lock()
	defer recvMu.Unlock()
	for i, id := range nodeIDs {
		msg, ok := received[id]
		if !ok {
			t.Fatalf("agent %s did not receive config.sync", id)
		}
		if msg.Type != "config.sync" {
			t.Fatalf("agent %s: unexpected type %q", id, msg.Type)
		}
		if msg.ConfigVersion < 2 {
			t.Fatalf("agent %s: expected bumped ConfigVersion >= 2, got %d", id, msg.ConfigVersion)
		}
		hasProd := false
		hasEU := false
		for _, spec := range msg.Probes {
			if spec.ID == "probe-disabled" {
				t.Fatalf("agent %s received disabled probe", id)
			}
			if spec.ID == "probe-prod-only" {
				hasProd = true
			}
			if spec.ID == "probe-eu-tag" {
				hasEU = true
			}
		}
		if i%2 == 0 {
			if !hasProd || hasEU {
				t.Fatalf("prod/asia agent %s probe mismatch: hasProd=%v hasEU=%v probes=%+v", id, hasProd, hasEU, msg.Probes)
			}
		} else {
			if hasProd || !hasEU {
				t.Fatalf("edge/eu agent %s probe mismatch: hasProd=%v hasEU=%v probes=%+v", id, hasProd, hasEU, msg.Probes)
			}
		}
	}
}

func TestSyncAgentsTargetsSubsetOnly(t *testing.T) {
	h, cs, _ := newTestHub(t)

	nodeIDs := make([]string, 0, 5)
	for i := 0; i < 5; i++ {
		n, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("subset-%d", i),
			Group: "default",
		}, "127.0.0.1")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
	}
	h.InvalidateNodesCache()

	var nodeLoads atomic.Int64
	var probeLoads atomic.Int64
	h.loadNodesFn = func() ([]protocol.NodeItem, error) {
		nodeLoads.Add(1)
		return h.getNodesCached()
	}
	h.loadProbesFn = func() ([]protocol.ProbeTask, error) {
		probeLoads.Add(1)
		return cs.ListProbes()
	}

	var mu sync.Mutex
	counts := make(map[string]int)
	doneCh := make(chan string, 10)
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		mu.Lock()
		counts[ac.nodeID]++
		mu.Unlock()
		doneCh <- ac.nodeID
		return nil
	}

	// Register nodes 0..3 online; leave node 4 offline.
	h.mu.Lock()
	for i := 0; i < 4; i++ {
		h.agents[nodeIDs[i]] = &agentConn{nodeID: nodeIDs[i]}
	}
	h.mu.Unlock()

	h.SyncAgents([]string{nodeIDs[0], nodeIDs[2], nodeIDs[4]})

	timeout := time.After(2 * time.Second)
	for i := 0; i < 2; i++ {
		select {
		case <-doneCh:
		case <-timeout:
			t.Fatalf("timed out waiting for targeted agents")
		}
	}
	// Give workers a brief moment to confirm no unintended agents are sent to.
	time.Sleep(50 * time.Millisecond)

	mu.Lock()
	defer mu.Unlock()
	if counts[nodeIDs[0]] != 1 || counts[nodeIDs[2]] != 1 {
		t.Fatalf("expected targeted online agents to receive 1 sync each, got %+v", counts)
	}
	if counts[nodeIDs[1]] != 0 || counts[nodeIDs[3]] != 0 || counts[nodeIDs[4]] != 0 {
		t.Fatalf("unexpected sync to non-targeted/offline agents: %+v", counts)
	}
	if nodeLoads.Load() != 1 || probeLoads.Load() != 1 {
		t.Fatalf("expected 1 node load and 1 probe load, got nodes=%d probes=%d", nodeLoads.Load(), probeLoads.Load())
	}
}

func TestSyncAllAgentsAsyncBoundedFanOutWithSlowAgent(t *testing.T) {
	h, cs, _ := newTestHub(t)

	const totalAgents = 24
	const slowAgents = 2
	const healthyAgents = totalAgents - slowAgents

	nodeIDs := make([]string, 0, totalAgents)
	slowSet := make(map[string]bool, slowAgents)
	for i := 0; i < totalAgents; i++ {
		n, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("fanout-%02d", i),
			Group: "prod",
		}, "127.0.0.1")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
		if i < slowAgents {
			slowSet[n.ID] = true
		}
	}
	h.InvalidateNodesCache()

	releaseSlow := make(chan struct{})
	slowStarted := make(chan string, slowAgents)
	healthyDone := make(chan string, healthyAgents)
	slowDone := make(chan string, slowAgents)

	var inFlight atomic.Int64
	var maxConcurrent atomic.Int64
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		cur := inFlight.Add(1)
		for {
			prev := maxConcurrent.Load()
			if cur <= prev || maxConcurrent.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)

		if slowSet[ac.nodeID] {
			slowStarted <- ac.nodeID
			<-releaseSlow
			slowDone <- ac.nodeID
			return nil
		}
		// Small write latency to exercise concurrent fan-out across workers.
		time.Sleep(15 * time.Millisecond)
		healthyDone <- ac.nodeID
		return nil
	}

	h.mu.Lock()
	for _, id := range nodeIDs {
		h.agents[id] = &agentConn{nodeID: id}
	}
	h.mu.Unlock()

	callStart := time.Now()
	h.SyncAllAgents()
	if elapsed := time.Since(callStart); elapsed > 50*time.Millisecond {
		t.Fatalf("SyncAllAgents blocked caller for %v; expected non-blocking return", elapsed)
	}

	// All healthy agents must complete promptly even while slow agents remain blocked.
	healthyStart := time.Now()
	timeout := time.After(2 * time.Second)
	for i := 0; i < healthyAgents; i++ {
		select {
		case <-healthyDone:
		case <-timeout:
			t.Fatalf("timed out waiting for healthy agent %d/%d while slow agents blocked", i, healthyAgents)
		}
	}
	if elapsed := time.Since(healthyStart); elapsed > 1*time.Second {
		t.Fatalf("healthy agents delayed by slow agents: took %v", elapsed)
	}

	// Confirm slow agents actually started and are still blocked.
	for i := 0; i < slowAgents; i++ {
		select {
		case <-slowStarted:
		case <-time.After(1 * time.Second):
			t.Fatalf("expected slow agent %d to start", i)
		}
	}
	close(releaseSlow)
	for i := 0; i < slowAgents; i++ {
		select {
		case <-slowDone:
		case <-time.After(1 * time.Second):
			t.Fatalf("expected slow agent %d to finish after release", i)
		}
	}

	if got := maxConcurrent.Load(); got < 2 {
		t.Fatalf("expected concurrent fan-out (>1), got maxConcurrent=%d", got)
	}
	if got := maxConcurrent.Load(); got > int64(configSyncWorkerCount) {
		t.Fatalf("expected concurrent writes <= %d, got %d", configSyncWorkerCount, got)
	}
}

func TestSyncAllAgentsCoalescesRapidEditsAndDeliversLatestVersion(t *testing.T) {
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

	// Capture baseline goroutine count after DB pools start and before Hub.New().
	runtime.GC()
	time.Sleep(20 * time.Millisecond)
	baseGoroutines := runtime.NumGoroutine()

	h := New(cs, tsStore)

	const agentCount = 12
	nodeIDs := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		n, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("rapid-%02d", i),
			Group: "prod",
		}, "127.0.0.1")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
	}
	h.InvalidateNodesCache()

	var mu sync.Mutex
	history := make(map[string][]int, agentCount)
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		// Simulate modest network write time so rapid triggers overlap in-flight sends.
		time.Sleep(5 * time.Millisecond)
		mu.Lock()
		history[ac.nodeID] = append(history[ac.nodeID], msg.ConfigVersion)
		mu.Unlock()
		return nil
	}

	h.mu.Lock()
	for _, id := range nodeIDs {
		h.agents[id] = &agentConn{nodeID: id}
	}
	h.mu.Unlock()

	const edits = 15
	for i := 0; i < edits; i++ {
		if err := cs.BumpAllConfigVersions(); err != nil {
			t.Fatalf("BumpAllConfigVersions %d: %v", i, err)
		}
		h.InvalidateNodesCache()
		h.SyncAllAgents()
		if i%3 == 0 {
			time.Sleep(2 * time.Millisecond)
		}
	}

	// Nodes start at config_version=1, so after `edits` bumps expected latest is 1 + edits.
	expectedLatest := 1 + edits
	deadline := time.Now().Add(3 * time.Second)
	for {
		allConverged := true
		mu.Lock()
		for _, id := range nodeIDs {
			vers := history[id]
			if len(vers) == 0 || vers[len(vers)-1] != expectedLatest {
				allConverged = false
				break
			}
		}
		mu.Unlock()
		if allConverged {
			break
		}
		if time.Now().After(deadline) {
			mu.Lock()
			t.Fatalf("agents did not converge to ConfigVersion=%d: %+v", expectedLatest, history)
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Verify monotonic (non-decreasing) versions per agent: no stale push ever overwrote newer state.
	mu.Lock()
	for _, id := range nodeIDs {
		vers := history[id]
		for i := 1; i < len(vers); i++ {
			if vers[i] < vers[i-1] {
				t.Fatalf("agent %s received stale config version out of order: %v", id, vers)
			}
		}
	}
	mu.Unlock()

	// Close Hub and verify no leaked goroutines.
	h.Close()
	var afterGoroutines int
	leakDeadline := time.Now().Add(1 * time.Second)
	for {
		runtime.GC()
		afterGoroutines = runtime.NumGoroutine()
		if afterGoroutines <= baseGoroutines+2 {
			break
		}
		if time.Now().After(leakDeadline) {
			t.Fatalf("goroutine leak detected after Hub.Close(): before=%d after=%d", baseGoroutines, afterGoroutines)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func BenchmarkSyncAllAgents(b *testing.B) {
	dir := b.TempDir()
	coreStore, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		b.Fatalf("open core: %v", err)
	}
	defer coreStore.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	const agentCount = 64
	nodeIDs := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		n, _, err := coreStore.EnrollNode(protocol.AgentHello{
			Name:  fmt.Sprintf("bench-sync-%02d", i),
			Group: "prod",
			Tags:  []string{"edge", "asia"},
		}, "198.51.100.10")
		if err != nil {
			b.Fatalf("enroll node %d: %v", i, err)
		}
		nodeIDs = append(nodeIDs, n.ID)
	}
	for i := 0; i < 16; i++ {
		p := protocol.ProbeTask{
			ID:          fmt.Sprintf("bench-probe-%02d", i),
			Name:        fmt.Sprintf("Probe %d", i),
			Kind:        "tcp",
			Target:      "1.1.1.1:443",
			IntervalSec: 30,
			TimeoutMs:   2000,
			Enabled:     i%2 == 0,
			Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
		}
		if err := coreStore.CreateProbe(p); err != nil {
			b.Fatalf("CreateProbe %d: %v", i, err)
		}
		if i%2 == 1 {
			_ = coreStore.SetProbeEnabled(p.ID, false)
		}
	}

	h := New(coreStore, tsStore)
	defer h.Close()

	doneCh := make(chan struct{}, agentCount*2)
	h.sendConfigFn = func(ac *agentConn, msg protocol.ConfigSyncMessage) error {
		doneCh <- struct{}{}
		return nil
	}
	h.mu.Lock()
	for _, id := range nodeIDs {
		h.agents[id] = &agentConn{nodeID: id}
	}
	h.mu.Unlock()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		h.InvalidateNodesCache()
		h.SyncAllAgents()
		for j := 0; j < agentCount; j++ {
			<-doneCh
		}
	}
}

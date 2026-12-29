package hub

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestAllowedProbeCacheInvalidationOnProbeMutations(t *testing.T) {
	h, cs, _ := newTestHub(t)

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:  "probe-cache-node",
		Group: "prod",
		Tags:  []string{"edge", "hk"},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	sendProbe := func(taskID string, tsVal int64) int {
		h.HandleTelemetry(node.ID, protocol.TelemetryReport{
			Type: "telemetry.report",
			Live: protocol.LiveSnapshot{TS: tsVal, CPU: 10},
			ProbeResults: []protocol.AgentProbeResult{
				{TaskID: taskID, TS: tsVal, LatencyMs: 12.0},
			},
		})
		_, byTask := h.probeStats.Snapshot(tsVal)
		return byTask[ts.NodeTaskKey{NodeID: node.ID, TaskID: taskID}].SampleCount
	}

	// 1. Before probe exists: rejected (and cached as empty/nil for this generation).
	if got := sendProbe("p1", now); got != 0 {
		t.Fatalf("expected probe p1 rejected before creation, got count=%d", got)
	}

	// 2. CreateProbe -> immediately authorized on next frame.
	p1 := protocol.ProbeTask{
		ID:          "p1",
		Name:        "Probe 1",
		Kind:        "icmp",
		Target:      "1.1.1.1",
		IntervalSec: 10,
		TimeoutMs:   2000,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
		Enabled:     true,
	}
	if err := cs.CreateProbe(p1); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}
	if got := sendProbe("p1", now+1); got != 1 {
		t.Fatalf("expected probe p1 accepted after CreateProbe, got count=%d", got)
	}

	// 3. UpdateProbe to non-matching group -> immediately rejected.
	p1.Selector = protocol.SelectorRule{Groups: []string{"staging"}}
	if _, err := cs.UpdateProbe(p1); err != nil {
		t.Fatalf("UpdateProbe(selector): %v", err)
	}
	if got := sendProbe("p1", now+2); got != 1 {
		t.Fatalf("expected probe p1 rejected after selector mismatch, got count=%d", got)
	}

	// 4. UpdateProbe back to matching group -> immediately accepted again.
	p1.Selector = protocol.SelectorRule{Groups: []string{"prod"}}
	if _, err := cs.UpdateProbe(p1); err != nil {
		t.Fatalf("UpdateProbe(restore): %v", err)
	}
	if got := sendProbe("p1", now+3); got != 2 {
		t.Fatalf("expected probe p1 accepted after selector restore, got count=%d", got)
	}

	// 5. Disable probe -> immediately rejected.
	p1.Enabled = false
	if _, err := cs.UpdateProbe(p1); err != nil {
		t.Fatalf("UpdateProbe(disable): %v", err)
	}
	if got := sendProbe("p1", now+4); got != 2 {
		t.Fatalf("expected probe p1 rejected after disable, got count=%d", got)
	}

	// 6. Re-enable then delete probe -> accepted then immediately rejected.
	p1.Enabled = true
	if _, err := cs.UpdateProbe(p1); err != nil {
		t.Fatalf("UpdateProbe(enable): %v", err)
	}
	if got := sendProbe("p1", now+5); got != 3 {
		t.Fatalf("expected probe p1 accepted after re-enable, got count=%d", got)
	}
	if err := cs.DeleteProbe(p1.ID); err != nil {
		t.Fatalf("DeleteProbe: %v", err)
	}
	if got := sendProbe("p1", now+6); got != 3 {
		t.Fatalf("expected probe p1 rejected after DeleteProbe, got count=%d", got)
	}
}

func TestAllowedProbeCacheInvalidationOnNodeSelectorMutations(t *testing.T) {
	h, cs, _ := newTestHub(t)

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:  "selector-node",
		Group: "prod",
		Tags:  []string{"blue"},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	for _, p := range []protocol.ProbeTask{
		{
			ID:          "probe-prod",
			Name:        "Prod Probe",
			Kind:        "icmp",
			Target:      "1.1.1.1",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
			Enabled:     true,
		},
		{
			ID:          "probe-staging",
			Name:        "Staging Probe",
			Kind:        "icmp",
			Target:      "8.8.8.8",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{"staging"}},
			Enabled:     true,
		},
		{
			ID:          "probe-green",
			Name:        "Green Tag Probe",
			Kind:        "icmp",
			Target:      "9.9.9.9",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Tags: []string{"green"}},
			Enabled:     true,
		},
	} {
		if err := cs.CreateProbe(p); err != nil {
			t.Fatalf("CreateProbe(%s): %v", p.ID, err)
		}
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	sendProbe := func(taskID string, tsVal int64) int {
		h.HandleTelemetry(node.ID, protocol.TelemetryReport{
			Type: "telemetry.report",
			Live: protocol.LiveSnapshot{TS: tsVal, CPU: 15},
			ProbeResults: []protocol.AgentProbeResult{
				{TaskID: taskID, TS: tsVal, LatencyMs: 10.0},
			},
		})
		_, byTask := h.probeStats.Snapshot(tsVal)
		return byTask[ts.NodeTaskKey{NodeID: node.ID, TaskID: taskID}].SampleCount
	}

	// Warm cache: prod allowed, staging rejected.
	if got := sendProbe("probe-prod", now); got != 1 {
		t.Fatalf("expected probe-prod accepted initially, got %d", got)
	}
	if got := sendProbe("probe-staging", now+1); got != 0 {
		t.Fatalf("expected probe-staging rejected initially, got %d", got)
	}

	// 1. UpdateCachedNode changes Group -> immediately flips authorization.
	updated := node
	updated.Group = "staging"
	h.UpdateCachedNode(updated)
	if got := sendProbe("probe-prod", now+2); got != 1 {
		t.Fatalf("expected probe-prod rejected after UpdateCachedNode group change, got %d", got)
	}
	if got := sendProbe("probe-staging", now+3); got != 1 {
		t.Fatalf("expected probe-staging accepted after UpdateCachedNode group change, got %d", got)
	}

	// 2. UpsertCachedNode non-selector update keeps nodesCacheGen and nodeSelectorGen unchanged.
	h.cacheMu.RLock()
	nodesGenBefore := h.nodesCacheGen
	h.cacheMu.RUnlock()
	selGenBefore := h.nodeSelectorGen.Load()

	nonSelectorUpdate := updated
	nonSelectorUpdate.Region = "US"
	h.UpsertCachedNode(nonSelectorUpdate)

	h.cacheMu.RLock()
	nodesGenAfter := h.nodesCacheGen
	h.cacheMu.RUnlock()
	if nodesGenAfter != nodesGenBefore {
		t.Fatalf("expected UpsertCachedNode non-selector update to keep nodesCacheGen=%d, got %d", nodesGenBefore, nodesGenAfter)
	}
	if h.nodeSelectorGen.Load() != selGenBefore {
		t.Fatalf("expected UpsertCachedNode non-selector update to keep nodeSelectorGen=%d, got %d", selGenBefore, h.nodeSelectorGen.Load())
	}

	// 3. UpsertCachedNode changes Tags -> keeps nodesCacheGen unchanged, bumps nodeSelectorGen, updates authorization.
	tagUpdate := nonSelectorUpdate
	tagUpdate.Tags = []string{"green"}
	h.UpsertCachedNode(tagUpdate)

	h.cacheMu.RLock()
	nodesGenAfterTag := h.nodesCacheGen
	h.cacheMu.RUnlock()
	if nodesGenAfterTag != nodesGenBefore {
		t.Fatalf("expected UpsertCachedNode tag update to preserve nodesCacheGen=%d, got %d", nodesGenBefore, nodesGenAfterTag)
	}
	if got := sendProbe("probe-green", now+4); got != 1 {
		t.Fatalf("expected probe-green accepted after UpsertCachedNode tag change, got %d", got)
	}

	// 4. InvalidateNodesCache reloads original Group="prod", Tags=["blue"] from core.db -> updates authorization.
	h.InvalidateNodesCache()
	if got := sendProbe("probe-green", now+5); got != 1 {
		t.Fatalf("expected probe-green rejected after InvalidateNodesCache reload, got %d", got)
	}
	if got := sendProbe("probe-prod", now+6); got != 2 {
		t.Fatalf("expected probe-prod accepted again after InvalidateNodesCache reload, got %d", got)
	}
}

func TestAllowedProbeCacheBypassedWithLoadProbesHook(t *testing.T) {
	h, cs, _ := newTestHub(t)

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:  "hook-node",
		Group: "prod",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	calls := 0
	h.loadProbesFn = func() ([]protocol.ProbeTask, error) {
		calls++
		return []protocol.ProbeTask{
			{
				ID:       fmt.Sprintf("hook-probe-%d", calls),
				Enabled:  true,
				Selector: protocol.SelectorRule{Groups: []string{"prod"}},
			},
		}, nil
	}

	allowed1 := h.allowedProbeTasksForNode(node)
	allowed2 := h.allowedProbeTasksForNode(node)
	if calls != 2 {
		t.Fatalf("expected loadProbesFn to be called twice (cache bypassed), got %d", calls)
	}
	if _, ok := allowed1["hook-probe-1"]; !ok {
		t.Fatalf("expected hook-probe-1 in first call, got %+v", allowed1)
	}
	if _, ok := allowed2["hook-probe-2"]; !ok {
		t.Fatalf("expected hook-probe-2 in second call, got %+v", allowed2)
	}
}

func setupProbeCacheBenchHub(b *testing.B, probeCount int) (*Hub, protocol.NodeItem) {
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

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:  "bench-node-0",
		Group: "prod",
		Tags:  []string{"edge", "hk", "tier1"},
	}, "127.0.0.1")
	if err != nil {
		b.Fatalf("EnrollNode: %v", err)
	}
	for i := 0; i < probeCount; i++ {
		group := "staging"
		if i%2 == 0 {
			group = "prod"
		}
		if err := cs.CreateProbe(protocol.ProbeTask{
			ID:          fmt.Sprintf("probe-%03d", i),
			Name:        fmt.Sprintf("Probe %d", i),
			Kind:        "icmp",
			Target:      "1.1.1.1",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{group}, Tags: []string{"edge"}},
			Enabled:     true,
		}); err != nil {
			b.Fatalf("CreateProbe(%d): %v", i, err)
		}
	}
	h.InvalidateNodesCache()
	// Warm node cache and probes cache.
	if _, ok := h.getNodeCached(node.ID); !ok {
		b.Fatalf("expected bench node in cache")
	}
	return h, node
}

func BenchmarkAllowedProbeTasksForNode(b *testing.B) {
	b.Run("WarmCache_200Probes", func(b *testing.B) {
		h, node := setupProbeCacheBenchHub(b, 200)
		// Warm allowed-probe cache.
		if allowed := h.allowedProbeTasksForNode(node); len(allowed) == 0 {
			b.Fatalf("expected non-empty allowed probes")
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			allowed := h.allowedProbeTasksForNode(node)
			if len(allowed) == 0 {
				b.Fatalf("unexpected empty allowed probes")
			}
		}
	})

	b.Run("Uncached_200Probes", func(b *testing.B) {
		h, node := setupProbeCacheBenchHub(b, 200)
		h.loadProbesFn = h.core.ListProbes
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			allowed := h.allowedProbeTasksForNode(node)
			if len(allowed) == 0 {
				b.Fatalf("unexpected empty allowed probes")
			}
		}
	})
}

func BenchmarkHandleTelemetryProbeFilter(b *testing.B) {
	now := time.Now().Unix()
	rep := protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 1,
		Live:          protocol.LiveSnapshot{TS: now, CPU: 25.0, NetTotalIn: 1000, NetTotalOut: 2000, Uptime: 3600},
		ProbeResults: []protocol.AgentProbeResult{
			{TaskID: "probe-000", TS: now, LatencyMs: 14.5},
		},
	}

	b.Run("WarmCache_200Probes", func(b *testing.B) {
		h, node := setupProbeCacheBenchHub(b, 200)
		h.HandleTelemetry(node.ID, rep)
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			h.HandleTelemetry(node.ID, rep)
		}
	})

	b.Run("Uncached_200Probes", func(b *testing.B) {
		h, node := setupProbeCacheBenchHub(b, 200)
		h.loadProbesFn = h.core.ListProbes
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			h.HandleTelemetry(node.ID, rep)
		}
	})
}

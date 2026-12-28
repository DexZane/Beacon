package hub

import (
	"fmt"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/ts"
)

func TestCrossNodeAgentResponseRoutingRejected(t *testing.T) {
	h, _, _ := newTestHub(t)

	const (
		ownerNode    = "node-owner"
		attackerNode = "node-attacker"
	)

	// 1. Diag result ownership enforcement (CWE-863)
	diagCh := make(chan protocol.AgentDiagResult, 1)
	h.mu.Lock()
	h.pendingDiag["diag-1"] = pendingDiagEntry{nodeID: ownerNode, ch: diagCh}
	h.mu.Unlock()

	// Attacker node tries to spoof diag.res for ownerNode's request.
	h.HandleDiagResult(attackerNode, protocol.AgentDiagResult{
		ID:     "diag-1",
		OK:     true,
		Output: "spoofed-diag",
	})
	select {
	case got := <-diagCh:
		t.Fatalf("expected attacker diag.res to be dropped, got %+v", got)
	default:
	}

	// Owner's legitimate diag.res must still be delivered.
	h.HandleDiagResult(ownerNode, protocol.AgentDiagResult{
		ID:     "diag-1",
		OK:     true,
		Output: "legitimate-diag",
	})
	select {
	case got := <-diagCh:
		if got.Output != "legitimate-diag" {
			t.Fatalf("expected legitimate-diag, got %q", got.Output)
		}
	default:
		t.Fatalf("expected owner diag.res to be delivered")
	}

	// 2. Ops result ownership enforcement (CWE-863)
	opsCh := make(chan protocol.AgentOpsResult, 1)
	h.mu.Lock()
	h.pendingOps["ops-1"] = pendingOpsEntry{nodeID: ownerNode, ch: opsCh}
	h.mu.Unlock()

	h.HandleOpsResult(attackerNode, protocol.AgentOpsResult{
		ID:     "ops-1",
		OK:     true,
		Output: "spoofed-ops",
	})
	select {
	case got := <-opsCh:
		t.Fatalf("expected attacker ops.res to be dropped, got %+v", got)
	default:
	}

	h.HandleOpsResult(ownerNode, protocol.AgentOpsResult{
		ID:     "ops-1",
		OK:     true,
		Output: "legitimate-ops",
	})
	select {
	case got := <-opsCh:
		if got.Output != "legitimate-ops" {
			t.Fatalf("expected legitimate-ops, got %q", got.Output)
		}
	default:
		t.Fatalf("expected owner ops.res to be delivered")
	}

	// 3. PTY session ownership enforcement (CWE-863)
	ptyCh := h.RegisterPTYSession(ownerNode, "pty-1")
	defer h.UnregisterPTYSession("pty-1")

	h.HandlePTYMessage(attackerNode, protocol.AgentPTYMessage{
		Type:      "pty.out",
		SessionID: "pty-1",
		Data:      "spoofed-output",
	})
	h.HandlePTYMessage(attackerNode, protocol.AgentPTYMessage{
		Type:      "pty.close",
		SessionID: "pty-1",
		Error:     "spoofed-close",
	})
	select {
	case got := <-ptyCh:
		t.Fatalf("expected attacker pty frames to be dropped, got %+v", got)
	default:
	}

	h.HandlePTYMessage(ownerNode, protocol.AgentPTYMessage{
		Type:      "pty.out",
		SessionID: "pty-1",
		Data:      "legitimate-output",
	})
	select {
	case got := <-ptyCh:
		if got.Type != "pty.out" || got.Data != "legitimate-output" {
			t.Fatalf("unexpected legitimate pty frame: %+v", got)
		}
	default:
		t.Fatalf("expected owner pty.out frame to be delivered")
	}
}

func TestHandleTelemetryProbeValidationAndBounds(t *testing.T) {
	h, cs, tsStore := newTestHub(t)

	n1, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:  "node-prod",
		Group: "prod",
		Tags:  []string{"edge"},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}

	// Create one matching enabled probe, one non-matching probe, and one disabled probe.
	probes := []protocol.ProbeTask{
		{
			ID:          "probe-valid",
			Name:        "Valid Probe",
			Kind:        "https",
			Target:      "https://example.com",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
			Enabled:     true,
		},
		{
			ID:          "probe-other-group",
			Name:        "Other Group Probe",
			Kind:        "icmp",
			Target:      "1.1.1.1",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{"staging"}},
			Enabled:     true,
		},
		{
			ID:          "probe-disabled",
			Name:        "Disabled Probe",
			Kind:        "icmp",
			Target:      "8.8.8.8",
			IntervalSec: 10,
			TimeoutMs:   2000,
			Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
			Enabled:     false,
		},
	}
	for _, p := range probes {
		if err := cs.CreateProbe(p); err != nil {
			t.Fatalf("CreateProbe(%s): %v", p.ID, err)
		}
	}
	h.InvalidateNodesCache()

	now := time.Now().Unix()
	certValid := 45
	certFake := 7

	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type: "telemetry.report",
		Live: protocol.LiveSnapshot{TS: now, CPU: 10},
		ProbeResults: []protocol.AgentProbeResult{
			// Valid probe & timestamp -> must be accepted
			{TaskID: "probe-valid", TS: now - 2, LatencyMs: 18.0, CertDaysLeft: &certValid},
			// Fake / unknown task ID -> must be rejected everywhere including certDays
			{TaskID: "probe-fake-id", TS: now, LatencyMs: 5.0, CertDaysLeft: &certFake},
			// Non-matching selector -> must be rejected
			{TaskID: "probe-other-group", TS: now, LatencyMs: 6.0, CertDaysLeft: &certFake},
			// Disabled probe -> must be rejected
			{TaskID: "probe-disabled", TS: now, LatencyMs: 7.0, CertDaysLeft: &certFake},
			// Valid task ID, far-future timestamp -> must be rejected
			{TaskID: "probe-valid", TS: now + probeMaxFutureSkewSec + 300, LatencyMs: 99.0, CertDaysLeft: &certFake},
			// Valid task ID, unreasonably old timestamp -> must be rejected
			{TaskID: "probe-valid", TS: now - probeMaxPastAgeSec - 300, LatencyMs: 88.0, CertDaysLeft: &certFake},
		},
	})

	// 1. Verify probeStatsWindow only recorded the single valid sample.
	byNode, byTask := h.probeStats.Snapshot(now)
	wantStat := ts.NodeProbeWindowStat{AvgLatencyMs: 18.0, LossPct: 0.0, SampleCount: 1}
	if byNode[n1.ID] != wantStat {
		t.Fatalf("unexpected byNode stat: got %+v, want %+v", byNode[n1.ID], wantStat)
	}
	if len(byTask) != 1 || byTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-valid"}] != wantStat {
		t.Fatalf("expected only probe-valid in byTask, got %+v", byTask)
	}

	// 2. Verify Hub.certDays only recorded probe-valid with certValid=45.
	certSnap := h.snapshotCertDays()
	if len(certSnap) != 1 || certSnap[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-valid"}] != certValid {
		t.Fatalf("expected only probe-valid=%d in certDays, got %+v", certValid, certSnap)
	}

	// 3. Verify ts.db only persisted the single valid sample.
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	rows, err := tsStore.QueryRecentProbePoints(now-probeMaxPastAgeSec-1000, now+probeMaxFutureSkewSec+1000)
	if err != nil {
		t.Fatalf("QueryRecentProbePoints: %v", err)
	}
	if len(rows) != 1 || rows[0].TaskID != "probe-valid" || rows[0].TS != now-2 {
		t.Fatalf("expected only 1 valid probe row in ts.db, got %+v", rows)
	}

	// 4. Verify per-telemetry ProbeResults cap (maxProbeResultsPerTelemetry).
	oversized := make([]protocol.AgentProbeResult, 0, maxProbeResultsPerTelemetry+50)
	for i := 0; i < maxProbeResultsPerTelemetry+50; i++ {
		// Put unknown tasks in the first maxProbeResultsPerTelemetry slots and a valid task after the cap.
		if i < maxProbeResultsPerTelemetry {
			oversized = append(oversized, protocol.AgentProbeResult{
				TaskID:    fmt.Sprintf("fake-%d", i),
				TS:        now,
				LatencyMs: 1.0,
			})
		} else {
			oversized = append(oversized, protocol.AgentProbeResult{
				TaskID:    "probe-valid",
				TS:        now - 1,
				LatencyMs: 50.0,
			})
		}
	}
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type:         "telemetry.report",
		Live:         protocol.LiveSnapshot{TS: now, CPU: 12},
		ProbeResults: oversized,
	})
	_, afterCapTask := h.probeStats.Snapshot(now)
	if afterCapTask[ts.NodeTaskKey{NodeID: n1.ID, TaskID: "probe-valid"}].SampleCount != 1 {
		t.Fatalf("expected ProbeResults beyond cap to be ignored, got %+v", afterCapTask)
	}
}

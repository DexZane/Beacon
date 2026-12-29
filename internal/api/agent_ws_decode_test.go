package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestPeekJSONLeadingType(t *testing.T) {
	tests := []struct {
		name     string
		raw      string
		wantType string
		wantOK   bool
	}{
		{
			name:     "telemetry_report",
			raw:      `{"type":"telemetry.report","synced_version":1,"live":{"cpu":12.5}}`,
			wantType: "telemetry.report",
			wantOK:   true,
		},
		{
			name:     "telemetry_backfill",
			raw:      `{"type":"telemetry.backfill","synced_version":2,"points":[]}`,
			wantType: protocol.CapabilityTelemetryBackfill,
			wantOK:   true,
		},
		{
			name:     "diag_res",
			raw:      `{"type":"diag.res","id":"d1","ok":true}`,
			wantType: "diag.res",
			wantOK:   true,
		},
		{
			name:     "ops_res",
			raw:      `{"type":"ops.res","id":"o1","ok":true}`,
			wantType: "ops.res",
			wantOK:   true,
		},
		{
			name:     "pty_out",
			raw:      `{"type":"pty.out","session_id":"s1","data":"hi"}`,
			wantType: "pty.out",
			wantOK:   true,
		},
		{
			name:     "pty_close",
			raw:      `{"type":"pty.close","session_id":"s1"}`,
			wantType: "pty.close",
			wantOK:   true,
		},
		{
			name:     "json_whitespace",
			raw:      " \t\r\n { \n \"type\" \t : \r\n \"diag.res\" , \"id\": \"1\" }",
			wantType: "diag.res",
			wantOK:   true,
		},
		{
			name:     "unknown_type",
			raw:      `{"type":"custom.unknown","foo":"bar"}`,
			wantType: "custom.unknown",
			wantOK:   true,
		},
		{
			name:   "reordered_keys_fallback",
			raw:    `{"synced_version":1,"type":"telemetry.report","live":{"cpu":1.0}}`,
			wantOK: false,
		},
		{
			name:   "uppercase_key_fallback",
			raw:    `{"Type":"telemetry.report","synced_version":1}`,
			wantOK: false,
		},
		{
			name:   "escaped_string_fallback",
			raw:    `{"type":"telemetry\u002ereport","synced_version":1}`,
			wantOK: false,
		},
		{
			name:   "non_string_value_fallback",
			raw:    `{"type":123}`,
			wantOK: false,
		},
		{
			name:   "empty_input",
			raw:    ``,
			wantOK: false,
		},
		{
			name:   "truncated_string",
			raw:    `{"type":"telemetry.report`,
			wantOK: false,
		},
		{
			name:   "control_char_in_string",
			raw:    "{\"type\":\"bad\ntype\"}",
			wantOK: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := peekJSONLeadingType([]byte(tc.raw))
			if ok != tc.wantOK {
				t.Fatalf("peekJSONLeadingType(%q) ok=%v, want %v (got=%q)", tc.raw, ok, tc.wantOK, string(got))
			}
			if ok && string(got) != tc.wantType {
				t.Fatalf("peekJSONLeadingType(%q) = %q, want %q", tc.raw, string(got), tc.wantType)
			}
		})
	}

	// Verify zero allocations on the fast path.
	sample := []byte(`{"type":"telemetry.report","synced_version":3,"live":{"cpu":42.5}}`)
	allocs := testing.AllocsPerRun(100, func() {
		got, ok := peekJSONLeadingType(sample)
		if !ok || string(got) != "telemetry.report" {
			t.Fatalf("unexpected peek result: ok=%v got=%q", ok, string(got))
		}
	})
	if allocs != 0 {
		t.Fatalf("expected 0 allocs/op for peekJSONLeadingType, got %v", allocs)
	}
}

func TestHandleAgentWSFrameDispatch(t *testing.T) {
	srv, _, cleanup := newTestControlPlane(t)
	defer cleanup()

	node, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:  "ws-decode-node",
		Group: "prod",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	now := time.Now().Unix()

	// 1. telemetry.report (standard leading "type")
	reportRaw, _ := json.Marshal(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 7,
		Live:          protocol.LiveSnapshot{TS: now, CPU: 41.5},
	})
	srv.handleAgentWSFrame(node.ID, reportRaw)
	snaps, err := srv.hub.SnapshotNodes(false, false, false)
	if err != nil || len(snaps) != 1 {
		t.Fatalf("SnapshotNodes: err=%v len=%d", err, len(snaps))
	}
	if snaps[0].SyncedVersion != 7 || snaps[0].Live.CPU != 41.5 {
		t.Fatalf("telemetry.report not applied: got synced=%d cpu=%v", snaps[0].SyncedVersion, snaps[0].Live.CPU)
	}

	// 2. telemetry.report with reordered keys (fallback path)
	reorderedRaw := []byte(fmt.Sprintf(`{"synced_version":8,"live":{"ts":%d,"cpu":52.0},"type":"telemetry.report"}`, now+1))
	srv.handleAgentWSFrame(node.ID, reorderedRaw)
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 8 || snaps[0].Live.CPU != 52.0 {
		t.Fatalf("reordered telemetry.report not applied: got synced=%d cpu=%v", snaps[0].SyncedVersion, snaps[0].Live.CPU)
	}

	// 3. telemetry.report with escaped "type" string (fallback path)
	escapedRaw := []byte(fmt.Sprintf(`{"type":"telemetry\u002ereport","synced_version":9,"live":{"ts":%d,"cpu":63.0}}`, now+2))
	srv.handleAgentWSFrame(node.ID, escapedRaw)
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 9 || snaps[0].Live.CPU != 63.0 {
		t.Fatalf("escaped telemetry.report not applied: got synced=%d cpu=%v", snaps[0].SyncedVersion, snaps[0].Live.CPU)
	}

	// 4. telemetry.report with case-insensitive "Type" key (fallback path)
	caseRaw := []byte(fmt.Sprintf(`{"Type":"telemetry.report","synced_version":10,"live":{"ts":%d,"cpu":74.0}}`, now+3))
	srv.handleAgentWSFrame(node.ID, caseRaw)
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 10 || snaps[0].Live.CPU != 74.0 {
		t.Fatalf("case-insensitive telemetry.report not applied: got synced=%d cpu=%v", snaps[0].SyncedVersion, snaps[0].Live.CPU)
	}

	// 5. telemetry.report with leading whitespace
	wsRaw := []byte(fmt.Sprintf(" \n\t { \"type\" : \"telemetry.report\", \"synced_version\": 11, \"live\": {\"ts\": %d, \"cpu\": 85.0} }", now+4))
	srv.handleAgentWSFrame(node.ID, wsRaw)
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 11 || snaps[0].Live.CPU != 85.0 {
		t.Fatalf("whitespace telemetry.report not applied: got synced=%d cpu=%v", snaps[0].SyncedVersion, snaps[0].Live.CPU)
	}

	// 6. Malformed JSON with valid leading "type" must NOT update state
	corruptRaw := []byte(`{"type":"telemetry.report","synced_version":99,"live":{"cpu":99.0`)
	srv.handleAgentWSFrame(node.ID, corruptRaw)
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 11 {
		t.Fatalf("corrupt frame should be ignored, got synced=%d", snaps[0].SyncedVersion)
	}

	// 7. Unknown type and completely invalid JSON must be silently ignored
	srv.handleAgentWSFrame(node.ID, []byte(`{"type":"unknown.event","synced_version":100}`))
	srv.handleAgentWSFrame(node.ID, []byte(`not-json-at-all`))
	snaps, _ = srv.hub.SnapshotNodes(false, false, false)
	if snaps[0].SyncedVersion != 11 {
		t.Fatalf("unknown/invalid frames should be ignored, got synced=%d", snaps[0].SyncedVersion)
	}

	// 8. telemetry.backfill (valid and over MaxTelemetryBackfillPoints)
	backfillRaw, _ := json.Marshal(protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 12,
		Points: []protocol.TelemetryBackfillPoint{
			{TS: now - 10, CPU: 25.0},
		},
	})
	srv.handleAgentWSFrame(node.ID, backfillRaw)
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("ts.Flush: %v", err)
	}
	metrics, err := srv.ts.QueryMetrics(node.ID, 0, 0, now-60, now+60, 1)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	foundBackfill := false
	for _, m := range metrics {
		if m.TS == now-10 && m.CPU == 25.0 {
			foundBackfill = true
			break
		}
	}
	if !foundBackfill {
		t.Fatalf("expected telemetry.backfill point to be persisted, got %+v", metrics)
	}

	oversizedPoints := make([]protocol.TelemetryBackfillPoint, protocol.MaxTelemetryBackfillPoints+1)
	for i := range oversizedPoints {
		oversizedPoints[i] = protocol.TelemetryBackfillPoint{
			TS: now - 30 - int64(i), CPU: 99.9,
		}
	}
	oversizedRaw, _ := json.Marshal(protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 13,
		Points:        oversizedPoints,
	})
	srv.handleAgentWSFrame(node.ID, oversizedRaw)
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("ts.Flush: %v", err)
	}
	metricsAfter, err := srv.ts.QueryMetrics(node.ID, 0, 0, now-500, now+60, 1)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	for _, m := range metricsAfter {
		if m.CPU == 99.9 {
			t.Fatalf("oversized telemetry.backfill beyond MaxTelemetryBackfillPoints should be rejected")
		}
	}

	// 9. diag.res, ops.res, pty.out, pty.close should decode cleanly without panicking
	otherFrames := []any{
		protocol.AgentDiagResult{Type: "diag.res", ID: "diag-1", Kind: "tcp", Target: "1.1.1.1:443", OK: true},
		protocol.AgentOpsResult{Type: "ops.res", ID: "ops-1", Action: "uptime", OK: true, Output: "up 10 days"},
		protocol.AgentPTYMessage{Type: "pty.out", SessionID: "sess-1", Data: "hello\r\n"},
		protocol.AgentPTYMessage{Type: "pty.close", SessionID: "sess-1"},
	}
	for _, frame := range otherFrames {
		raw, err := json.Marshal(frame)
		if err != nil {
			t.Fatalf("marshal frame: %v", err)
		}
		srv.handleAgentWSFrame(node.ID, raw)
	}
}

func decodeAgentFrameSinglePass(raw []byte) (string, error) {
	msgType, ok := peekJSONLeadingType(raw)
	if !ok {
		var env struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &env); err != nil {
			return "", err
		}
		msgType = []byte(env.Type)
	}
	switch string(msgType) {
	case "telemetry.report":
		var rep protocol.TelemetryReport
		return "telemetry.report", json.Unmarshal(raw, &rep)
	case protocol.CapabilityTelemetryBackfill:
		var batch protocol.TelemetryBackfill
		return protocol.CapabilityTelemetryBackfill, json.Unmarshal(raw, &batch)
	case "diag.res":
		var res protocol.AgentDiagResult
		return "diag.res", json.Unmarshal(raw, &res)
	case "ops.res":
		var res protocol.AgentOpsResult
		return "ops.res", json.Unmarshal(raw, &res)
	case "pty.out", "pty.close":
		var msg protocol.AgentPTYMessage
		return string(msgType), json.Unmarshal(raw, &msg)
	default:
		return "", nil
	}
}

func decodeAgentFrameDoublePass(raw []byte) (string, error) {
	var env struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return "", err
	}
	switch env.Type {
	case "telemetry.report":
		var rep protocol.TelemetryReport
		return env.Type, json.Unmarshal(raw, &rep)
	case protocol.CapabilityTelemetryBackfill:
		var batch protocol.TelemetryBackfill
		return env.Type, json.Unmarshal(raw, &batch)
	case "diag.res":
		var res protocol.AgentDiagResult
		return env.Type, json.Unmarshal(raw, &res)
	case "ops.res":
		var res protocol.AgentOpsResult
		return env.Type, json.Unmarshal(raw, &res)
	case "pty.out", "pty.close":
		var msg protocol.AgentPTYMessage
		return env.Type, json.Unmarshal(raw, &msg)
	default:
		return "", nil
	}
}

func BenchmarkAgentWSFrameDecode(b *testing.B) {
	now := time.Now().Unix()
	typicalReport, _ := json.Marshal(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 5,
		Live: protocol.LiveSnapshot{
			TS: now, CPU: 23.4, RAMUsed: 4 << 30, DiskUsed: 40 << 30,
			NetInBps: 120000, NetOutBps: 80000, NetTotalIn: 1 << 40, NetTotalOut: 2 << 40,
			Load1: 0.45, Uptime: 86400, TCPConns: 120, UDPConns: 15,
		},
	})

	heavyProbes := make([]protocol.AgentProbeResult, 32)
	for i := range heavyProbes {
		heavyProbes[i] = protocol.AgentProbeResult{
			TaskID:    fmt.Sprintf("probe-%02d", i),
			TS:        now,
			LatencyMs: 12.5 + float64(i),
		}
	}
	heavyReport, _ := json.Marshal(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 6,
		Live: protocol.LiveSnapshot{
			TS: now, CPU: 67.8, RAMUsed: 8 << 30, DiskUsed: 80 << 30,
			NetInBps: 500000, NetOutBps: 300000, NetTotalIn: 2 << 40, NetTotalOut: 3 << 40,
			Load1: 1.9, Uptime: 172800, TCPConns: 450, UDPConns: 42,
		},
		ProbeResults: heavyProbes,
	})

	backfillPoints := make([]protocol.TelemetryBackfillPoint, protocol.MaxTelemetryBackfillPoints)
	for i := range backfillPoints {
		backfillPoints[i] = protocol.TelemetryBackfillPoint{
			TS: now - int64(i*2), CPU: 20.0 + float64(i%10),
			RAMUsed: 4 << 30, DiskUsed: 40 << 30,
			NetInBps: 10000, NetOutBps: 20000,
		}
	}
	backfill256, _ := json.Marshal(protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 5,
		Points:        backfillPoints,
	})

	pty4KB, _ := json.Marshal(protocol.AgentPTYMessage{
		Type:      "pty.out",
		SessionID: "sess-bench-001",
		Data:      strings.Repeat("0123456789abcdef", 256),
	})

	cases := []struct {
		name string
		raw  []byte
	}{
		{"telemetry_report_typical", typicalReport},
		{"telemetry_report_heavy", heavyReport},
		{"telemetry_backfill_256", backfill256},
		{"pty_out_4kb", pty4KB},
	}

	for _, tc := range cases {
		b.Run(tc.name+"/single_pass", func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(tc.raw)))
			for i := 0; i < b.N; i++ {
				if _, err := decodeAgentFrameSinglePass(tc.raw); err != nil {
					b.Fatal(err)
				}
			}
		})
		b.Run(tc.name+"/double_pass", func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(tc.raw)))
			for i := 0; i < b.N; i++ {
				if _, err := decodeAgentFrameDoublePass(tc.raw); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

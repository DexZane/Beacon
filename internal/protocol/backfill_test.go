package protocol

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"
)

func sampleFullLiveSnapshot(i int) LiveSnapshot {
	ext := make(map[string]ExtMetric, 24)
	for j := 0; j < 24; j++ {
		ext[fmt.Sprintf("custom_metric_%02d", j)] = ExtMetric{
			Value: float64(i*10 + j),
			Unit:  "ms",
			Label: fmt.Sprintf("Custom Metric %02d", j),
			Group: "app",
		}
	}
	return LiveSnapshot{
		TS:          1766672400 + int64(i*2),
		CPU:         23.5 + float64(i%50)*0.1,
		RAMUsed:     4*1024*1024*1024 + int64(i*1024*1024),
		DiskUsed:    80*1024*1024*1024 + int64(i*4096),
		NetInBps:    1250000 + int64(i*100),
		NetOutBps:   980000 + int64(i*100),
		NetTotalIn:  100_000_000_000 + int64(i*2500000),
		NetTotalOut: 80_000_000_000 + int64(i*1960000),
		Load1:       1.42,
		Uptime:      864000 + int64(i*2),
		TCPConns:    10,
		UDPConns:    2,
		NetConns: &NetConnStat{
			TCPTotal:       240,
			TCPEstablished: 120 + i%10,
			TCPTimeWait:    60,
			TCPListen:      18,
			TCPCloseWait:   2,
			TCPSyn:         1,
			TCPOther:       39,
			TCPv4:          200,
			TCPv6:          40,
			UDPTotal:       30,
			UDPActive:      18 + i%5,
			UDPv4:          24,
			UDPv6:          6,
			ConntrackUsed:  4096,
			ConntrackMax:   65536,
		},
		NICs: []NICStat{
			{Name: "eth0", RxBps: 1250000, TxBps: 980000, TotalRx: 100_000_000_000, TotalTx: 80_000_000_000},
			{Name: "eth1", RxBps: 12000, TxBps: 8000, TotalRx: 500_000_000, TotalTx: 300_000_000},
		},
		Disks: []DiskStat{
			{Mount: "/", Device: "/dev/vda1", FS: "ext4", Total: 200_000_000_000, Used: 80_000_000_000, Pct: 40.0},
			{Mount: "/data", Device: "/dev/vdb1", FS: "xfs", Total: 500_000_000_000, Used: 120_000_000_000, Pct: 24.0},
		},
		GPUs: []GPUStat{
			{Index: 0, Name: "NVIDIA L4", UUID: "GPU-0000", TempC: 54.0, UtilPct: 35.0, MemUsedMB: 4096, MemTotalMB: 24576, PowerW: 45.2, PowerLimitW: 72.0},
		},
		Ext: ext,
	}
}

func TestBackfillPointAndWelcomeCapability(t *testing.T) {
	full := sampleFullLiveSnapshot(3)
	pt := full.BackfillPoint()

	if pt.TS != full.TS || pt.CPU != full.CPU || pt.RAMUsed != full.RAMUsed || pt.DiskUsed != full.DiskUsed ||
		pt.NetInBps != full.NetInBps || pt.NetOutBps != full.NetOutBps ||
		pt.NetTotalIn != full.NetTotalIn || pt.NetTotalOut != full.NetTotalOut ||
		pt.Load1 != full.Load1 || pt.Uptime != full.Uptime {
		t.Fatalf("scalar fields mismatch: got %+v", pt)
	}
	// When NetConns is present, BackfillPoint must copy TCPEstablished and UDPActive.
	if pt.TCPConns != full.NetConns.TCPEstablished || pt.UDPConns != full.NetConns.UDPActive {
		t.Fatalf("expected NetConns override (%d/%d), got (%d/%d)",
			full.NetConns.TCPEstablished, full.NetConns.UDPActive, pt.TCPConns, pt.UDPConns)
	}

	// When NetConns is nil, BackfillPoint preserves TCPConns/UDPConns.
	noNetConns := full
	noNetConns.NetConns = nil
	pt2 := noNetConns.BackfillPoint()
	if pt2.TCPConns != full.TCPConns || pt2.UDPConns != full.UDPConns {
		t.Fatalf("expected scalar conns (%d/%d), got (%d/%d)",
			full.TCPConns, full.UDPConns, pt2.TCPConns, pt2.UDPConns)
	}

	// ToLiveSnapshot produces a scalar-only LiveSnapshot with no nested fields.
	live := pt.ToLiveSnapshot()
	if live.NetConns != nil || len(live.NICs) != 0 || len(live.Disks) != 0 || len(live.GPUs) != 0 || len(live.Ext) != 0 {
		t.Fatalf("ToLiveSnapshot leaked nested fields: %+v", live)
	}
	if live.TCPConns != pt.TCPConns || live.UDPConns != pt.UDPConns || live.TS != pt.TS {
		t.Fatalf("ToLiveSnapshot scalar mismatch: %+v", live)
	}

	// AgentWelcome capability checks.
	oldWelcome := AgentWelcome{Type: "agent.welcome", NodeID: "n1"}
	if oldWelcome.HasCapability(CapabilityTelemetryBackfill) {
		t.Fatalf("older welcome should not report telemetry.backfill capability")
	}
	newWelcome := AgentWelcome{Type: "agent.welcome", NodeID: "n1", Capabilities: []string{CapabilityTelemetryBackfill}}
	if !newWelcome.HasCapability(CapabilityTelemetryBackfill) {
		t.Fatalf("updated welcome should report telemetry.backfill capability")
	}
}

func TestTelemetryBackfillWireBytesAndNoNestedLeak(t *testing.T) {
	const sampleCount = 150
	points := make([]TelemetryBackfillPoint, sampleCount)
	legacyBytes := 0
	for i := 0; i < sampleCount; i++ {
		full := sampleFullLiveSnapshot(i)
		rawLegacy, err := json.Marshal(TelemetryReport{
			Type:          "telemetry.report",
			SyncedVersion: 7,
			Live:          full,
		})
		if err != nil {
			t.Fatalf("marshal legacy report: %v", err)
		}
		legacyBytes += len(rawLegacy)
		points[i] = full.BackfillPoint()
	}

	batch := TelemetryBackfill{
		Type:          CapabilityTelemetryBackfill,
		SyncedVersion: 7,
		Points:        points,
	}
	rawBatch, err := json.Marshal(batch)
	if err != nil {
		t.Fatalf("marshal backfill batch: %v", err)
	}

	t.Logf("150-sample wire bytes: legacy=%d bytes (%.1f KiB) -> batched_scalar=%d bytes (%.1f KiB), reduction=%.2f%%",
		legacyBytes, float64(legacyBytes)/1024.0,
		len(rawBatch), float64(len(rawBatch))/1024.0,
		(1.0-float64(len(rawBatch))/float64(legacyBytes))*100.0)

	const maxWireBytes = 35 * 1024
	if len(rawBatch) > maxWireBytes {
		t.Fatalf("batched backfill frame is %d bytes (> %d bytes / 35 KiB budget)", len(rawBatch), maxWireBytes)
	}

	for _, forbidden := range []string{`"net_conns"`, `"nics"`, `"disks"`, `"gpus"`, `"ext"`} {
		if bytes.Contains(rawBatch, []byte(forbidden)) {
			t.Fatalf("nested field %s leaked into telemetry.backfill wire payload", forbidden)
		}
	}

	var decoded TelemetryBackfill
	if err := json.Unmarshal(rawBatch, &decoded); err != nil {
		t.Fatalf("unmarshal backfill batch: %v", err)
	}
	if decoded.Type != CapabilityTelemetryBackfill || decoded.SyncedVersion != 7 || len(decoded.Points) != sampleCount {
		t.Fatalf("decoded batch header mismatch: type=%q ver=%d len=%d", decoded.Type, decoded.SyncedVersion, len(decoded.Points))
	}
	if decoded.Points[0] != points[0] || decoded.Points[sampleCount-1] != points[sampleCount-1] {
		t.Fatalf("decoded points mismatch at boundaries")
	}
}

func BenchmarkTelemetryBackfill150Samples(b *testing.B) {
	const sampleCount = 150
	fullReports := make([]TelemetryReport, sampleCount)
	scalarPoints := make([]TelemetryBackfillPoint, sampleCount)
	for i := 0; i < sampleCount; i++ {
		snap := sampleFullLiveSnapshot(i)
		fullReports[i] = TelemetryReport{
			Type:          "telemetry.report",
			SyncedVersion: 7,
			Live:          snap,
		}
		scalarPoints[i] = snap.BackfillPoint()
	}
	batch := TelemetryBackfill{
		Type:          CapabilityTelemetryBackfill,
		SyncedVersion: 7,
		Points:        scalarPoints,
	}

	type envelope struct {
		Type string `json:"type"`
	}

	b.Run("Legacy150FullTelemetryReports", func(b *testing.B) {
		var wireBytes int64
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			var total int64
			for j := range fullReports {
				raw, err := json.Marshal(fullReports[j])
				if err != nil {
					b.Fatal(err)
				}
				total += int64(len(raw))
				var env envelope
				if err := json.Unmarshal(raw, &env); err != nil {
					b.Fatal(err)
				}
				var rep TelemetryReport
				if err := json.Unmarshal(raw, &rep); err != nil {
					b.Fatal(err)
				}
			}
			wireBytes = total
		}
		b.ReportMetric(float64(wireBytes), "wire_bytes/op")
	})

	b.Run("Batched1ScalarTelemetryBackfill", func(b *testing.B) {
		var wireBytes int64
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			raw, err := json.Marshal(batch)
			if err != nil {
				b.Fatal(err)
			}
			wireBytes = int64(len(raw))
			var env envelope
			if err := json.Unmarshal(raw, &env); err != nil {
				b.Fatal(err)
			}
			var decoded TelemetryBackfill
			if err := json.Unmarshal(raw, &decoded); err != nil {
				b.Fatal(err)
			}
		}
		b.ReportMetric(float64(wireBytes), "wire_bytes/op")
	})
}

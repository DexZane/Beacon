package ts

import (
	"path/filepath"
	"testing"
)

func TestStoreMetricsDownsampleAndProbeWindow(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_000_000)
	st.EnqueueMetric(MetricRow{
		NodeID: "n1", TS: baseTS + 1, CPU: 20, RAMUsed: 500, DiskUsed: 1000, NetInBps: 100, NetOutBps: 200, Load1: 0.4,
	})
	st.EnqueueMetric(MetricRow{
		NodeID: "n1", TS: baseTS + 5, CPU: 40, RAMUsed: 500, DiskUsed: 1000, NetInBps: 300, NetOutBps: 400, Load1: 0.8,
	})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "p1", TS: baseTS + 1, LatencyMs: 12.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "p1", TS: baseTS + 2, LatencyMs: -1})

	// 尚未 Flush 前，QueryRecentNodeProbeStats 也应能合并内存缓冲点实时返回
	winBefore, err := st.QueryRecentNodeProbeStats(baseTS)
	if err != nil {
		t.Fatalf("QueryRecentNodeProbeStats before flush: %v", err)
	}
	if winBefore["n1"].SampleCount != 2 || winBefore["n1"].LossPct != 50.0 || winBefore["n1"].AvgLatencyMs != 12.0 {
		t.Fatalf("unexpected buffered window stats: %+v", winBefore["n1"])
	}

	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	pts, err := st.QueryMetrics("n1", 1000, 2000, baseTS, baseTS+60, 60)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	if len(pts) != 1 || pts[0].CPU != 30.0 || pts[0].RAMPct != 50.0 || pts[0].DiskPct != 50.0 {
		t.Fatalf("unexpected downsampled metrics: %+v", pts)
	}

	pPts, avgMs, lossPct, err := st.QueryProbes("n1", "p1", baseTS, baseTS+60)
	if err != nil {
		t.Fatalf("QueryProbes: %v", err)
	}
	if len(pPts) != 2 || avgMs != 12.0 || lossPct != 50.0 {
		t.Fatalf("unexpected probe series: len=%d avg=%.1f loss=%.1f", len(pPts), avgMs, lossPct)
	}
}

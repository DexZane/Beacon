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

func TestQueryRecentProbeStatsAndTaskMatrix(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_000_000)
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 1, LatencyMs: 10})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t2", TS: baseTS + 2, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t1", TS: baseTS + 3, LatencyMs: 30})
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	// Add an unflushed buffered point
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t1", TS: baseTS + 4, LatencyMs: 50})

	byNode, byTask, err := st.QueryRecentProbeStats(baseTS)
	if err != nil {
		t.Fatalf("QueryRecentProbeStats: %v", err)
	}
	if byNode["n1"].LossPct != 50.0 || byTask[NodeTaskKey{NodeID: "n1", TaskID: "t1"}].LossPct != 0.0 || byTask[NodeTaskKey{NodeID: "n1", TaskID: "t2"}].LossPct != 100.0 {
		t.Fatalf("unexpected per-task stats: byNode=%+v byTask=%+v", byNode, byTask)
	}

	matrix, err := st.QueryProbeTaskStats("t1", baseTS, baseTS+10)
	if err != nil {
		t.Fatalf("QueryProbeTaskStats: %v", err)
	}
	if len(matrix) != 2 || matrix["n1"].AvgMs != 10.0 || matrix["n2"].AvgMs != 40.0 || matrix["n2"].SampleCount != 2 {
		t.Fatalf("unexpected task matrix: %+v", matrix)
	}
}

func TestRollupMetrics5mAndQueryUnion(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	oldBucket := int64(1_700_000_100) // aligned bucket 1_700_000_100 / 300 * 300 = 1_700_000_100
	recentTS := oldBucket + 10*86400
	cutoff := oldBucket + 3*86400

	st.EnqueueMetric(MetricRow{NodeID: "n1", TS: oldBucket + 10, CPU: 20, RAMUsed: 200, DiskUsed: 400, NetInBps: 100, NetOutBps: 200, Load1: 0.2})
	st.EnqueueMetric(MetricRow{NodeID: "n1", TS: oldBucket + 20, CPU: 40, RAMUsed: 400, DiskUsed: 600, NetInBps: 300, NetOutBps: 400, Load1: 0.6})
	st.EnqueueMetric(MetricRow{NodeID: "n1", TS: recentTS, CPU: 80, RAMUsed: 800, DiskUsed: 800, NetInBps: 500, NetOutBps: 600, Load1: 1.0})
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	if err := st.RollupMetricsBefore(cutoff); err != nil {
		t.Fatalf("RollupMetricsBefore: %v", err)
	}

	var rawCnt, rollupCnt int
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM metric_points`).Scan(&rawCnt)
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM metric_points_5m`).Scan(&rollupCnt)
	if rawCnt != 1 || rollupCnt != 1 {
		t.Fatalf("expected 1 raw row + 1 rolled-up 5m row, got raw=%d rollup=%d", rawCnt, rollupCnt)
	}

	pts, err := st.QueryMetrics("n1", 1000, 1000, oldBucket, recentTS+300, 300)
	if err != nil {
		t.Fatalf("QueryMetrics across rollup+raw: %v", err)
	}
	if len(pts) != 2 || pts[0].CPU != 30.0 || pts[1].CPU != 80.0 {
		t.Fatalf("unexpected union query metrics: %+v", pts)
	}

	// Roll up 5m -> 1h
	cutoff1h := oldBucket + 5*86400
	if err := st.RollupMetrics1hBefore(cutoff1h); err != nil {
		t.Fatalf("RollupMetrics1hBefore: %v", err)
	}
	var rollup5mCnt, rollup1hCnt int
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM metric_points_5m`).Scan(&rollup5mCnt)
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM metric_points_1h`).Scan(&rollup1hCnt)
	if rollup5mCnt != 0 || rollup1hCnt != 1 {
		t.Fatalf("expected 0 5m rows + 1 1h row, got 5m=%d 1h=%d", rollup5mCnt, rollup1hCnt)
	}

	pts2, err := st.QueryMetrics("n1", 1000, 1000, oldBucket-3600, recentTS+300, 3600)
	if err != nil {
		t.Fatalf("QueryMetrics across 1h+raw: %v", err)
	}
	if len(pts2) != 2 || pts2[0].CPU != 30.0 || pts2[1].CPU != 80.0 {
		t.Fatalf("unexpected 1h union query metrics: %+v", pts2)
	}
}

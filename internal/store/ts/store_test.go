package ts

import (
	"path/filepath"
	"strings"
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

func TestQueryRecentProbeStatsSQLBufferParityAndEmptyTask(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	sinceTS := int64(1_700_000_100)

	// Flushed rows: out-of-window, normal, failed, all-failed, empty task_id
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS - 1, LatencyMs: 999}) // excluded
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS, LatencyMs: 10.2})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS + 1, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "", TS: sinceTS + 2, LatencyMs: 20.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t2", TS: sinceTS + 3, LatencyMs: -1})
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// Unflushed buffered rows: out-of-window, matching flushed task, empty task_id, and new node
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS - 5, LatencyMs: 500}) // excluded
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS + 10, LatencyMs: 15.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "", TS: sinceTS + 11, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n3", TaskID: "t3", TS: sinceTS + 12, LatencyMs: 33.34})

	byNode, byTask, err := st.QueryRecentProbeStats(sinceTS)
	if err != nil {
		t.Fatalf("QueryRecentProbeStats: %v", err)
	}

	// n1 total=5 (t1: 10.2, -1, 15.0; empty task: 20.0, -1) => ok=3, sum=45.2, avg=15.1, loss=40.0
	wantN1 := NodeProbeWindowStat{AvgLatencyMs: 15.1, LossPct: 40.0, SampleCount: 5}
	if byNode["n1"] != wantN1 {
		t.Fatalf("n1 stat mismatch: got %+v want %+v", byNode["n1"], wantN1)
	}
	// n1/t1 total=3 (10.2, -1, 15.0) => ok=2, sum=25.2, avg=12.6, loss=33.3
	wantN1T1 := NodeProbeWindowStat{AvgLatencyMs: 12.6, LossPct: 33.3, SampleCount: 3}
	if byTask[NodeTaskKey{NodeID: "n1", TaskID: "t1"}] != wantN1T1 {
		t.Fatalf("n1/t1 stat mismatch: got %+v want %+v", byTask[NodeTaskKey{NodeID: "n1", TaskID: "t1"}], wantN1T1)
	}
	// Empty task_id must not appear in byTask
	if _, exists := byTask[NodeTaskKey{NodeID: "n1", TaskID: ""}]; exists {
		t.Fatalf("expected empty task_id to be skipped in byTask")
	}
	// n2 total=1 (-1) => ok=0, avg=0, loss=100.0
	wantN2 := NodeProbeWindowStat{AvgLatencyMs: 0, LossPct: 100.0, SampleCount: 1}
	if byNode["n2"] != wantN2 || byTask[NodeTaskKey{NodeID: "n2", TaskID: "t2"}] != wantN2 {
		t.Fatalf("n2 stat mismatch: node=%+v task=%+v", byNode["n2"], byTask[NodeTaskKey{NodeID: "n2", TaskID: "t2"}])
	}
	// n3 buffer-only
	wantN3 := NodeProbeWindowStat{AvgLatencyMs: 33.3, LossPct: 0.0, SampleCount: 1}
	if byNode["n3"] != wantN3 || byTask[NodeTaskKey{NodeID: "n3", TaskID: "t3"}] != wantN3 {
		t.Fatalf("n3 stat mismatch: node=%+v task=%+v", byNode["n3"], byTask[NodeTaskKey{NodeID: "n3", TaskID: "t3"}])
	}

	// QueryRecentNodeProbeStats should return identical node map
	nodeOnly, err := st.QueryRecentNodeProbeStats(sinceTS)
	if err != nil {
		t.Fatalf("QueryRecentNodeProbeStats: %v", err)
	}
	if len(nodeOnly) != len(byNode) || nodeOnly["n1"] != wantN1 || nodeOnly["n2"] != wantN2 || nodeOnly["n3"] != wantN3 {
		t.Fatalf("QueryRecentNodeProbeStats mismatch: got %+v", nodeOnly)
	}
}

func TestQueryRecentProbeStatsCoveringIndexAndMigration(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}

	// Verify EXPLAIN QUERY PLAN uses covering index idx_probe_points_ts_latency
	rows, err := st.db.Query(`
		EXPLAIN QUERY PLAN
		SELECT
			node_id,
			task_id,
			COUNT(*),
			SUM(CASE WHEN latency_ms >= 0 THEN 1 ELSE 0 END),
			COALESCE(SUM(CASE WHEN latency_ms >= 0 THEN latency_ms ELSE 0.0 END), 0.0)
		FROM probe_points
		WHERE ts >= ?
		GROUP BY +node_id, +task_id
	`, int64(1_700_000_000))
	if err != nil {
		st.Close()
		t.Fatalf("EXPLAIN QUERY PLAN: %v", err)
	}
	var plans []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			rows.Close()
			st.Close()
			t.Fatalf("scan plan: %v", err)
		}
		plans = append(plans, detail)
	}
	rows.Close()

	joined := strings.Join(plans, " | ")
	if !strings.Contains(joined, "COVERING INDEX idx_probe_points_ts_latency") {
		st.Close()
		t.Fatalf("expected covering index idx_probe_points_ts_latency in query plan, got: %s", joined)
	}

	// Simulate legacy DB with idx_probe_points_ts and without idx_probe_points_ts_latency
	if _, err := st.db.Exec(`DROP INDEX idx_probe_points_ts_latency; CREATE INDEX idx_probe_points_ts ON probe_points(ts);`); err != nil {
		st.Close()
		t.Fatalf("setup legacy index: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close ts.db: %v", err)
	}

	// Reopen should idempotently create idx_probe_points_ts_latency and drop idx_probe_points_ts
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("reopen ts.db: %v", err)
	}
	defer st2.Close()

	var oldCnt, newCnt int
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_probe_points_ts'`).Scan(&oldCnt); err != nil {
		t.Fatalf("check old index: %v", err)
	}
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_probe_points_ts_latency'`).Scan(&newCnt); err != nil {
		t.Fatalf("check new index: %v", err)
	}
	if oldCnt != 0 || newCnt != 1 {
		t.Fatalf("expected old index dropped (0) and new index created (1), got old=%d new=%d", oldCnt, newCnt)
	}
}

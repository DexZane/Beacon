package ts

import (
	"fmt"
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

func TestQueryNodeProbesBatchingAndDownsampling(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_000_100) // divisible by 100, and aligned to 60s at 1_700_000_100 -> 1_700_000_040? Let's align to 60:
	baseTS = (baseTS / 60) * 60

	// Task t1 on n1:
	// Bucket 0 [baseTS, baseTS+59]: 10.0, 20.0, -1 -> bucket avg = 15.0 (2 ok, 1 loss)
	// Bucket 1 [baseTS+60, baseTS+119]: -1, -1 -> all-timeout bucket -> latency_ms = -1
	// Bucket 2 [baseTS+120, baseTS+179]: 0.0 -> valid 0ms latency -> latency_ms = 0.0
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 5, LatencyMs: 10.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 15, LatencyMs: 20.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 25, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 65, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 75, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 125, LatencyMs: 0.0})

	// Task t2 on n1: 30.0 flushed
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t2", TS: baseTS + 10, LatencyMs: 30.0})
	// Distractor node n2
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t1", TS: baseTS + 10, LatencyMs: 999.0})
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// Unflushed buffered samples:
	// - t2 same bucket (baseTS+20, 50.0) -> bucket avg (30+50)/2 = 40.0
	// - t2 new bucket (baseTS+65, -1) -> all-timeout bucket = -1
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t2", TS: baseTS + 20, LatencyMs: 50.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t2", TS: baseTS + 65, LatencyMs: -1})

	// Empty taskIDs should issue 0 queries
	beforeEmpty := st.ProbeQueryCount()
	emptyRes, err := st.QueryNodeProbes("n1", nil, baseTS, baseTS+180, 60)
	if err != nil {
		t.Fatalf("QueryNodeProbes empty: %v", err)
	}
	if len(emptyRes) != 0 || st.ProbeQueryCount() != beforeEmpty {
		t.Fatalf("expected 0 results and 0 queries for empty taskIDs, got len=%d delta=%d", len(emptyRes), st.ProbeQueryCount()-beforeEmpty)
	}

	before := st.ProbeQueryCount()
	res, err := st.QueryNodeProbes("n1", []string{"t1", "t2", "t3", "t1"}, baseTS, baseTS+180, 60)
	if err != nil {
		t.Fatalf("QueryNodeProbes: %v", err)
	}
	if got := st.ProbeQueryCount() - before; got != 1 {
		t.Fatalf("expected exactly 1 SQLite query for batched tasks, got %d", got)
	}

	// Verify t1: ok samples = [10, 20, 0] -> avg = 10.0; total = 6, lost = 3 -> loss = 50.0
	t1 := res["t1"]
	if t1.AvgMs != 10.0 || t1.LossPct != 50.0 || t1.SampleCount != 6 {
		t.Fatalf("unexpected t1 summary: %+v", t1)
	}
	if len(t1.Points) != 3 {
		t.Fatalf("expected 3 buckets for t1, got %d: %+v", len(t1.Points), t1.Points)
	}
	if t1.Points[0].TS != baseTS || t1.Points[0].LatencyMs != 15.0 {
		t.Fatalf("unexpected t1 bucket 0: %+v", t1.Points[0])
	}
	if t1.Points[1].TS != baseTS+60 || t1.Points[1].LatencyMs != -1 {
		t.Fatalf("expected all-timeout bucket -1 at bucket 1, got %+v", t1.Points[1])
	}
	if t1.Points[2].TS != baseTS+120 || t1.Points[2].LatencyMs != 0.0 {
		t.Fatalf("expected 0.0ms bucket at bucket 2, got %+v", t1.Points[2])
	}

	// Verify t2: ok samples = [30, 50] -> avg = 40.0; total = 3, lost = 1 -> loss = 33.3
	t2 := res["t2"]
	if t2.AvgMs != 40.0 || t2.LossPct != 33.3 || t2.SampleCount != 3 {
		t.Fatalf("unexpected t2 summary: %+v", t2)
	}
	if len(t2.Points) != 2 || t2.Points[0].LatencyMs != 40.0 || t2.Points[1].LatencyMs != -1 {
		t.Fatalf("unexpected t2 points: %+v", t2.Points)
	}

	// t3 had no samples
	if _, exists := res["t3"]; exists {
		t.Fatalf("expected t3 with no samples not to appear in map, got %+v", res["t3"])
	}
}

func TestQueryNodeProbesAdaptiveStepAndDefensiveCap(t *testing.T) {
	// Verify resolveProbeStep across standard windows
	base := int64(1_700_000_000)
	if got := resolveProbeStep(base, base+3600, 0); got != 15 {
		t.Fatalf("1h auto step = %d, want 15", got)
	}
	if got := resolveProbeStep(base, base+4*3600, 0); got != 60 {
		t.Fatalf("4h auto step = %d, want 60", got)
	}
	if got := resolveProbeStep(base, base+24*3600, 0); got != 300 {
		t.Fatalf("24h auto step = %d, want 300", got)
	}
	step7d := resolveProbeStep(base, base+7*86400, 0)
	if buckets := (7*86400)/step7d + 1; buckets < 200 || buckets > 300 {
		t.Fatalf("7d auto step %d yields %d buckets, want 200..300", step7d, buckets)
	}
	step14d := resolveProbeStep(base, base+14*86400, 0)
	if buckets := (14*86400)/step14d + 1; buckets < 200 || buckets > 300 {
		t.Fatalf("14d auto step %d yields %d buckets, want 200..300", step14d, buckets)
	}

	// Verify defensive cap when caller passes step=1 over 7d and 14d
	cap7d := resolveProbeStep(base, base+7*86400, 1)
	if buckets := (7*86400)/cap7d + 2; buckets > maxProbeSeriesPoints {
		t.Fatalf("7d step=1 cap %d yields %d buckets > %d", cap7d, buckets, maxProbeSeriesPoints)
	}
	cap14d := resolveProbeStep(base, base+14*86400, 1)
	if buckets := (14*86400)/cap14d + 2; buckets > maxProbeSeriesPoints {
		t.Fatalf("14d step=1 cap %d yields %d buckets > %d", cap14d, buckets, maxProbeSeriesPoints)
	}

	// Seed dense samples over 14 days (every 5 minutes = 4,032 points) and verify actual returned point counts
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	const span14d = 14 * 86400
	for off := int64(0); off <= span14d; off += 300 {
		lat := 20.0 + float64(off%10)
		if off%3600 == 0 {
			lat = -1
		}
		if _, err := stmt.Exec("n1", "t1", base+off, lat); err != nil {
			t.Fatalf("exec: %v", err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	// 7d default auto step
	res7d, err := st.QueryNodeProbes("n1", []string{"t1"}, base+7*86400, base+span14d, 0)
	if err != nil {
		t.Fatalf("QueryNodeProbes 7d: %v", err)
	}
	if n := len(res7d["t1"].Points); n == 0 || n > 300 {
		t.Fatalf("expected 1..300 auto-downsampled points for 7d, got %d", n)
	}

	// 14d with aggressive step=1 must be capped at <= maxProbeSeriesPoints
	res14dCap, err := st.QueryNodeProbes("n1", []string{"t1"}, base, base+span14d, 1)
	if err != nil {
		t.Fatalf("QueryNodeProbes 14d step=1: %v", err)
	}
	if n := len(res14dCap["t1"].Points); n == 0 || n > maxProbeSeriesPoints {
		t.Fatalf("expected 1..%d capped points for 14d step=1, got %d", maxProbeSeriesPoints, n)
	}

	// Matrix with aggressive step=1 over 14d must also be capped
	mat14dCap, err := st.QueryProbeTaskStatsWithOptions("t1", base, base+span14d, ProbeTaskStatsOptions{
		StepSec:       1,
		IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions 14d step=1: %v", err)
	}
	if n := len(mat14dCap["n1"].Points); n == 0 || n > maxProbeSeriesPoints {
		t.Fatalf("expected 1..%d capped matrix points for 14d step=1, got %d", maxProbeSeriesPoints, n)
	}
}

func TestQueryProbeTaskStatsWithOptionsParityAndCSVNoPoints(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := (int64(1_700_000_000) / 60) * 60
	// n1: bucket 0 [10, 20, -1], bucket 1 [-1, -1], bucket 2 [30, 50] (+ unflushed 40 in bucket 2)
	samples := []ProbeRow{
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 1, LatencyMs: 10},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 10, LatencyMs: 20},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 20, LatencyMs: -1},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 61, LatencyMs: -1},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 70, LatencyMs: -1},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 121, LatencyMs: 30},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 130, LatencyMs: 50},
		{NodeID: "n2", TaskID: "t1", TS: baseTS + 5, LatencyMs: 15},
		{NodeID: "n2", TaskID: "t1", TS: baseTS + 15, LatencyMs: 25},
	}
	for _, s := range samples {
		st.EnqueueProbe(s)
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	// Unflushed buffered point for n1
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 140, LatencyMs: 40})

	raw, err := st.QueryProbeTaskStats("t1", baseTS, baseTS+180)
	if err != nil {
		t.Fatalf("QueryProbeTaskStats: %v", err)
	}
	down, err := st.QueryProbeTaskStatsWithOptions("t1", baseTS, baseTS+180, ProbeTaskStatsOptions{
		StepSec:       60,
		IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions JSON: %v", err)
	}
	noPts, err := st.QueryProbeTaskStatsWithOptions("t1", baseTS, baseTS+180, ProbeTaskStatsOptions{
		StepSec:       60,
		IncludePoints: false,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions CSV: %v", err)
	}

	for _, nid := range []string{"n1", "n2"} {
		r, d, c := raw[nid], down[nid], noPts[nid]
		if d.AvgMs != r.AvgMs || d.P95Ms != r.P95Ms || d.P99Ms != r.P99Ms || d.JitterMs != r.JitterMs || d.LossPct != r.LossPct || d.SampleCount != r.SampleCount {
			t.Fatalf("node %s downsampled stats mismatch: got %+v want %+v", nid, d, r)
		}
		if c.AvgMs != r.AvgMs || c.P95Ms != r.P95Ms || c.P99Ms != r.P99Ms || c.JitterMs != r.JitterMs || c.LossPct != r.LossPct || c.SampleCount != r.SampleCount {
			t.Fatalf("node %s CSV stats mismatch: got %+v want %+v", nid, c, r)
		}
		if c.Points != nil {
			t.Fatalf("node %s CSV mode expected nil Points slice, got len=%d", nid, len(c.Points))
		}
	}

	// Verify n1 downsampled buckets: [15.0, -1, 40.0]
	n1Pts := down["n1"].Points
	if len(n1Pts) != 3 || n1Pts[0].LatencyMs != 15.0 || n1Pts[1].LatencyMs != -1 || n1Pts[2].LatencyMs != 40.0 {
		t.Fatalf("unexpected n1 downsampled points: %+v", n1Pts)
	}

	// Add a buffer-only node n3 and test the NodeIDs PRIMARY KEY fast path (JSON + CSV)
	st.EnqueueProbe(ProbeRow{NodeID: "n3", TaskID: "t1", TS: baseTS + 30, LatencyMs: 12.5})
	byNodesJSON, err := st.QueryProbeTaskStatsWithOptions("t1", baseTS, baseTS+180, ProbeTaskStatsOptions{
		NodeIDs:       []string{"n1", "n2", "n3", "n1"},
		StepSec:       60,
		IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions NodeIDs JSON: %v", err)
	}
	byNodesCSV, err := st.QueryProbeTaskStatsWithOptions("t1", baseTS, baseTS+180, ProbeTaskStatsOptions{
		NodeIDs:       []string{"n1", "n2", "n3"},
		StepSec:       60,
		IncludePoints: false,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions NodeIDs CSV: %v", err)
	}
	for _, nid := range []string{"n1", "n2"} {
		r, j, c := raw[nid], byNodesJSON[nid], byNodesCSV[nid]
		if j.AvgMs != r.AvgMs || j.P95Ms != r.P95Ms || j.P99Ms != r.P99Ms || j.JitterMs != r.JitterMs || j.LossPct != r.LossPct || j.SampleCount != r.SampleCount {
			t.Fatalf("node %s NodeIDs JSON stats mismatch: got %+v want %+v", nid, j, r)
		}
		if c.AvgMs != r.AvgMs || c.P95Ms != r.P95Ms || c.P99Ms != r.P99Ms || c.JitterMs != r.JitterMs || c.LossPct != r.LossPct || c.SampleCount != r.SampleCount {
			t.Fatalf("node %s NodeIDs CSV stats mismatch: got %+v want %+v", nid, c, r)
		}
		if c.Points != nil {
			t.Fatalf("node %s NodeIDs CSV expected nil Points, got len=%d", nid, len(c.Points))
		}
	}
	if byNodesJSON["n3"].AvgMs != 12.5 || byNodesJSON["n3"].SampleCount != 1 || len(byNodesJSON["n3"].Points) != 1 {
		t.Fatalf("unexpected buffer-only n3 JSON result: %+v", byNodesJSON["n3"])
	}
	if byNodesCSV["n3"].AvgMs != 12.5 || byNodesCSV["n3"].SampleCount != 1 || byNodesCSV["n3"].Points != nil {
		t.Fatalf("unexpected buffer-only n3 CSV result: %+v", byNodesCSV["n3"])
	}
}

func TestProbeBatchAndMatrixQueryPlans(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	explain := func(q string, args ...any) string {
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+q, args...)
		if err != nil {
			t.Fatalf("EXPLAIN QUERY PLAN: %v", err)
		}
		defer rows.Close()
		var plans []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				t.Fatalf("scan plan: %v", err)
			}
			plans = append(plans, detail)
		}
		return strings.Join(plans, " | ")
	}

	batchPlan := explain(`
		SELECT
			task_id,
			CAST(ts / ? AS INTEGER) * ? AS bucket_ts,
			COUNT(*),
			SUM(CASE WHEN latency_ms >= 0 THEN 1 ELSE 0 END),
			COALESCE(SUM(CASE WHEN latency_ms >= 0 THEN latency_ms ELSE 0.0 END), 0.0)
		FROM probe_points
		WHERE node_id = ? AND task_id IN (?, ?, ?) AND ts >= ? AND ts <= ?
		GROUP BY task_id, bucket_ts
		ORDER BY task_id ASC, bucket_ts ASC
	`, int64(300), int64(300), "n1", "t1", "t2", "t3", int64(1000), int64(2000))
	if !strings.Contains(batchPlan, "PRIMARY KEY") {
		t.Fatalf("expected QueryNodeProbes plan to use PRIMARY KEY, got: %s", batchPlan)
	}

	matrixPlan := explain(`
		SELECT node_id, ts, latency_ms FROM probe_points
		WHERE task_id = ? AND ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`, "t1", int64(1000), int64(2000))
	if !strings.Contains(matrixPlan, "idx_probe_points_task_ts") {
		t.Fatalf("expected QueryProbeTaskStats plan to use idx_probe_points_task_ts, got: %s", matrixPlan)
	}
	if strings.Contains(matrixPlan, "USE TEMP B-TREE FOR ORDER BY") {
		t.Fatalf("expected QueryProbeTaskStats plan to avoid temp B-tree sort, got: %s", matrixPlan)
	}
	matrixPKPlan := explain(`
		SELECT node_id, ts, latency_ms FROM probe_points
		WHERE node_id IN (?, ?, ?) AND task_id = ? AND ts >= ? AND ts <= ?
	`, "n1", "n2", "n3", "t1", int64(1000), int64(2000))
	if !strings.Contains(matrixPKPlan, "PRIMARY KEY") || strings.Contains(matrixPKPlan, "USE TEMP B-TREE") {
		t.Fatalf("expected NodeIDs matrix plan to use PRIMARY KEY without temp B-tree, got: %s", matrixPKPlan)
	}
	_ = fmt.Sprintf("verified plans: batch=%q matrix=%q matrixPK=%q", batchPlan, matrixPlan, matrixPKPlan)
}


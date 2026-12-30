package ts

import (
	"fmt"
	"math"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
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

func dumpMetricTable(t *testing.T, st *Store, table string) []MetricRow {
	t.Helper()
	rows, err := st.db.Query(fmt.Sprintf(`
		SELECT node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
		       net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		FROM %s
		ORDER BY node_id ASC, ts ASC
	`, table))
	if err != nil {
		t.Fatalf("dump %s: %v", table, err)
	}
	defer rows.Close()
	var out []MetricRow
	for rows.Next() {
		var r MetricRow
		if err := rows.Scan(
			&r.NodeID, &r.TS, &r.CPU, &r.RAMUsed, &r.DiskUsed,
			&r.NetInBps, &r.NetOutBps, &r.NetTotalIn, &r.NetTotalOut,
			&r.Load1, &r.Uptime, &r.TCPConns, &r.UDPConns,
		); err != nil {
			t.Fatalf("scan %s: %v", table, err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows err %s: %v", table, err)
	}
	return out
}

func TestRollupChunkedEquivalenceMultiDayNonAlignedCutoff(t *testing.T) {
	chunked, err := Open(filepath.Join(t.TempDir(), "chunked.db"))
	if err != nil {
		t.Fatalf("open chunked: %v", err)
	}
	defer chunked.Close()

	ref, err := Open(filepath.Join(t.TempDir(), "ref.db"))
	if err != nil {
		t.Fatalf("open ref: %v", err)
	}
	defer ref.Close()

	// Span multiple days with an interior 2-day gap and a non-bucket-aligned cutoff.
	baseTS := int64(1_700_000_100) // aligned to 300s
	nodes := []string{"n1", "n2", "n3"}
	sampleOffsets := []int64{
		15, 120, 295, // bucket 0
		305, 450, 599, // bucket 1
		3600 + 10, 3600 + 250, // +1h
		86400 + 30, 86400 + 180, // +1d
		3*86400 + 60, 3*86400 + 240, // +3d (2-day gap)
		3*86400 + 300 + 10, 3*86400 + 300 + 100, // partial bucket before non-aligned cutoff
		3*86400 + 300 + 137, // exact cutoff (must NOT be rolled up)
		3*86400 + 300 + 200, // after cutoff (must NOT be rolled up)
	}
	for ni, nid := range nodes {
		for si, off := range sampleOffsets {
			row := MetricRow{
				NodeID:      nid,
				TS:          baseTS + off,
				CPU:         float64(10 + ni*15 + (si % 7)),
				RAMUsed:     int64(1000 + ni*500 + si*37),
				DiskUsed:    int64(5000 + ni*1000 + si*19),
				NetInBps:    int64(200 + si*13),
				NetOutBps:   int64(100 + si*11),
				NetTotalIn:  int64(10000 + si*1000 + ni*100),
				NetTotalOut: int64(20000 + si*2000 + ni*200),
				Load1:       0.25 * float64(si%5+1),
				Uptime:      int64(100000 + off),
				TCPConns:    5 + si,
				UDPConns:    2 + (si % 4),
			}
			chunked.EnqueueMetric(row)
			ref.EnqueueMetric(row)
		}
	}
	if err := chunked.Flush(); err != nil {
		t.Fatalf("flush chunked: %v", err)
	}
	if err := ref.Flush(); err != nil {
		t.Fatalf("flush ref: %v", err)
	}

	// Non-aligned 5m cutoff: 137s inside a 300s bucket.
	cutoff5m := baseTS + 3*86400 + 300 + 137
	if err := chunked.RollupMetricsBefore(cutoff5m); err != nil {
		t.Fatalf("chunked RollupMetricsBefore: %v", err)
	}
	if _, err := ref.db.Exec(`
		INSERT OR REPLACE INTO metric_points_5m(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		)
		SELECT node_id,
		       CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
		       AVG(cpu),
		       CAST(AVG(ram_used) AS INTEGER),
		       CAST(AVG(disk_used) AS INTEGER),
		       CAST(AVG(net_in_bps) AS INTEGER),
		       CAST(AVG(net_out_bps) AS INTEGER),
		       MAX(net_total_in),
		       MAX(net_total_out),
		       AVG(load1),
		       MAX(uptime),
		       MAX(tcp_conns),
		       MAX(udp_conns)
		FROM metric_points
		WHERE ts < ?
		GROUP BY node_id, bucket_ts
	`, cutoff5m); err != nil {
		t.Fatalf("ref rollup 5m: %v", err)
	}
	if _, err := ref.db.Exec(`DELETE FROM metric_points WHERE ts < ?`, cutoff5m); err != nil {
		t.Fatalf("ref delete raw: %v", err)
	}

	got5m := dumpMetricTable(t, chunked, "metric_points_5m")
	want5m := dumpMetricTable(t, ref, "metric_points_5m")
	if !reflect.DeepEqual(got5m, want5m) {
		t.Fatalf("metric_points_5m mismatch:\ngot:  %+v\nwant: %+v", got5m, want5m)
	}
	gotRaw := dumpMetricTable(t, chunked, "metric_points")
	wantRaw := dumpMetricTable(t, ref, "metric_points")
	if !reflect.DeepEqual(gotRaw, wantRaw) {
		t.Fatalf("remaining metric_points mismatch:\ngot:  %+v\nwant: %+v", gotRaw, wantRaw)
	}

	// Non-aligned 1h cutoff: middle of an hour bucket.
	cutoff1h := ((baseTS + 3*86400) / 3600 * 3600) + 1500
	if err := chunked.RollupMetrics1hBefore(cutoff1h); err != nil {
		t.Fatalf("chunked RollupMetrics1hBefore: %v", err)
	}
	if _, err := ref.db.Exec(`
		INSERT OR REPLACE INTO metric_points_1h(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		)
		SELECT node_id,
		       CAST(ts / 3600 AS INTEGER) * 3600 AS bucket_ts,
		       AVG(cpu),
		       CAST(AVG(ram_used) AS INTEGER),
		       CAST(AVG(disk_used) AS INTEGER),
		       CAST(AVG(net_in_bps) AS INTEGER),
		       CAST(AVG(net_out_bps) AS INTEGER),
		       MAX(net_total_in),
		       MAX(net_total_out),
		       AVG(load1),
		       MAX(uptime),
		       MAX(tcp_conns),
		       MAX(udp_conns)
		FROM metric_points_5m
		WHERE ts < ?
		GROUP BY node_id, bucket_ts
	`, cutoff1h); err != nil {
		t.Fatalf("ref rollup 1h: %v", err)
	}
	if _, err := ref.db.Exec(`DELETE FROM metric_points_5m WHERE ts < ?`, cutoff1h); err != nil {
		t.Fatalf("ref delete 5m: %v", err)
	}

	got1h := dumpMetricTable(t, chunked, "metric_points_1h")
	want1h := dumpMetricTable(t, ref, "metric_points_1h")
	if !reflect.DeepEqual(got1h, want1h) {
		t.Fatalf("metric_points_1h mismatch:\ngot:  %+v\nwant: %+v", got1h, want1h)
	}
	got5mRem := dumpMetricTable(t, chunked, "metric_points_5m")
	want5mRem := dumpMetricTable(t, ref, "metric_points_5m")
	if !reflect.DeepEqual(got5mRem, want5mRem) {
		t.Fatalf("remaining metric_points_5m mismatch:\ngot:  %+v\nwant: %+v", got5mRem, want5mRem)
	}

	// Verify chunked Prune removes expired rows across all 4 tables while retaining recent rows.
	now := time.Now().Unix()
	chunked.EnqueueMetric(MetricRow{NodeID: "live", TS: now, CPU: 50})
	chunked.EnqueueProbe(ProbeRow{NodeID: "old", TaskID: "t1", TS: now - 30*86400, LatencyMs: 12})
	chunked.EnqueueProbe(ProbeRow{NodeID: "live", TaskID: "t1", TS: now, LatencyMs: 8})
	if err := chunked.Flush(); err != nil {
		t.Fatalf("flush prune fixtures: %v", err)
	}
	if err := chunked.Prune(90*24*time.Hour, 14*24*time.Hour); err != nil {
		t.Fatalf("Prune: %v", err)
	}
	var rawCnt, m5Cnt, m1hCnt, probeCnt int
	_ = chunked.db.QueryRow(`SELECT COUNT(*) FROM metric_points`).Scan(&rawCnt)
	_ = chunked.db.QueryRow(`SELECT COUNT(*) FROM metric_points_5m`).Scan(&m5Cnt)
	_ = chunked.db.QueryRow(`SELECT COUNT(*) FROM metric_points_1h`).Scan(&m1hCnt)
	_ = chunked.db.QueryRow(`SELECT COUNT(*) FROM probe_points`).Scan(&probeCnt)
	if rawCnt != 1 || m5Cnt != 0 || m1hCnt != 0 || probeCnt != 1 {
		t.Fatalf("unexpected counts after Prune: raw=%d 5m=%d 1h=%d probe=%d", rawCnt, m5Cnt, m1hCnt, probeCnt)
	}
}

func TestChunkedRollupExplainQueryPlan(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_000_100)
	for n := 0; n < 30; n++ {
		nid := fmt.Sprintf("n%02d", n)
		for i := 0; i < 20; i++ {
			st.EnqueueMetric(MetricRow{NodeID: nid, TS: baseTS + int64(i*60), CPU: 10})
		}
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	assertPlan := func(name, query string, args []any, wantIdx, forbidScan string) {
		t.Helper()
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatalf("%s EXPLAIN QUERY PLAN: %v", name, err)
		}
		defer rows.Close()
		var plans []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				t.Fatalf("%s scan plan: %v", name, err)
			}
			plans = append(plans, detail)
		}
		joined := strings.Join(plans, " | ")
		if !strings.Contains(joined, wantIdx) {
			t.Fatalf("%s: expected %q in query plan, got: %s", name, wantIdx, joined)
		}
		if strings.Contains(joined, forbidScan) {
			t.Fatalf("%s: unexpected full scan %q in query plan: %s", name, forbidScan, joined)
		}
	}

	assertPlan(
		"RollupMetricsBefore",
		`SELECT node_id, CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts, AVG(cpu)
		 FROM metric_points
		 WHERE ts >= ? AND ts < ?
		 GROUP BY +node_id, bucket_ts`,
		[]any{baseTS, baseTS + rollup5mWindowSec},
		"SEARCH metric_points USING INDEX idx_metric_points_ts",
		"SCAN metric_points",
	)

	if err := st.RollupMetricsBefore(baseTS + 3600); err != nil {
		t.Fatalf("RollupMetricsBefore: %v", err)
	}

	assertPlan(
		"RollupMetrics1hBefore",
		`SELECT node_id, CAST(ts / 3600 AS INTEGER) * 3600 AS bucket_ts, AVG(cpu)
		 FROM metric_points_5m
		 WHERE ts >= ? AND ts < ?
		 GROUP BY +node_id, bucket_ts`,
		[]any{baseTS, baseTS + rollup1hWindowSec},
		"SEARCH metric_points_5m USING INDEX idx_metric_points_5m_ts",
		"SCAN metric_points_5m",
	)
}

func TestConcurrentFlushDuringRollupAndPrune(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	now := time.Now().Unix()
	baseTS := ((now - 100*86400) / 3600) * 3600

	// Populate a multi-node dataset (5 nodes x 2h raw metrics + 5 nodes x 2h probes).
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	mStmt, err := tx.Prepare(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		t.Fatalf("prepare metric: %v", err)
	}
	for n := 0; n < 5; n++ {
		nid := fmt.Sprintf("node-%02d", n)
		for i := 0; i < 720; i++ { // 2h at 10s interval (24 x 300s chunks)
			ts := baseTS + int64(i*10)
			if _, err := mStmt.Exec(nid, ts, float64((n+i)%100), int64(1<<30), int64(10<<30), int64(100+i), int64(50+i), int64(1000+i), int64(500+i), 0.5, int64(i), 5, 2); err != nil {
				t.Fatalf("insert metric: %v", err)
			}
		}
	}
	_ = mStmt.Close()

	pStmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare probe: %v", err)
	}
	for n := 0; n < 5; n++ {
		nid := fmt.Sprintf("node-%02d", n)
		for i := 0; i < 600; i++ { // 2h at 12s interval (8 x 900s chunks)
			ts := baseTS + int64(i*12)
			if _, err := pStmt.Exec(nid, "task-1", ts, float64(10+(n+i)%30)); err != nil {
				t.Fatalf("insert probe: %v", err)
			}
		}
	}
	_ = pStmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	// Hold an active historical reader snapshot for 1.5s across RollupMetricsBefore and Prune.
	readerStarted := make(chan struct{})
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		rows, err := st.db.Query(`SELECT ts FROM probe_points LIMIT 1`)
		if err != nil {
			close(readerStarted)
			return
		}
		defer rows.Close()
		rows.Next()
		close(readerStarted)
		time.Sleep(1500 * time.Millisecond)
	}()
	<-readerStarted

	var stopFlush atomic.Bool
	var maxFlushNs atomic.Int64
	var flushCount atomic.Int64
	flushDone := make(chan struct{})
	go func() {
		defer close(flushDone)
		seq := int64(0)
		for !stopFlush.Load() {
			seq++
			st.EnqueueMetric(MetricRow{NodeID: "live-node", TS: now + seq, CPU: 25.0})
			fStart := time.Now()
			if err := st.Flush(); err != nil {
				t.Errorf("concurrent Flush error: %v", err)
				return
			}
			d := time.Since(fStart).Nanoseconds()
			for {
				cur := maxFlushNs.Load()
				if d <= cur || maxFlushNs.CompareAndSwap(cur, d) {
					break
				}
			}
			flushCount.Add(1)
			time.Sleep(10 * time.Millisecond)
		}
	}()

	if err := st.RollupMetricsBefore(baseTS + 2*3600); err != nil {
		stopFlush.Store(true)
		<-flushDone
		<-readerDone
		t.Fatalf("RollupMetricsBefore: %v", err)
	}
	if err := st.Prune(90*24*time.Hour, 14*24*time.Hour); err != nil {
		stopFlush.Store(true)
		<-flushDone
		<-readerDone
		t.Fatalf("Prune: %v", err)
	}

	stopFlush.Store(true)
	<-flushDone
	<-readerDone

	maxFlush := time.Duration(maxFlushNs.Load())
	t.Logf("concurrent flushes=%d maxFlush=%v", flushCount.Load(), maxFlush)
	if flushCount.Load() == 0 {
		t.Fatalf("expected at least one concurrent flush during rollup/prune")
	}
	// Allow headroom for -race overhead and CI CPU scheduling jitter while still
	// catching lock-holding or blocking-checkpoint stalls (reader holds for 1.5s).
	const maxFlushLimit = 500 * time.Millisecond
	if maxFlush > maxFlushLimit {
		t.Fatalf("concurrent Flush stalled for %v (limit %v)", maxFlush, maxFlushLimit)
	}
}

func TestClosePromptShutdownDuringMaintenanceAndFinalFlush(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "shutdown.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}

	now := time.Now().Unix()
	baseTS := ((now - 100*86400) / 3600) * 3600

	// Populate 10 nodes x 2h so RollupMetricsBefore spans 24 chunks.
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	for n := 0; n < 10; n++ {
		nid := fmt.Sprintf("node-%02d", n)
		for i := 0; i < 720; i++ {
			if _, err := stmt.Exec(nid, baseTS+int64(i*10), 15.0, int64(1<<29), int64(5<<30), int64(100), int64(100), int64(1000), int64(1000), 0.2, int64(i), 1, 1); err != nil {
				t.Fatalf("insert: %v", err)
			}
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	// Track maintenance goroutine in st.wg just like the background maintenance loop.
	maintStarted := make(chan struct{})
	maintDone := make(chan error, 1)
	st.wg.Add(1)
	go func() {
		defer st.wg.Done()
		close(maintStarted)
		maintDone <- st.RollupMetricsBefore(baseTS + 2*3600)
	}()
	<-maintStarted
	time.Sleep(25 * time.Millisecond)

	// Buffer live points that must be flushed during Close.
	st.EnqueueMetric(MetricRow{NodeID: "shutdown-node", TS: now, CPU: 42.5, RAMUsed: 100, DiskUsed: 200})
	st.EnqueueProbe(ProbeRow{NodeID: "shutdown-node", TaskID: "shutdown-task", TS: now, LatencyMs: 13.5})

	closeStart := time.Now()
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	closeDur := time.Since(closeStart)
	if err := <-maintDone; err != nil {
		t.Fatalf("maintenance returned error on shutdown: %v", err)
	}
	t.Logf("Close completed in %v during active multi-chunk rollup", closeDur)
	if closeDur > 1*time.Second {
		t.Fatalf("Close took too long (%v) during active multi-chunk rollup", closeDur)
	}

	// Reopen and verify the buffered points were flushed on shutdown.
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("reopen ts.db: %v", err)
	}
	defer st2.Close()

	var mCnt, pCnt int
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM metric_points WHERE node_id = 'shutdown-node'`).Scan(&mCnt); err != nil {
		t.Fatalf("query metric_points: %v", err)
	}
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM probe_points WHERE node_id = 'shutdown-node' AND task_id = 'shutdown-task'`).Scan(&pCnt); err != nil {
		t.Fatalf("query probe_points: %v", err)
	}
	if mCnt != 1 || pCnt != 1 {
		t.Fatalf("expected buffered points flushed on Close, got metric=%d probe=%d", mCnt, pCnt)
	}
}

func TestResolveMetricStep(t *testing.T) {
	base := int64(1_700_000_000)
	const day = int64(86400)

	// Default auto steps up to 24h preserve 15s, 60s, and 300s cadences.
	if got := resolveMetricStep(base, base+900, 0); got != 15 {
		t.Fatalf("15m auto step = %d, want 15", got)
	}
	if got := resolveMetricStep(base, base+3600, 0); got != 15 {
		t.Fatalf("1h auto step = %d, want 15", got)
	}
	if got := resolveMetricStep(base, base+4*3600, 0); got != 60 {
		t.Fatalf("4h auto step = %d, want 60", got)
	}
	if got := resolveMetricStep(base, base+6*3600, 0); got != 300 {
		t.Fatalf("6h auto step = %d, want 300", got)
	}
	if got := resolveMetricStep(base, base+24*3600, 0); got != 300 {
		t.Fatalf("24h auto step = %d, want 300", got)
	}

	// Multi-day default windows scale toward ~250 points.
	for _, days := range []int64{7, 30, 90} {
		span := days * day
		step := resolveMetricStep(base, base+span, 0)
		buckets := span/step + 1
		if buckets < 200 || buckets > 300 {
			t.Fatalf("%dd auto step %d yields %d buckets, want 200..300", days, step, buckets)
		}
	}

	// Explicit small steps are clamped to <= maxMetricSeriesPoints (1000).
	for _, days := range []int64{1, 7, 30, 90} {
		span := days * day
		step := resolveMetricStep(base, base+span, 1)
		if buckets := span/step + 2; buckets > maxMetricSeriesPoints {
			t.Fatalf("%dd step=1 clamped to %d yields %d buckets > %d", days, step, buckets, maxMetricSeriesPoints)
		}
	}

	// Explicit larger step is preserved.
	if got := resolveMetricStep(base, base+day, 3600); got != 3600 {
		t.Fatalf("24h explicit step=3600 = %d, want 3600", got)
	}

	// Edge cases: fromTS == toTS and fromTS > toTS.
	if got := resolveMetricStep(base, base, 0); got != 1 {
		t.Fatalf("zero span step=0 = %d, want 1", got)
	}
	if got := resolveMetricStep(base, base, 60); got != 60 {
		t.Fatalf("zero span step=60 = %d, want 60", got)
	}
	if got := resolveMetricStep(base+10, base, 0); got != 1 {
		t.Fatalf("negative span step=0 = %d, want 1", got)
	}
}

func queryMetricsSQLReference(t *testing.T, st *Store, nodeID string, memTotal, diskTotal, fromTS, toTS, stepSec int64) []protocol.MetricPoint {
	t.Helper()
	if fromTS > toTS {
		return []protocol.MetricPoint{}
	}
	stepSec = resolveMetricStep(fromTS, toTS, stepSec)
	rows, err := st.db.Query(`
		SELECT CAST(ts / ? AS INTEGER) * ? AS bucket_ts,
		       AVG(cpu), AVG(ram_used), AVG(disk_used),
		       AVG(net_in_bps), AVG(net_out_bps), AVG(load1),
		       MAX(tcp_conns), MAX(udp_conns)
		FROM (
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points
			WHERE node_id = ? AND ts >= ? AND ts <= ?
			UNION ALL
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points_5m
			WHERE node_id = ? AND ts >= ? AND ts <= ?
			UNION ALL
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points_1h
			WHERE node_id = ? AND ts >= ? AND ts <= ?
		)
		GROUP BY bucket_ts
		ORDER BY bucket_ts ASC
	`, stepSec, stepSec, nodeID, fromTS, toTS, nodeID, fromTS, toTS, nodeID, fromTS, toTS)
	if err != nil {
		t.Fatalf("reference QueryMetrics SQL: %v", err)
	}
	defer rows.Close()

	out := []protocol.MetricPoint{}
	for rows.Next() {
		var ts int64
		var cpu, ramUsed, diskUsed, netIn, netOut, load1, tcpConns, udpConns float64
		if err := rows.Scan(&ts, &cpu, &ramUsed, &diskUsed, &netIn, &netOut, &load1, &tcpConns, &udpConns); err != nil {
			t.Fatalf("reference scan: %v", err)
		}
		ramPct := 0.0
		if memTotal > 0 {
			ramPct = math.Round((ramUsed/float64(memTotal))*1000) / 10
		}
		diskPct := 0.0
		if diskTotal > 0 {
			diskPct = math.Round((diskUsed/float64(diskTotal))*1000) / 10
		}
		out = append(out, protocol.MetricPoint{
			TS:        ts,
			CPU:       math.Round(cpu*10) / 10,
			RAMPct:    ramPct,
			DiskPct:   diskPct,
			NetInBps:  int64(netIn),
			NetOutBps: int64(netOut),
			Load1:     math.Round(load1*100) / 100,
			TCPConns:  int(math.Round(tcpConns)),
			UDPConns:  int(math.Round(udpConns)),
		})
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("reference rows err: %v", err)
	}
	return out
}

func TestQueryMetricsTierPruningAndExactParity(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	const (
		nodeID    = "n1"
		memTotal  = int64(4 << 30)
		diskTotal = int64(100 << 30)
		daySec    = int64(86400)
	)
	toTS := (int64(1_700_000_000) / 3600) * 3600

	insertRow := func(table string, r MetricRow) {
		t.Helper()
		_, err := st.db.Exec(`
			INSERT INTO `+table+`(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, r.NodeID, r.TS, r.CPU, r.RAMUsed, r.DiskUsed, r.NetInBps, r.NetOutBps,
			r.NetTotalIn, r.NetTotalOut, r.Load1, r.Uptime, r.TCPConns, r.UDPConns)
		if err != nil {
			t.Fatalf("insert %s: %v", table, err)
		}
	}

	// Raw rows in [toTS-24h, toTS] + boundary overlap with 5m at toTS-7d.
	for off := int64(0); off < daySec; off += 60 {
		insertRow("metric_points", MetricRow{
			NodeID: nodeID, TS: toTS - daySec + off,
			CPU: 20 + float64(off%30), RAMUsed: 1<<30 + off*1024, DiskUsed: 30<<30 + off*512,
			NetInBps: 1000 + off, NetOutBps: 500 + off/2, Load1: 0.35 + float64(off%10)*0.05,
			TCPConns: 10 + int(off%25), UDPConns: 3 + int(off%7),
		})
	}
	// Uneven overlap bucket at toTS - 7*daySec: 3 raw rows + 1 5m row in the same bucket.
	overlapBase := toTS - 7*daySec
	insertRow("metric_points", MetricRow{NodeID: nodeID, TS: overlapBase + 10, CPU: 10, RAMUsed: 1 << 30, DiskUsed: 10 << 30, NetInBps: 100, NetOutBps: 200, Load1: 0.1, TCPConns: 5, UDPConns: 2})
	insertRow("metric_points", MetricRow{NodeID: nodeID, TS: overlapBase + 20, CPU: 20, RAMUsed: 2 << 30, DiskUsed: 20 << 30, NetInBps: 200, NetOutBps: 300, Load1: 0.2, TCPConns: 15, UDPConns: 8})
	insertRow("metric_points", MetricRow{NodeID: nodeID, TS: overlapBase + 30, CPU: 30, RAMUsed: 3 << 30, DiskUsed: 30 << 30, NetInBps: 300, NetOutBps: 400, Load1: 0.3, TCPConns: 12, UDPConns: 4})
	insertRow("metric_points_5m", MetricRow{NodeID: nodeID, TS: overlapBase, CPU: 90, RAMUsed: 4 << 30, DiskUsed: 40 << 30, NetInBps: 900, NetOutBps: 1000, Load1: 0.9, TCPConns: 40, UDPConns: 1})

	// 5m-only rows in [toTS-20d, toTS-10d].
	for off := int64(0); off < 2*daySec; off += 300 {
		insertRow("metric_points_5m", MetricRow{
			NodeID: nodeID, TS: toTS - 15*daySec + off,
			CPU: 45.5, RAMUsed: 2 << 30, DiskUsed: 40 << 30,
			NetInBps: 2000, NetOutBps: 1500, Load1: 0.85,
			TCPConns: 33, UDPConns: 11,
		})
	}
	// 1h-only rows in [toTS-60d, toTS-40d].
	for off := int64(0); off < 5*daySec; off += 3600 {
		insertRow("metric_points_1h", MetricRow{
			NodeID: nodeID, TS: toTS - 50*daySec + off,
			CPU: 60.2, RAMUsed: 3 << 30, DiskUsed: 60 << 30,
			NetInBps: 4000, NetOutBps: 3000, Load1: 1.25,
			TCPConns: 55, UDPConns: 19,
		})
	}

	cases := []struct {
		name       string
		fromTS     int64
		toTS       int64
		stepSec    int64
		wantTables []string
	}{
		{name: "raw_only_1h", fromTS: toTS - 3600, toTS: toTS, stepSec: 0, wantTables: []string{"metric_points"}},
		{name: "raw_only_24h_step0", fromTS: toTS - daySec, toTS: toTS, stepSec: 0, wantTables: []string{"metric_points"}},
		{name: "raw_only_24h_step1_clamped", fromTS: toTS - daySec, toTS: toTS, stepSec: 1, wantTables: []string{"metric_points"}},
		{name: "5m_only", fromTS: toTS - 15*daySec, toTS: toTS - 13*daySec, stepSec: 0, wantTables: []string{"metric_points_5m"}},
		{name: "1h_only", fromTS: toTS - 50*daySec, toTS: toTS - 45*daySec, stepSec: 0, wantTables: []string{"metric_points_1h"}},
		{name: "overlap_same_bucket_raw_5m", fromTS: overlapBase, toTS: overlapBase + 300, stepSec: 300, wantTables: []string{"metric_points", "metric_points_5m"}},
		{name: "cross_tier_30d", fromTS: toTS - 30*daySec, toTS: toTS, stepSec: 0, wantTables: []string{"metric_points", "metric_points_5m"}},
		{name: "cross_tier_90d", fromTS: toTS - 90*daySec, toTS: toTS, stepSec: 0, wantTables: []string{"metric_points", "metric_points_5m", "metric_points_1h"}},
		{name: "empty_window", fromTS: toTS - 80*daySec, toTS: toTS - 70*daySec, stepSec: 0, wantTables: []string{}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			spans, err := st.intersectingMetricTables(nodeID, tc.fromTS, tc.toTS)
			if err != nil {
				t.Fatalf("intersectingMetricTables: %v", err)
			}
			gotTables := make([]string, len(spans))
			for i, sp := range spans {
				gotTables[i] = sp.table
			}
			if !reflect.DeepEqual(gotTables, tc.wantTables) {
				t.Fatalf("intersecting tables = %v, want %v", gotTables, tc.wantTables)
			}

			got, err := st.QueryMetrics(nodeID, memTotal, diskTotal, tc.fromTS, tc.toTS, tc.stepSec)
			if err != nil {
				t.Fatalf("QueryMetrics: %v", err)
			}
			want := queryMetricsSQLReference(t, st, nodeID, memTotal, diskTotal, tc.fromTS, tc.toTS, tc.stepSec)
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("QueryMetrics mismatch (got %d pts, want %d pts):\ngot:  %+v\nwant: %+v", len(got), len(want), got[:min(3, len(got))], want[:min(3, len(want))])
			}
			if len(got) > maxMetricSeriesPoints {
				t.Fatalf("returned %d points > max %d", len(got), maxMetricSeriesPoints)
			}
		})
	}

	// fromTS > toTS returns empty non-nil slice.
	inv, err := st.QueryMetrics(nodeID, memTotal, diskTotal, toTS+10, toTS, 0)
	if err != nil {
		t.Fatalf("QueryMetrics inverted: %v", err)
	}
	if inv == nil || len(inv) != 0 {
		t.Fatalf("expected empty non-nil slice for fromTS > toTS, got %#v", inv)
	}
}

func TestQueryMetricsSingleTierExplainQueryPlan(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	const daySec = int64(86400)
	toTS := (int64(1_700_000_000) / 3600) * 3600
	st.EnqueueMetric(MetricRow{NodeID: "n1", TS: toTS - 60, CPU: 25})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	// Also populate rollup tables outside the 7d window.
	if _, err := st.db.Exec(`INSERT INTO metric_points_5m(node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime) VALUES ('n1', ?, 30, 0, 0, 0, 0, 0, 0, 0, 0)`, toTS-10*daySec); err != nil {
		t.Fatalf("insert 5m: %v", err)
	}
	if _, err := st.db.Exec(`INSERT INTO metric_points_1h(node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime) VALUES ('n1', ?, 40, 0, 0, 0, 0, 0, 0, 0, 0)`, toTS-40*daySec); err != nil {
		t.Fatalf("insert 1h: %v", err)
	}

	// Verify 1h and 24h windows intersect ONLY metric_points.
	for _, span := range []int64{3600, daySec} {
		spans, err := st.intersectingMetricTables("n1", toTS-span, toTS)
		if err != nil {
			t.Fatalf("intersectingMetricTables(%ds): %v", span, err)
		}
		if len(spans) != 1 || spans[0].table != "metric_points" {
			t.Fatalf("expected only metric_points for %ds window, got %+v", span, spans)
		}
	}

	explain := func(name, table, query string, args ...any) {
		t.Helper()
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatalf("%s EXPLAIN QUERY PLAN: %v", name, err)
		}
		defer rows.Close()
		var plans []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				t.Fatalf("%s scan plan: %v", name, err)
			}
			plans = append(plans, detail)
		}
		joined := strings.Join(plans, " | ")
		wantSearch := "SEARCH " + table + " USING PRIMARY KEY"
		if !strings.Contains(joined, wantSearch) {
			t.Fatalf("%s: expected %q, got: %s", name, wantSearch, joined)
		}
		for _, f := range []string{"UNION ALL", "COMPOUND", "USE TEMP B-TREE FOR GROUP BY", "USE TEMP B-TREE FOR ORDER BY"} {
			if strings.Contains(joined, f) {
				t.Fatalf("%s: forbidden %q in query plan: %s", name, f, joined)
			}
		}
	}

	explain("minProbe", "metric_points", metricTableMinSQL("metric_points"), "n1", toTS-daySec, toTS)
	explain("maxProbe", "metric_points", metricTableMaxSQL("metric_points"), "n1", toTS-daySec, toTS)
	explain("bucketAgg_raw", "metric_points", metricTableBucketAggSQL("metric_points"), toTS-daySec, int64(300), toTS-300, "n1", toTS-daySec, int64(300), toTS)
	explain("bucketAgg_5m", "metric_points_5m", metricTableBucketAggSQL("metric_points_5m"), toTS-30*daySec, int64(3600), toTS-3600, "n1", toTS-30*daySec, int64(3600), toTS)
	explain("bucketAgg_1h", "metric_points_1h", metricTableBucketAggSQL("metric_points_1h"), toTS-90*daySec, int64(86400), toTS-86400, "n1", toTS-90*daySec, int64(86400), toTS)
	explain("tableScan", "metric_points", metricTableQuerySQL("metric_points"), "n1", toTS-daySec, toTS)
}

func TestQueryMetricsQueryCountCeiling(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	const (
		nodeID     = "n1"
		sparseNode = "n-sparse"
		memTotal   = int64(4 << 30)
		diskTotal  = int64(100 << 30)
		daySec     = int64(86400)
	)
	toTS := (int64(1_700_000_000) / 3600) * 3600

	insertRow := func(table string, r MetricRow) {
		t.Helper()
		_, err := st.db.Exec(`
			INSERT INTO `+table+`(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, r.NodeID, r.TS, r.CPU, r.RAMUsed, r.DiskUsed, r.NetInBps, r.NetOutBps,
			r.NetTotalIn, r.NetTotalOut, r.Load1, r.Uptime, r.TCPConns, r.UDPConns)
		if err != nil {
			t.Fatalf("insert %s: %v", table, err)
		}
	}

	// Dense 3-tier data for nodeID.
	for off := int64(0); off < daySec; off += 60 {
		insertRow("metric_points", MetricRow{
			NodeID: nodeID, TS: toTS - daySec + off,
			CPU: 25 + float64(off%20), RAMUsed: 1 << 30, DiskUsed: 20 << 30,
			NetInBps: 1000, NetOutBps: 500, Load1: 0.5, TCPConns: 12, UDPConns: 4,
		})
	}
	for off := int64(0); off < 2*daySec; off += 300 {
		insertRow("metric_points_5m", MetricRow{
			NodeID: nodeID, TS: toTS - 15*daySec + off,
			CPU: 40, RAMUsed: 2 << 30, DiskUsed: 30 << 30,
			NetInBps: 2000, NetOutBps: 1000, Load1: 0.8, TCPConns: 24, UDPConns: 6,
		})
	}
	for off := int64(0); off < 3*daySec; off += 3600 {
		insertRow("metric_points_1h", MetricRow{
			NodeID: nodeID, TS: toTS - 50*daySec + off,
			CPU: 55, RAMUsed: 3 << 30, DiskUsed: 40 << 30,
			NetInBps: 3000, NetOutBps: 1500, Load1: 1.1, TCPConns: 36, UDPConns: 8,
		})
	}

	// Sparse data for sparseNode (large gaps between populated buckets).
	insertRow("metric_points", MetricRow{
		NodeID: sparseNode, TS: toTS - daySec + 120,
		CPU: 12.5, RAMUsed: 1 << 30, DiskUsed: 10 << 30,
		NetInBps: 500, NetOutBps: 250, Load1: 0.25, TCPConns: 5, UDPConns: 1,
	})
	insertRow("metric_points", MetricRow{
		NodeID: sparseNode, TS: toTS - 60,
		CPU: 22.5, RAMUsed: 2 << 30, DiskUsed: 20 << 30,
		NetInBps: 1500, NetOutBps: 750, Load1: 0.75, TCPConns: 15, UDPConns: 3,
	})
	insertRow("metric_points_5m", MetricRow{
		NodeID: sparseNode, TS: toTS - 15*daySec,
		CPU: 35.0, RAMUsed: 2 << 30, DiskUsed: 30 << 30,
		NetInBps: 2500, NetOutBps: 1250, Load1: 0.9, TCPConns: 25, UDPConns: 5,
	})
	insertRow("metric_points_1h", MetricRow{
		NodeID: sparseNode, TS: toTS - 60*daySec,
		CPU: 50.0, RAMUsed: 3 << 30, DiskUsed: 50 << 30,
		NetInBps: 3500, NetOutBps: 1750, Load1: 1.4, TCPConns: 45, UDPConns: 9,
	})

	cases := []struct {
		name       string
		nodeID     string
		fromTS     int64
		toTS       int64
		stepSec    int64
		maxQueries int64
		wantPoints int // -1 to skip exact length check
	}{
		{name: "inverted_range", nodeID: nodeID, fromTS: toTS + 1, toTS: toTS, stepSec: 0, maxQueries: 0, wantPoints: 0},
		{name: "empty_window", nodeID: nodeID, fromTS: toTS - 80*daySec, toTS: toTS - 70*daySec, stepSec: 0, maxQueries: 0, wantPoints: 0},
		{name: "single_tier_1h_step0", nodeID: nodeID, fromTS: toTS - 3600, toTS: toTS, stepSec: 0, maxQueries: 1, wantPoints: -1},
		{name: "single_tier_24h_step0", nodeID: nodeID, fromTS: toTS - daySec, toTS: toTS, stepSec: 0, maxQueries: 1, wantPoints: -1},
		{name: "single_tier_24h_step1", nodeID: nodeID, fromTS: toTS - daySec, toTS: toTS, stepSec: 1, maxQueries: 1, wantPoints: -1},
		{name: "single_tier_5m_only", nodeID: nodeID, fromTS: toTS - 15*daySec, toTS: toTS - 13*daySec, stepSec: 0, maxQueries: 1, wantPoints: -1},
		{name: "single_tier_1h_only", nodeID: nodeID, fromTS: toTS - 50*daySec, toTS: toTS - 47*daySec, stepSec: 0, maxQueries: 1, wantPoints: -1},
		{name: "single_tier_sparse_step1", nodeID: sparseNode, fromTS: toTS - daySec, toTS: toTS, stepSec: 1, maxQueries: 1, wantPoints: 2},
		{name: "two_tier_30d_step0", nodeID: nodeID, fromTS: toTS - 30*daySec, toTS: toTS, stepSec: 0, maxQueries: 2, wantPoints: -1},
		{name: "three_tier_90d_step0", nodeID: nodeID, fromTS: toTS - 90*daySec, toTS: toTS, stepSec: 0, maxQueries: 3, wantPoints: -1},
		{name: "three_tier_90d_step1", nodeID: nodeID, fromTS: toTS - 90*daySec, toTS: toTS, stepSec: 1, maxQueries: 3, wantPoints: -1},
		{name: "three_tier_sparse_step1", nodeID: sparseNode, fromTS: toTS - 90*daySec, toTS: toTS, stepSec: 1, maxQueries: 3, wantPoints: 4},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			before := st.MetricQueryCount()
			got, err := st.QueryMetrics(tc.nodeID, memTotal, diskTotal, tc.fromTS, tc.toTS, tc.stepSec)
			if err != nil {
				t.Fatalf("QueryMetrics: %v", err)
			}
			delta := st.MetricQueryCount() - before
			if delta > tc.maxQueries {
				t.Fatalf("MetricQueryCount delta = %d, want <= %d", delta, tc.maxQueries)
			}
			if tc.maxQueries > 0 && delta == 0 {
				t.Fatalf("MetricQueryCount delta = 0, expected at least 1 aggregation query")
			}
			if tc.wantPoints >= 0 && len(got) != tc.wantPoints {
				t.Fatalf("returned %d points, want %d", len(got), tc.wantPoints)
			}
			want := queryMetricsSQLReference(t, st, tc.nodeID, memTotal, diskTotal, tc.fromTS, tc.toTS, tc.stepSec)
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("QueryMetrics parity mismatch: got %+v, want %+v", got, want)
			}
		})
	}
}

func assertQuantileWithinTolerance(t *testing.T, label string, got, want float64) {
	t.Helper()
	diff := math.Abs(got - want)
	tol := math.Max(0.1, want*0.01)
	if diff > tol+1e-9 {
		t.Fatalf("%s quantile out of tolerance: got=%.1f want=%.1f diff=%.3f tol=%.3f", label, got, want, diff, tol)
	}
}

func TestProbeHistogramAccuracyAndCompactness(t *testing.T) {
	// Test accuracy across 0.1 ms to 60,000 ms with multiple latency distributions.
	distributions := []struct {
		name string
		vals []float64
	}{
		{
			name: "sub_10ms",
			vals: func() []float64 {
				v := make([]float64, 0, 200)
				for i := 0; i < 200; i++ {
					v = append(v, 0.1+float64(i)*0.049)
				}
				return v
			}(),
		},
		{
			name: "typical_10_to_500ms",
			vals: func() []float64 {
				v := make([]float64, 0, 500)
				for i := 0; i < 500; i++ {
					v = append(v, 10.0+float64(i)*0.98)
				}
				return v
			}(),
		},
		{
			name: "wide_0.1_to_60000ms",
			vals: func() []float64 {
				v := make([]float64, 0, 400)
				for i := 0; i < 400; i++ {
					// Geometric sweep from 0.1 ms to 60,000 ms
					v = append(v, 0.1*math.Pow(600000.0, float64(i)/399.0))
				}
				return v
			}(),
		},
		{
			name: "zero_latency",
			vals: []float64{0.0, 0.0, 0.0, 0.0},
		},
	}

	for _, tc := range distributions {
		t.Run(tc.name, func(t *testing.T) {
			var h1, h2, merged probeHist
			mid := len(tc.vals) / 2
			for i, v := range tc.vals {
				if i < mid {
					h1.Add(v)
				} else {
					h2.Add(v)
				}
			}
			b1 := h1.Encode(nil)
			b2 := h2.Encode(nil)
			merged.MergeFromBlob(b1)
			merged.MergeFromBlob(b2)

			if int(merged.total) != len(tc.vals) {
				t.Fatalf("merged total=%d want %d", merged.total, len(tc.vals))
			}

			sorted := append([]float64(nil), tc.vals...)
			for i := 0; i < len(sorted); i++ {
				for j := i + 1; j < len(sorted); j++ {
					if sorted[j] < sorted[i] {
						sorted[i], sorted[j] = sorted[j], sorted[i]
					}
				}
			}

			wantP95 := math.Round(percentileSorted(sorted, 0.95)*10) / 10
			wantP99 := math.Round(percentileSorted(sorted, 0.99)*10) / 10
			gotP95 := math.Round(merged.Quantile(0.95)*10) / 10
			gotP99 := math.Round(merged.Quantile(0.99)*10) / 10

			assertQuantileWithinTolerance(t, tc.name+" p95", gotP95, wantP95)
			assertQuantileWithinTolerance(t, tc.name+" p99", gotP99, wantP99)

			// Verify compact BLOB encoding for a typical 120-sample hourly bucket.
			var hourly probeHist
			for i := 0; i < 120; i++ {
				hourly.Add(15.0 + float64(i%40)*0.5)
			}
			enc := hourly.Encode(nil)
			if len(enc) == 0 || len(enc) > 256 {
				t.Fatalf("unexpected hourly BLOB size: %d bytes", len(enc))
			}
		})
	}

	// Empty histogram encodes to empty slice and decodes safely.
	var empty probeHist
	if b := empty.Encode(nil); len(b) != 0 {
		t.Fatalf("expected empty encoded blob, got %d bytes", len(b))
	}
	empty.MergeFromBlob(nil)
	if empty.Quantile(0.95) != 0 {
		t.Fatalf("expected 0 quantile for empty histogram")
	}
}

func TestProbeRollupMigrationIdempotent(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}

	baseTS := int64(1_700_002_800)
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 10, LatencyMs: 25.0})
	if err := st.Flush(); err != nil {
		st.Close()
		t.Fatalf("flush: %v", err)
	}

	// Simulate pre-migration existing DB by dropping the new rollup tables.
	if _, err := st.db.Exec(`DROP TABLE probe_points_5m; DROP TABLE probe_points_1h;`); err != nil {
		st.Close()
		t.Fatalf("drop rollup tables: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	// Reopening must idempotently recreate rollup tables and indexes without losing probe_points.
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("reopen ts.db: %v", err)
	}
	defer st2.Close()

	for _, tbl := range []string{"probe_points_5m", "probe_points_1h"} {
		var cnt int
		if err := st2.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&cnt); err != nil || cnt != 1 {
			t.Fatalf("expected table %s to exist, cnt=%d err=%v", tbl, cnt, err)
		}
	}
	for _, idx := range []string{"idx_probe_points_5m_task_ts", "idx_probe_points_1h_task_ts"} {
		var cnt int
		if err := st2.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?`, idx).Scan(&cnt); err != nil || cnt != 1 {
			t.Fatalf("expected index %s to exist, cnt=%d err=%v", idx, cnt, err)
		}
	}
	var rawCnt int
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM probe_points`).Scan(&rawCnt); err != nil || rawCnt != 1 {
		t.Fatalf("expected existing probe_points row preserved, got cnt=%d err=%v", rawCnt, err)
	}
}

func TestProbeRollupParityAndBoundaryStitching(t *testing.T) {
	rolled, err := Open(filepath.Join(t.TempDir(), "rolled.db"))
	if err != nil {
		t.Fatalf("open rolled: %v", err)
	}
	defer rolled.Close()

	ref, err := Open(filepath.Join(t.TempDir(), "ref.db"))
	if err != nil {
		t.Fatalf("open ref: %v", err)
	}
	defer ref.Close()

	// Seed 26 hours of probe data across 3 nodes and 2 tasks with diverse latencies,
	// timeouts (-1), zero latency (0.0), and an all-timeout bucket.
	startAligned := (int64(1_700_000_000) / 3600) * 3600
	totalSpan := int64(26 * 3600)
	endAligned := startAligned + totalSpan

	seedDB := func(st *Store) {
		tx, err := st.db.Begin()
		if err != nil {
			t.Fatalf("begin: %v", err)
		}
		stmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
		if err != nil {
			t.Fatalf("prepare: %v", err)
		}
		nodes := []string{"n1", "n2", "n3"}
		tasks := []string{"t1", "t2"}
		for ni, nid := range nodes {
			for ti, tid := range tasks {
				for ts := startAligned; ts < endAligned; ts += 120 {
					stepIdx := (ts - startAligned) / 120
					var lat float64
					switch {
					case stepIdx >= 60 && stepIdx < 63:
						// Full 5-minute all-timeout bucket
						lat = -1
					case (stepIdx+int64(ni*7+ti*3))%23 == 0:
						lat = -1
					case (stepIdx+int64(ni))%97 == 0:
						lat = 0.0
					case (stepIdx+int64(ni))%53 == 0:
						lat = 1200.0 + float64((stepIdx%10)*450)
					default:
						lat = 2.5 + float64((stepIdx*13+int64(ni*17+ti*11))%180)*0.5
					}
					if _, err := stmt.Exec(nid, tid, ts, lat); err != nil {
						t.Fatalf("seed exec: %v", err)
					}
				}
			}
		}
		_ = stmt.Close()
		if err := tx.Commit(); err != nil {
			t.Fatalf("commit: %v", err)
		}
	}
	seedDB(rolled)
	seedDB(ref)

	// Roll up only up to 22h (leaving last 4 hours unrolled in raw probe_points)
	// so suffix boundary stitching is exercised alongside prefix boundary stitching.
	rollupCutoff := startAligned + 22*3600
	if err := rolled.RollupProbesBefore(rollupCutoff); err != nil {
		t.Fatalf("RollupProbesBefore: %v", err)
	}

	// Add unflushed buffered samples in the tail (including a buffer-only node n4).
	bufRows := []ProbeRow{
		{NodeID: "n1", TaskID: "t1", TS: endAligned + 15, LatencyMs: 42.3},
		{NodeID: "n1", TaskID: "t1", TS: endAligned + 45, LatencyMs: -1},
		{NodeID: "n4", TaskID: "t1", TS: endAligned + 30, LatencyMs: 18.5},
	}
	for _, r := range bufRows {
		rolled.EnqueueProbe(r)
		ref.EnqueueProbe(r)
	}

	// Non-aligned query window: starts 13m after startAligned, ends at endAligned + 60.
	qFrom := startAligned + 13*60
	qTo := endAligned + 60

	// 1. Verify QueryNodeProbes exact parity for both 5m (step=300) and 1h (step=3600).
	for _, step := range []int64{300, 3600} {
		gotNode, err := rolled.QueryNodeProbes("n1", []string{"t1", "t2"}, qFrom, qTo, step)
		if err != nil {
			t.Fatalf("rolled QueryNodeProbes step=%d: %v", step, err)
		}
		wantNode, err := ref.QueryNodeProbes("n1", []string{"t1", "t2"}, qFrom, qTo, step)
		if err != nil {
			t.Fatalf("ref QueryNodeProbes step=%d: %v", step, err)
		}
		for _, tid := range []string{"t1", "t2"} {
			g, w := gotNode[tid], wantNode[tid]
			if g.AvgMs != w.AvgMs || g.LossPct != w.LossPct || g.SampleCount != w.SampleCount {
				t.Fatalf("QueryNodeProbes(step=%d, %s) summary mismatch: got %+v want %+v", step, tid, g, w)
			}
			if !reflect.DeepEqual(g.Points, w.Points) {
				for i := 0; i < len(g.Points) && i < len(w.Points); i++ {
					if g.Points[i] != w.Points[i] {
						t.Fatalf("QueryNodeProbes(step=%d, %s) point[%d] mismatch: got %+v want %+v (len=%d/%d)", step, tid, i, g.Points[i], w.Points[i], len(g.Points), len(w.Points))
					}
				}
				t.Fatalf("QueryNodeProbes(step=%d, %s) points mismatch: got len=%d want len=%d", step, tid, len(g.Points), len(w.Points))
			}
		}
	}

	// 2. Verify QueryProbeTaskStatsWithOptions parity across 5m/1h, NodeIDs/unfiltered, JSON/CSV.
	matrixCases := []struct {
		name string
		opts ProbeTaskStatsOptions
	}{
		{name: "5m_NodeIDs_JSON", opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2", "n3", "n4"}, StepSec: 300, IncludePoints: true}},
		{name: "1h_NodeIDs_JSON", opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2", "n3", "n4"}, StepSec: 3600, IncludePoints: true}},
		{name: "1h_NodeIDs_CSV", opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2", "n3", "n4"}, StepSec: 0, IncludePoints: false}},
		{name: "5m_AllNodes_JSON", opts: ProbeTaskStatsOptions{StepSec: 300, IncludePoints: true}},
		{name: "1h_AllNodes_JSON", opts: ProbeTaskStatsOptions{StepSec: 3600, IncludePoints: true}},
		{name: "1h_AllNodes_CSV", opts: ProbeTaskStatsOptions{StepSec: 0, IncludePoints: false}},
	}
	for _, tc := range matrixCases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := rolled.QueryProbeTaskStatsWithOptions("t1", qFrom, qTo, tc.opts)
			if err != nil {
				t.Fatalf("rolled matrix: %v", err)
			}
			want, err := ref.QueryProbeTaskStatsWithOptions("t1", qFrom, qTo, tc.opts)
			if err != nil {
				t.Fatalf("ref matrix: %v", err)
			}
			if len(got) != len(want) {
				t.Fatalf("node count mismatch: got %d want %d", len(got), len(want))
			}
			for nid, w := range want {
				g, ok := got[nid]
				if !ok {
					t.Fatalf("missing node %s", nid)
				}
				if g.AvgMs != w.AvgMs || g.LossPct != w.LossPct || g.SampleCount != w.SampleCount || g.JitterMs != w.JitterMs {
					t.Fatalf("node %s exact stat mismatch:\ngot:  %+v\nwant: %+v", nid, g, w)
				}
				assertQuantileWithinTolerance(t, tc.name+"/"+nid+" p95", g.P95Ms, w.P95Ms)
				assertQuantileWithinTolerance(t, tc.name+"/"+nid+" p99", g.P99Ms, w.P99Ms)
				if !reflect.DeepEqual(g.Points, w.Points) {
					t.Fatalf("node %s points mismatch: got len=%d want len=%d", nid, len(g.Points), len(w.Points))
				}
			}
		})
	}

	// 3. Verify windows shorter than 24h stay on raw probe_points with exact P95/P99.
	beforeRollup := rolled.probeRollupQueries.Load()
	shortGot, err := rolled.QueryProbeTaskStatsWithOptions("t1", startAligned, startAligned+4*3600, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("short window matrix: %v", err)
	}
	shortWant, err := ref.QueryProbeTaskStatsWithOptions("t1", startAligned, startAligned+4*3600, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("ref short window matrix: %v", err)
	}
	if rolled.probeRollupQueries.Load() != beforeRollup {
		t.Fatalf("expected <24h matrix query not to touch rollup tables")
	}
	if !reflect.DeepEqual(shortGot, shortWant) {
		t.Fatalf("expected exact raw parity for <24h window")
	}
}

func TestProbeRollupQueryPlans(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	explain := func(name, query string, args []any, wantIdx string, forbidden ...string) {
		t.Helper()
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatalf("%s EXPLAIN QUERY PLAN: %v", name, err)
		}
		defer rows.Close()
		var plans []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				t.Fatalf("%s scan plan: %v", name, err)
			}
			plans = append(plans, detail)
		}
		joined := strings.Join(plans, " | ")
		if !strings.Contains(joined, wantIdx) {
			t.Fatalf("%s: expected %q in query plan, got: %s", name, wantIdx, joined)
		}
		for _, f := range forbidden {
			if strings.Contains(joined, f) {
				t.Fatalf("%s: forbidden %q in query plan: %s", name, f, joined)
			}
		}
	}

	for _, tbl := range []string{"probe_points_5m", "probe_points_1h"} {
		idxTaskTS := "idx_" + tbl + "_task_ts"
		idxTS := "idx_" + tbl + "_ts"

		explain(
			"QueryNodeProbes_"+tbl,
			`SELECT task_id, ts, total_cnt, ok_cnt, ok_sum
			 FROM `+tbl+`
			 WHERE node_id = ? AND task_id IN (?, ?, ?) AND ts >= ? AND ts < ?`,
			[]any{"n1", "t1", "t2", "t3", int64(1000), int64(9000)},
			"PRIMARY KEY",
			"SCAN "+tbl, "USE TEMP B-TREE",
		)

		explain(
			"MatrixPK_"+tbl,
			`SELECT node_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
			 FROM `+tbl+`
			 WHERE node_id IN (?, ?, ?) AND task_id = ? AND ts >= ? AND ts < ?`,
			[]any{"n1", "n2", "n3", "t1", int64(1000), int64(9000)},
			"PRIMARY KEY",
			"SCAN "+tbl, "USE TEMP B-TREE",
		)

		explain(
			"MatrixTaskIndex_"+tbl,
			`SELECT node_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
			 FROM `+tbl+`
			 WHERE task_id = ? AND ts >= ? AND ts < ?
			 ORDER BY ts ASC`,
			[]any{"t1", int64(1000), int64(9000)},
			idxTaskTS,
			"SCAN "+tbl, "USE TEMP B-TREE",
		)

		explain(
			"CoverageTS_"+tbl,
			`SELECT ts FROM `+tbl+` WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT 1`,
			[]any{int64(1000), int64(9000)},
			idxTS,
			"SCAN "+tbl, "USE TEMP B-TREE",
		)
	}
}

func TestProbeRollupNoRawFallbackRegression(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	// Aligned 7-day window so prefix and suffix raw spans are empty.
	from7d := (int64(1_700_000_000) / 3600) * 3600
	to7d := from7d + 7*86400 - 1

	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	for ts := from7d; ts <= to7d; ts += 300 {
		if _, err := stmt.Exec("n1", "t1", ts, 20.0+float64((ts/300)%10)); err != nil {
			t.Fatalf("exec: %v", err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	if err := st.RollupProbesBefore(to7d + 3600); err != nil {
		t.Fatalf("RollupProbesBefore: %v", err)
	}

	// Delete raw probe_points to prove 7-day queries read solely from rollup tables.
	if _, err := st.db.Exec(`DELETE FROM probe_points`); err != nil {
		t.Fatalf("delete raw: %v", err)
	}

	rawBefore := st.probeRawQueries.Load()
	rollupBefore := st.probeRollupQueries.Load()

	nodeRes, err := st.QueryNodeProbes("n1", []string{"t1"}, from7d, to7d, 0)
	if err != nil {
		t.Fatalf("QueryNodeProbes 7d: %v", err)
	}
	if nodeRes["t1"].SampleCount != 7*288 {
		t.Fatalf("expected 7d QueryNodeProbes sample count %d from rollups, got %d", 7*288, nodeRes["t1"].SampleCount)
	}

	matJSON, err := st.QueryProbeTaskStatsWithOptions("t1", from7d, to7d, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1"}, StepSec: 0, IncludePoints: true,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions 7d JSON: %v", err)
	}
	if matJSON["n1"].SampleCount != 7*288 || len(matJSON["n1"].Points) == 0 {
		t.Fatalf("expected 7d matrix JSON from rollups, got %+v", matJSON["n1"])
	}

	matCSV, err := st.QueryProbeTaskStatsWithOptions("t1", from7d, to7d, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1"}, StepSec: 0, IncludePoints: false,
	})
	if err != nil {
		t.Fatalf("QueryProbeTaskStatsWithOptions 7d CSV: %v", err)
	}
	if matCSV["n1"].SampleCount != 7*288 || matCSV["n1"].Points != nil {
		t.Fatalf("expected 7d matrix CSV from rollups, got %+v", matCSV["n1"])
	}

	if st.probeRawQueries.Load() != rawBefore {
		t.Fatalf("regression: 7-day queries fell back to raw probe_points (%d raw queries)", st.probeRawQueries.Load()-rawBefore)
	}
	if st.probeRollupQueries.Load()-rollupBefore != 3 {
		t.Fatalf("expected 3 rollup queries, got %d", st.probeRollupQueries.Load()-rollupBefore)
	}
}

func TestProbeRollupPruneAndMigrateNodeHistory(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	now := time.Now().Unix()
	oldTS := alignBucketFloor(now-20*86400, 3600)
	recentTS := alignBucketFloor(now-2*86400, 3600)

	st.EnqueueProbe(ProbeRow{NodeID: "src", TaskID: "t1", TS: oldTS + 10, LatencyMs: 12.0})
	st.EnqueueProbe(ProbeRow{NodeID: "src", TaskID: "t1", TS: recentTS + 10, LatencyMs: 25.0})
	st.EnqueueProbe(ProbeRow{NodeID: "src", TaskID: "t1", TS: recentTS + 40, LatencyMs: 35.0})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}
	if err := st.RollupProbesBefore(now); err != nil {
		t.Fatalf("RollupProbesBefore: %v", err)
	}

	// Prune with 14-day probe TTL should drop oldTS from all 3 probe tables and keep recentTS.
	if err := st.Prune(90*24*time.Hour, 14*24*time.Hour); err != nil {
		t.Fatalf("Prune: %v", err)
	}
	for _, tbl := range []string{"probe_points", "probe_points_5m", "probe_points_1h"} {
		var oldCnt, recentCnt int
		_ = st.db.QueryRow(`SELECT COUNT(*) FROM `+tbl+` WHERE ts < ?`, now-14*86400).Scan(&oldCnt)
		_ = st.db.QueryRow(`SELECT COUNT(*) FROM `+tbl+` WHERE ts >= ?`, now-14*86400).Scan(&recentCnt)
		if oldCnt != 0 || recentCnt == 0 {
			t.Fatalf("%s prune mismatch: oldCnt=%d recentCnt=%d", tbl, oldCnt, recentCnt)
		}
	}

	// MigrateNodeHistory must copy probe_points_5m and probe_points_1h alongside probe_points.
	if err := st.MigrateNodeHistory("src", "dst"); err != nil {
		t.Fatalf("MigrateNodeHistory: %v", err)
	}
	for _, tbl := range []string{"probe_points", "probe_points_5m", "probe_points_1h"} {
		var dstCnt int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM `+tbl+` WHERE node_id = 'dst'`).Scan(&dstCnt); err != nil || dstCnt == 0 {
			t.Fatalf("expected migrated rows in %s for dst, got cnt=%d err=%v", tbl, dstCnt, err)
		}
	}
}

func TestQueryRecentProbePoints(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	sinceTS := int64(1_700_000_100)
	untilTS := sinceTS + 180
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS - 1, LatencyMs: 50.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: sinceTS, LatencyMs: 10.5})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "", TS: sinceTS + 1, LatencyMs: -1})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: untilTS + 1, LatencyMs: 15.0}) // future (flushed)
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// Unflushed rows: one too old, one in-window, one too far in the future
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t2", TS: sinceTS - 5, LatencyMs: 99.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t2", TS: sinceTS + 2, LatencyMs: 22.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n2", TaskID: "t2", TS: untilTS + 3600, LatencyMs: 33.0}) // future (buffered)

	before := st.ProbeQueryCount()
	rows, err := st.QueryRecentProbePoints(sinceTS, untilTS)
	if err != nil {
		t.Fatalf("QueryRecentProbePoints: %v", err)
	}
	if got := st.ProbeQueryCount() - before; got != 1 {
		t.Fatalf("expected ProbeQueryCount delta 1, got %d", got)
	}
	if len(rows) != 3 {
		t.Fatalf("expected 3 in-window rows (2 flushed + 1 buffered, excluding future rows), got %d: %+v", len(rows), rows)
	}
	for _, r := range rows {
		if r.TS < sinceTS || r.TS > untilTS {
			t.Fatalf("returned row outside [%d, %d]: %+v", sinceTS, untilTS, r)
		}
	}

	// Inverted range should return empty without querying.
	emptyRows, err := st.QueryRecentProbePoints(untilTS+10, untilTS)
	if err != nil {
		t.Fatalf("QueryRecentProbePoints inverted: %v", err)
	}
	if len(emptyRows) != 0 {
		t.Fatalf("expected 0 rows for inverted range, got %d", len(emptyRows))
	}
}

func TestQueryNodesMetricsSummaryAcrossRollupsAndBounds(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_000_000)

	// Verify from > to returns empty map and executes 0 queries.
	beforeInvalid := st.MetricsSummaryQueryCount()
	empty, err := st.QueryNodesMetricsSummary(baseTS+100, baseTS)
	if err != nil {
		t.Fatalf("QueryNodesMetricsSummary(from > to): %v", err)
	}
	if len(empty) != 0 {
		t.Fatalf("expected empty map for from > to, got %+v", empty)
	}
	if got := st.MetricsSummaryQueryCount() - beforeInvalid; got != 0 {
		t.Fatalf("expected 0 queries for from > to, got %d", got)
	}

	// Seed rows across all three rollup tables for n1, and single table for n2.
	insertSQL := func(table string) string {
		return `INSERT INTO ` + table + `(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, ?, ?, 0, ?, ?, 0, 0, 0.5, 100, 1, 1)`
	}
	// n1: 2 rows in metric_points, 1 row in metric_points_5m, 1 row in metric_points_1h -> 4 rows total
	// cpu: (10 + 20 + 30 + 60) / 4 = 30.0
	// ram_used: (1000 + 2000 + 3000 + 6000) / 4 = 3000.0
	// net_in_bps: (100 + 200 + 300 + 600) / 4 = 300.0
	// net_out_bps: (400 + 800 + 1200 + 1600) / 4 = 1000.0
	seedRows := []struct {
		table  string
		nodeID string
		ts     int64
		cpu    float64
		ram    int64
		inBps  int64
		outBps int64
	}{
		{"metric_points", "n1", baseTS + 10, 10, 1000, 100, 400},
		{"metric_points", "n1", baseTS + 20, 20, 2000, 200, 800},
		{"metric_points_5m", "n1", baseTS + 300, 30, 3000, 300, 1200},
		{"metric_points_1h", "n1", baseTS + 3600, 60, 6000, 600, 1600},
		// Out-of-window row for n1 (must be excluded)
		{"metric_points_1h", "n1", baseTS - 7200, 99, 99999, 99999, 99999},
		// n2: 1 row in metric_points_5m
		{"metric_points_5m", "n2", baseTS + 600, 50, 4096, 512, 1024},
	}
	for _, r := range seedRows {
		if _, err := st.db.Exec(insertSQL(r.table), r.nodeID, r.ts, r.cpu, r.ram, r.inBps, r.outBps); err != nil {
			t.Fatalf("seed %s: %v", r.table, err)
		}
	}

	before := st.MetricsSummaryQueryCount()
	summaries, err := st.QueryNodesMetricsSummary(baseTS, baseTS+3600)
	if err != nil {
		t.Fatalf("QueryNodesMetricsSummary: %v", err)
	}
	queryDelta := st.MetricsSummaryQueryCount() - before
	if queryDelta > 3 || queryDelta == 0 {
		t.Fatalf("expected 1..3 SQLite queries, got %d", queryDelta)
	}

	if len(summaries) != 2 {
		t.Fatalf("expected 2 node summaries, got %d: %+v", len(summaries), summaries)
	}
	n1 := summaries["n1"]
	if n1.SampleCount != 4 ||
		math.Abs(n1.CPUAvg-30.0) > 1e-9 ||
		math.Abs(n1.RAMUsedAvg-3000.0) > 1e-9 ||
		math.Abs(n1.NetInBpsAvg-300.0) > 1e-9 ||
		math.Abs(n1.NetOutBpsAvg-1000.0) > 1e-9 {
		t.Fatalf("unexpected n1 summary: %+v", n1)
	}
	n2 := summaries["n2"]
	if n2.SampleCount != 1 ||
		math.Abs(n2.CPUAvg-50.0) > 1e-9 ||
		math.Abs(n2.RAMUsedAvg-4096.0) > 1e-9 ||
		math.Abs(n2.NetInBpsAvg-512.0) > 1e-9 ||
		math.Abs(n2.NetOutBpsAvg-1024.0) > 1e-9 {
		t.Fatalf("unexpected n2 summary: %+v", n2)
	}

	// Confirm EXPLAIN QUERY PLAN reuses idx_metric_points*_ts indexes.
	expectedIdx := map[string]string{
		"metric_points":    "idx_metric_points_ts",
		"metric_points_5m": "idx_metric_points_5m_ts",
		"metric_points_1h": "idx_metric_points_1h_ts",
	}
	for tbl, idxName := range expectedIdx {
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+metricTableSummaryAggSQL(tbl), baseTS, baseTS+3600)
		if err != nil {
			t.Fatalf("EXPLAIN QUERY PLAN %s: %v", tbl, err)
		}
		var planLines []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				_ = rows.Close()
				t.Fatalf("scan plan %s: %v", tbl, err)
			}
			planLines = append(planLines, detail)
		}
		_ = rows.Close()
		joined := strings.Join(planLines, " | ")
		if !strings.Contains(joined, idxName) {
			t.Fatalf("expected query plan for %s to use %s, got: %s", tbl, idxName, joined)
		}
	}
}

func TestRollupMetrics5mConcurrentBackfill(t *testing.T) {
	t.Run("TaintedRetryPreservesBackfilledPoints", func(t *testing.T) {
		st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
		if err != nil {
			t.Fatalf("open ts.db: %v", err)
		}
		defer st.Close()

		baseTS := int64(1_700_000_100) // aligned to 300s
		st.EnqueueMetrics([]MetricRow{
			{NodeID: "node-a", TS: baseTS + 10, CPU: 20.0, RAMUsed: 1000, DiskUsed: 5000, NetInBps: 100, NetOutBps: 200, NetTotalIn: 1000, NetTotalOut: 2000, Load1: 0.4, Uptime: 100, TCPConns: 5, UDPConns: 2},
			{NodeID: "node-b", TS: baseTS + 20, CPU: 40.0, RAMUsed: 2000, DiskUsed: 6000, NetInBps: 300, NetOutBps: 400, NetTotalIn: 3000, NetTotalOut: 4000, Load1: 0.8, Uptime: 200, TCPConns: 8, UDPConns: 3},
		})
		if err := st.Flush(); err != nil {
			t.Fatalf("initial flush: %v", err)
		}

		var scanCalls atomic.Int32
		st.onRollup5mScan = func(lo, hi int64) {
			if scanCalls.Add(1) == 1 {
				st.EnqueueMetrics([]MetricRow{
					{NodeID: "node-a", TS: lo + 100, CPU: 80.0, RAMUsed: 3000, DiskUsed: 7000, NetInBps: 500, NetOutBps: 600, NetTotalIn: 5000, NetTotalOut: 6000, Load1: 1.6, Uptime: 300, TCPConns: 25, UDPConns: 9},
					{NodeID: "node-c", TS: lo + 150, CPU: 60.0, RAMUsed: 4000, DiskUsed: 8000, NetInBps: 700, NetOutBps: 800, NetTotalIn: 7000, NetTotalOut: 8000, Load1: 1.2, Uptime: 400, TCPConns: 12, UDPConns: 4},
				})
				if err := st.Flush(); err != nil {
					t.Errorf("backfill flush: %v", err)
				}
			}
		}

		if err := st.RollupMetricsBefore(baseTS + rollup5mWindowSec); err != nil {
			t.Fatalf("RollupMetricsBefore: %v", err)
		}
		if got := scanCalls.Load(); got != 2 {
			t.Fatalf("expected 2 scans (initial + 1 tainted retry), got %d", got)
		}

		if rem := dumpMetricTable(t, st, "metric_points"); len(rem) != 0 {
			t.Fatalf("expected 0 remaining raw rows, got %d: %+v", len(rem), rem)
		}
		got5m := dumpMetricTable(t, st, "metric_points_5m")
		if len(got5m) != 3 {
			t.Fatalf("expected 3 rolled-up nodes, got %d: %+v", len(got5m), got5m)
		}
		byNode := make(map[string]MetricRow, len(got5m))
		for _, r := range got5m {
			byNode[r.NodeID] = r
		}
		na := byNode["node-a"]
		if math.Abs(na.CPU-50.0) > 1e-9 || na.RAMUsed != 2000 || na.TCPConns != 25 || na.UDPConns != 9 || na.NetTotalIn != 5000 || na.Uptime != 300 {
			t.Fatalf("node-a backfill not merged into 5m bucket: %+v", na)
		}
		nb := byNode["node-b"]
		if math.Abs(nb.CPU-40.0) > 1e-9 || nb.TCPConns != 8 {
			t.Fatalf("node-b unexpected 5m bucket: %+v", nb)
		}
		nc := byNode["node-c"]
		if math.Abs(nc.CPU-60.0) > 1e-9 || nc.TCPConns != 12 || nc.RAMUsed != 4000 {
			t.Fatalf("node-c backfilled node missing or wrong: %+v", nc)
		}
	})

	t.Run("ContinuousBackfillFallsBackInLock", func(t *testing.T) {
		st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
		if err != nil {
			t.Fatalf("open ts.db: %v", err)
		}
		defer st.Close()

		baseTS := int64(1_700_000_100)
		st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: baseTS + 10, CPU: 10.0, TCPConns: 1})
		if err := st.Flush(); err != nil {
			t.Fatalf("initial flush: %v", err)
		}

		var scanCalls atomic.Int32
		st.onRollup5mScan = func(lo, hi int64) {
			n := scanCalls.Add(1)
			st.EnqueueMetrics([]MetricRow{
				{NodeID: "node-a", TS: lo + 20 + int64(n)*10, CPU: 50.0, TCPConns: int(10 + n)},
			})
			if err := st.Flush(); err != nil {
				t.Errorf("continuous backfill flush %d: %v", n, err)
			}
		}

		if err := st.RollupMetricsBefore(baseTS + rollup5mWindowSec); err != nil {
			t.Fatalf("RollupMetricsBefore: %v", err)
		}
		wantScans := int32(maxRollup5mRetries + 1)
		if got := scanCalls.Load(); got != wantScans {
			t.Fatalf("expected %d unlocked scans before in-lock fallback, got %d", wantScans, got)
		}
		if rem := dumpMetricTable(t, st, "metric_points"); len(rem) != 0 {
			t.Fatalf("expected 0 remaining raw rows after fallback, got %d", len(rem))
		}
		got5m := dumpMetricTable(t, st, "metric_points_5m")
		if len(got5m) != 1 {
			t.Fatalf("expected 1 5m row, got %d: %+v", len(got5m), got5m)
		}
		// 1 initial row (CPU=10) + wantScans backfilled rows (CPU=50 each).
		wantCPU := (10.0 + float64(wantScans)*50.0) / float64(1+wantScans)
		wantTCP := int(10 + wantScans)
		if math.Abs(got5m[0].CPU-wantCPU) > 1e-9 || got5m[0].TCPConns != wantTCP {
			t.Fatalf("in-lock fallback mismatch: got cpu=%.4f tcp=%d, want cpu=%.4f tcp=%d", got5m[0].CPU, got5m[0].TCPConns, wantCPU, wantTCP)
		}
	})

	t.Run("MultiBatchAndConcurrentGoroutineBackfill", func(t *testing.T) {
		st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
		if err != nil {
			t.Fatalf("open ts.db: %v", err)
		}
		defer st.Close()

		baseTS := int64(1_700_000_100)
		const (
			origNodes = 25 // > rollupWriteNodeBatchSize to exercise multi-batch commits
			chunks    = 6
		)
		var seed []MetricRow
		for n := 0; n < origNodes; n++ {
			nid := fmt.Sprintf("orig-%02d", n)
			for c := 0; c < chunks; c++ {
				for s := 0; s < 5; s++ {
					seed = append(seed, MetricRow{
						NodeID: nid,
						TS:     baseTS + int64(c*rollup5mWindowSec+s*30),
						CPU:    float64(10 + n),
					})
				}
			}
		}
		st.EnqueueMetrics(seed)
		if err := st.Flush(); err != nil {
			t.Fatalf("flush seed: %v", err)
		}

		const backfillNodes = 12
		backfillDone := make(chan error, 1)
		go func() {
			for i := 0; i < backfillNodes; i++ {
				c := i % chunks
				st.EnqueueMetrics([]MetricRow{
					{
						NodeID: fmt.Sprintf("backfill-%02d", i),
						TS:     baseTS + int64(c*rollup5mWindowSec+15),
						CPU:    75.0,
					},
				})
				if err := st.Flush(); err != nil {
					backfillDone <- err
					return
				}
				time.Sleep(2 * time.Millisecond)
			}
			backfillDone <- nil
		}()

		cutoff := baseTS + int64(chunks*rollup5mWindowSec)
		if err := st.RollupMetricsBefore(cutoff); err != nil {
			t.Fatalf("RollupMetricsBefore pass 1: %v", err)
		}
		if err := <-backfillDone; err != nil {
			t.Fatalf("concurrent backfill error: %v", err)
		}
		// Second pass rolls up any backfill points that arrived after their chunk finished.
		if err := st.RollupMetricsBefore(cutoff); err != nil {
			t.Fatalf("RollupMetricsBefore pass 2: %v", err)
		}

		if rem := dumpMetricTable(t, st, "metric_points"); len(rem) != 0 {
			t.Fatalf("expected 0 raw rows remaining, got %d", len(rem))
		}
		got5m := dumpMetricTable(t, st, "metric_points_5m")
		wantTotal := origNodes*chunks + backfillNodes
		if len(got5m) != wantTotal {
			t.Fatalf("expected %d 5m rows (%d orig + %d backfill), got %d", wantTotal, origNodes*chunks, backfillNodes, len(got5m))
		}
	})
}

func TestMetricSummary5mParitySingleMultiBackfillAndOverwrite(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	baseTS := int64(1_700_001_600) // aligned to 300s and 3600s

	// 1. Single-bucket writes for n1 (3 samples in bucket baseTS).
	st.EnqueueMetrics([]MetricRow{
		{NodeID: "n1", TS: baseTS + 10, CPU: 10, RAMUsed: 1000, NetInBps: 100, NetOutBps: 200},
		{NodeID: "n1", TS: baseTS + 20, CPU: 20, RAMUsed: 2000, NetInBps: 300, NetOutBps: 400},
		{NodeID: "n1", TS: baseTS + 30, CPU: 60, RAMUsed: 3000, NetInBps: 500, NetOutBps: 600},
	})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush single-bucket: %v", err)
	}

	// 2. Multi-bucket writes for n1 (1 sample in bucket baseTS+600) and n2 (2 samples across buckets).
	st.EnqueueMetrics([]MetricRow{
		{NodeID: "n1", TS: baseTS + 605, CPU: 30, RAMUsed: 6000, NetInBps: 700, NetOutBps: 800},
		{NodeID: "n2", TS: baseTS + 100, CPU: 40, RAMUsed: 4000, NetInBps: 1000, NetOutBps: 2000},
		{NodeID: "n2", TS: baseTS + 3300, CPU: 80, RAMUsed: 8000, NetInBps: 3000, NetOutBps: 4000},
	})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush multi-bucket: %v", err)
	}

	// 3. Backfill replay with duplicate timestamps (identical values): must NOT inflate sample_count.
	st.EnqueueMetrics([]MetricRow{
		{NodeID: "n1", TS: baseTS + 10, CPU: 10, RAMUsed: 1000, NetInBps: 100, NetOutBps: 200},
		{NodeID: "n1", TS: baseTS + 20, CPU: 20, RAMUsed: 2000, NetInBps: 300, NetOutBps: 400},
	})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush duplicate backfill: %v", err)
	}

	// 4. Duplicate timestamp with updated values (overwrite) + same-batch duplicate for a new timestamp.
	st.EnqueueMetrics([]MetricRow{
		// Overwrite existing n1@(baseTS+30): CPU 60->90, RAM 3000->6000, NetIn 500->800, NetOut 600->1200
		{NodeID: "n1", TS: baseTS + 30, CPU: 90, RAMUsed: 6000, NetInBps: 800, NetOutBps: 1200},
		// Same-batch duplicate for new timestamp n2@(baseTS+1800): second row must win with sample_count +1
		{NodeID: "n2", TS: baseTS + 1800, CPU: 10, RAMUsed: 1000, NetInBps: 100, NetOutBps: 100},
		{NodeID: "n2", TS: baseTS + 1800, CPU: 60, RAMUsed: 6000, NetInBps: 2000, NetOutBps: 3000},
	})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush overwrite + same-batch dup: %v", err)
	}

	// Compare QueryNodesMetricsSummary (served from metric_summary_5m for 1h window) against direct raw metric_points averages.
	summaries, err := st.QueryNodesMetricsSummary(baseTS, baseTS+3600)
	if err != nil {
		t.Fatalf("QueryNodesMetricsSummary: %v", err)
	}

	rows, err := st.db.Query(`
		SELECT node_id, COUNT(*), AVG(cpu), AVG(ram_used), AVG(net_in_bps), AVG(net_out_bps)
		FROM metric_points
		WHERE ts >= ? AND ts <= ?
		GROUP BY node_id
	`, baseTS, baseTS+3600)
	if err != nil {
		t.Fatalf("query raw metric_points: %v", err)
	}
	defer rows.Close()

	rawCount := 0
	for rows.Next() {
		var nid string
		var cnt int64
		var cpuAvg, ramAvg, inAvg, outAvg float64
		if err := rows.Scan(&nid, &cnt, &cpuAvg, &ramAvg, &inAvg, &outAvg); err != nil {
			t.Fatalf("scan raw: %v", err)
		}
		rawCount++
		got, ok := summaries[nid]
		if !ok {
			t.Fatalf("missing node %s in summary", nid)
		}
		if got.SampleCount != cnt ||
			math.Abs(got.CPUAvg-cpuAvg) > 1e-9 ||
			math.Abs(got.RAMUsedAvg-ramAvg) > 1e-9 ||
			math.Abs(got.NetInBpsAvg-inAvg) > 1e-9 ||
			math.Abs(got.NetOutBpsAvg-outAvg) > 1e-9 {
			t.Fatalf("node %s mismatch:\n  got:  %+v\n  want: cnt=%d cpu=%.6f ram=%.6f in=%.6f out=%.6f",
				nid, got, cnt, cpuAvg, ramAvg, inAvg, outAvg)
		}
	}
	if rawCount != 2 || len(summaries) != 2 {
		t.Fatalf("expected 2 nodes, raw=%d summary=%d", rawCount, len(summaries))
	}
}

func TestMetricSummary5mMigrationBackfillAndPrune(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}

	now := (time.Now().Unix() / 300) * 300
	oldTS := now - 20*86400
	recentTS := now - 600

	// Simulate a pre-migration database: insert raw metric_points directly and clear metric_summary_5m + meta flag.
	insertRaw := `
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, ?, ?, 0, ?, ?, 0, 0, 0.5, 100, 1, 1)
	`
	if _, err := st.db.Exec(insertRaw, "n1", oldTS+10, 80.0, 8000, 800, 900); err != nil {
		t.Fatalf("insert old raw: %v", err)
	}
	if _, err := st.db.Exec(insertRaw, "n1", recentTS+10, 20.0, 2000, 200, 300); err != nil {
		t.Fatalf("insert recent raw 1: %v", err)
	}
	if _, err := st.db.Exec(insertRaw, "n1", recentTS+20, 40.0, 4000, 400, 500); err != nil {
		t.Fatalf("insert recent raw 2: %v", err)
	}
	if _, err := st.db.Exec(`DELETE FROM metric_summary_5m`); err != nil {
		t.Fatalf("clear metric_summary_5m: %v", err)
	}
	if _, err := st.db.Exec(`DELETE FROM ts_meta WHERE key = 'metric_summary_5m_backfilled'`); err != nil {
		t.Fatalf("clear meta flag: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close ts.db: %v", err)
	}

	// Re-open: migrate() must backfill metric_summary_5m from existing metric_points.
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("re-open ts.db: %v", err)
	}
	defer st2.Close()

	var bucketRows int
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM metric_summary_5m`).Scan(&bucketRows); err != nil {
		t.Fatalf("count metric_summary_5m: %v", err)
	}
	if bucketRows != 2 {
		t.Fatalf("expected 2 backfilled buckets in metric_summary_5m, got %d", bucketRows)
	}

	got, err := st2.QueryNodesMetricsSummary(recentTS-3600, now)
	if err != nil {
		t.Fatalf("QueryNodesMetricsSummary after backfill: %v", err)
	}
	n1 := got["n1"]
	if n1.SampleCount != 2 || math.Abs(n1.CPUAvg-30.0) > 1e-9 || math.Abs(n1.RAMUsedAvg-3000.0) > 1e-9 {
		t.Fatalf("unexpected backfilled summary for n1: %+v", n1)
	}

	// Prune with 7-day metric TTL: oldTS bucket must be removed while recentTS bucket remains.
	if err := st2.Prune(7*24*time.Hour, 7*24*time.Hour); err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if err := st2.db.QueryRow(`SELECT COUNT(*) FROM metric_summary_5m`).Scan(&bucketRows); err != nil {
		t.Fatalf("count metric_summary_5m after prune: %v", err)
	}
	if bucketRows != 1 {
		t.Fatalf("expected 1 remaining bucket in metric_summary_5m after prune, got %d", bucketRows)
	}
}

func TestMetricSummary5mQueryPlanArchivePruningAndQueryMetricsDisjoint(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	toTS := int64(1_700_002_800) // aligned to 3600s
	for tsVal := toTS - 86400; tsVal <= toTS; tsVal += 300 {
		st.EnqueueMetric(MetricRow{
			NodeID:    "n1",
			TS:        tsVal,
			CPU:       25.0,
			RAMUsed:   2 << 30,
			DiskUsed:  10 << 30,
			NetInBps:  1000,
			NetOutBps: 2000,
			Load1:     0.5,
		})
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	// 1. EXPLAIN QUERY PLAN for 1h and 24h summary queries must confirm covering primary-key scan on metric_summary_5m.
	for _, tc := range []struct {
		name string
		from int64
		to   int64
	}{
		{name: "1h", from: toTS - 3600, to: toTS},
		{name: "24h", from: toTS - 86400, to: toTS},
	} {
		fromBucket := alignBucketFloor(tc.from, rollup5mBucketSec)
		toBucket := alignBucketFloor(tc.to, rollup5mBucketSec)
		rows, err := st.db.Query("EXPLAIN QUERY PLAN "+metricSummary5mAggSQL(), fromBucket, toBucket)
		if err != nil {
			t.Fatalf("EXPLAIN QUERY PLAN %s: %v", tc.name, err)
		}
		var lines []string
		for rows.Next() {
			var id, parent, notused int
			var detail string
			if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
				_ = rows.Close()
				t.Fatalf("scan plan %s: %v", tc.name, err)
			}
			lines = append(lines, detail)
		}
		_ = rows.Close()
		joined := strings.Join(lines, " | ")
		if !strings.Contains(joined, "SEARCH metric_summary_5m USING PRIMARY KEY") {
			t.Fatalf("%s: expected covering PRIMARY KEY search on metric_summary_5m, got: %s", tc.name, joined)
		}
		if strings.Contains(joined, "metric_points") {
			t.Fatalf("%s: plan must not scan metric_points, got: %s", tc.name, joined)
		}

		// Verify QueryNodesMetricsSummary executes exactly 1 SQLite scan (pruning empty archive tables).
		qBefore := st.MetricsSummaryQueryCount()
		res, err := st.QueryNodesMetricsSummary(tc.from, tc.to)
		if err != nil {
			t.Fatalf("QueryNodesMetricsSummary %s: %v", tc.name, err)
		}
		if delta := st.MetricsSummaryQueryCount() - qBefore; delta != 1 {
			t.Fatalf("%s: expected exactly 1 summary query, got %d", tc.name, delta)
		}
		if math.Abs(res["n1"].CPUAvg-25.0) > 1e-9 {
			t.Fatalf("%s: unexpected cpu avg: %+v", tc.name, res["n1"])
		}
	}

	// 2. Verify QueryMetrics returns unchanged series output and never reads metric_summary_5m.
	ptsBefore, err := st.QueryMetrics("n1", 8<<30, 100<<30, toTS-3600, toTS, 300)
	if err != nil {
		t.Fatalf("QueryMetrics before: %v", err)
	}
	if len(ptsBefore) == 0 {
		t.Fatalf("expected non-empty QueryMetrics series")
	}
	// Mutate metric_summary_5m to a sentinel value; QueryMetrics must remain completely unaffected.
	if _, err := st.db.Exec(`UPDATE metric_summary_5m SET cpu_sum = 999999, sample_count = 1`); err != nil {
		t.Fatalf("mutate metric_summary_5m: %v", err)
	}
	ptsAfter, err := st.QueryMetrics("n1", 8<<30, 100<<30, toTS-3600, toTS, 300)
	if err != nil {
		t.Fatalf("QueryMetrics after: %v", err)
	}
	if len(ptsAfter) != len(ptsBefore) {
		t.Fatalf("QueryMetrics length changed: %d vs %d", len(ptsAfter), len(ptsBefore))
	}
	for i := range ptsBefore {
		if ptsBefore[i] != ptsAfter[i] {
			t.Fatalf("QueryMetrics point[%d] changed: got %+v want %+v", i, ptsAfter[i], ptsBefore[i])
		}
	}
}

func TestQueryProbeTaskStatsSub24h5mRollupSelectionAndAccuracy(t *testing.T) {
	rolled, err := Open(filepath.Join(t.TempDir(), "rolled.db"))
	if err != nil {
		t.Fatalf("open rolled: %v", err)
	}
	defer rolled.Close()
	ref, err := Open(filepath.Join(t.TempDir(), "ref.db"))
	if err != nil {
		t.Fatalf("open ref: %v", err)
	}
	defer ref.Close()

	startAligned := (int64(1_710_000_000) / 3600) * 3600
	endAligned := startAligned + 12*3600

	seed := func(st *Store) {
		tx, err := st.db.Begin()
		if err != nil {
			t.Fatalf("begin: %v", err)
		}
		stmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
		if err != nil {
			t.Fatalf("prepare: %v", err)
		}
		for ni, nid := range []string{"n1", "n2"} {
			for ts := startAligned; ts < endAligned; ts += 60 {
				idx := (ts - startAligned) / 60
				lat := 10.0 + float64((idx*7+int64(ni*13))%120)*0.5
				if (idx+int64(ni))%19 == 0 {
					lat = -1
				}
				if _, err := stmt.Exec(nid, "t1", ts, lat); err != nil {
					t.Fatalf("exec: %v", err)
				}
			}
		}
		_ = stmt.Close()
		if err := tx.Commit(); err != nil {
			t.Fatalf("commit: %v", err)
		}
	}
	seed(rolled)
	seed(ref)

	// Materialize first 10h into probe_points_5m, leaving 2h raw tail.
	if err := rolled.RollupProbes5mBefore(startAligned + 10*3600); err != nil {
		t.Fatalf("RollupProbes5mBefore: %v", err)
	}

	// 1. 1h window stays on raw probe_points.
	before := rolled.probeRollupQueries.Load()
	if _, err := rolled.QueryProbeTaskStatsWithOptions("t1", startAligned, startAligned+3600, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true,
	}); err != nil {
		t.Fatalf("1h query: %v", err)
	}
	if rolled.probeRollupQueries.Load() != before {
		t.Fatalf("expected 1h window not to use rollup table")
	}

	// 2. 4h default (StepSec=0, IncludePoints=true, effStep=60) stays on raw probe_points.
	before = rolled.probeRollupQueries.Load()
	if _, err := rolled.QueryProbeTaskStatsWithOptions("t1", startAligned, startAligned+4*3600, ProbeTaskStatsOptions{
		NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true,
	}); err != nil {
		t.Fatalf("4h default query: %v", err)
	}
	if rolled.probeRollupQueries.Load() != before {
		t.Fatalf("expected 4h step=0 JSON window (effStep=60) not to use 5m rollup table")
	}

	// 3. 4h CSV, 4h step=300, 6h default, and 12h default all leverage probe_points_5m + raw tail accurately.
	cases := []struct {
		name string
		from int64
		to   int64
		opts ProbeTaskStatsOptions
	}{
		{
			name: "4h_CSV",
			from: startAligned,
			to:   startAligned + 4*3600,
			opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: false},
		},
		{
			name: "4h_step300_JSON",
			from: startAligned,
			to:   startAligned + 4*3600,
			opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2"}, StepSec: 300, IncludePoints: true},
		},
		{
			name: "6h_default_JSON",
			from: startAligned,
			to:   startAligned + 6*3600,
			opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true},
		},
		{
			name: "12h_with_raw_tail_JSON",
			from: startAligned + 120,
			to:   endAligned,
			opts: ProbeTaskStatsOptions{NodeIDs: []string{"n1", "n2"}, StepSec: 0, IncludePoints: true},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			beforeRollup := rolled.probeRollupQueries.Load()
			got, err := rolled.QueryProbeTaskStatsWithOptions("t1", tc.from, tc.to, tc.opts)
			if err != nil {
				t.Fatalf("rolled: %v", err)
			}
			want, err := ref.QueryProbeTaskStatsWithOptions("t1", tc.from, tc.to, tc.opts)
			if err != nil {
				t.Fatalf("ref: %v", err)
			}
			if rolled.probeRollupQueries.Load() <= beforeRollup {
				t.Fatalf("expected %s to use probe_points_5m rollup", tc.name)
			}
			if len(got) != len(want) {
				t.Fatalf("node count mismatch: got %d want %d", len(got), len(want))
			}
			for nid, w := range want {
				g := got[nid]
				if g.AvgMs != w.AvgMs || g.LossPct != w.LossPct || g.SampleCount != w.SampleCount || g.JitterMs != w.JitterMs {
					t.Fatalf("node %s stat mismatch:\ngot:  %+v\nwant: %+v", nid, g, w)
				}
				assertQuantileWithinTolerance(t, tc.name+"/"+nid+" p95", g.P95Ms, w.P95Ms)
				assertQuantileWithinTolerance(t, tc.name+"/"+nid+" p99", g.P99Ms, w.P99Ms)
				if !reflect.DeepEqual(g.Points, w.Points) {
					t.Fatalf("node %s points mismatch: got len=%d want len=%d", nid, len(g.Points), len(w.Points))
				}
			}
		})
	}
}

func TestProbeRollupCoverageBoundsCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer st.Close()

	base := (int64(1_710_000_000) / 3600) * 3600
	// Empty rollup table: cached as hasRows=false.
	_, _, ok, err := st.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, base, base+3600)
	if err != nil || ok {
		t.Fatalf("expected no coverage on empty table, got ok=%v err=%v", ok, err)
	}

	// Enqueue and roll up -> writeProbeRollupRows must invalidate bounds cache immediately.
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: base + 60, LatencyMs: 12.0})
	st.EnqueueProbe(ProbeRow{NodeID: "n1", TaskID: "t1", TS: base + 660, LatencyMs: 14.0})
	if err := st.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if err := st.RollupProbes5mBefore(base + 3600); err != nil {
		t.Fatalf("RollupProbes5mBefore: %v", err)
	}

	cStart, cEnd, ok, err := st.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, base, base+3600)
	if err != nil || !ok {
		t.Fatalf("expected coverage after rollup invalidation, got ok=%v err=%v", ok, err)
	}
	if cStart != base || cEnd != base+900 {
		t.Fatalf("unexpected coverage [%d, %d), want [%d, %d)", cStart, cEnd, base, base+900)
	}

	// Out-of-range query returns ok=false via cached global bounds.
	_, _, ok, err = st.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, base+7200, base+10800)
	if err != nil || ok {
		t.Fatalf("expected no coverage for out-of-range window, got ok=%v err=%v", ok, err)
	}

	// Prune must invalidate cached bounds so pruned rollup rows are no longer reported.
	if err := st.Prune(time.Hour, time.Hour); err != nil {
		t.Fatalf("Prune: %v", err)
	}
	_, _, ok, err = st.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, base, base+3600)
	if err != nil || ok {
		t.Fatalf("expected no coverage after Prune, got ok=%v err=%v", ok, err)
	}
}

func TestMetricTablesBoundsCombinedQueryPlan(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer st.Close()

	rows, err := st.db.Query(
		"EXPLAIN QUERY PLAN "+metricTablesBoundsSQL(),
		"n1", int64(0), int64(1000),
		"n1", int64(0), int64(1000),
		"n1", int64(0), int64(1000),
		"n1", int64(0), int64(1000),
		"n1", int64(0), int64(1000),
		"n1", int64(0), int64(1000),
	)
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
	joined := strings.Join(plans, " | ")
	if strings.Contains(joined, "USE TEMP B-TREE") || strings.Contains(joined, "SCAN metric_points") {
		t.Fatalf("expected primary-key index seeks without table SCAN/TEMP B-TREE, got: %s", joined)
	}
	for _, tbl := range []string{"metric_points", "metric_points_5m", "metric_points_1h"} {
		want := "SEARCH " + tbl + " USING PRIMARY KEY"
		if !strings.Contains(joined, want) {
			t.Fatalf("expected %q in query plan, got: %s", want, joined)
		}
	}
}

func TestEnqueueProbesBatchesAndOverflowBounds(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	// 1. Empty batch is a no-op.
	st.EnqueueProbes(nil)
	st.EnqueueProbes([]ProbeRow{})
	st.mu.Lock()
	if len(st.pBuf) != 0 || st.pBufMinTS != 0 || st.pBufMaxTS != 0 {
		st.mu.Unlock()
		t.Fatalf("expected empty buffer after empty EnqueueProbes")
	}
	st.mu.Unlock()

	// 2. Normal append sets exact pBufMinTS / pBufMaxTS and works with snapshotProbeBuf.
	baseTS := int64(1_700_000_000)
	st.EnqueueProbes([]ProbeRow{
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 20, LatencyMs: 10},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 10, LatencyMs: 20},
		{NodeID: "n1", TaskID: "t1", TS: baseTS + 30, LatencyMs: 30},
	})
	st.mu.Lock()
	if len(st.pBuf) != 3 || st.pBufMinTS != baseTS+10 || st.pBufMaxTS != baseTS+30 {
		st.mu.Unlock()
		t.Fatalf("unexpected normal batch bounds: len=%d min=%d max=%d", len(st.pBuf), st.pBufMinTS, st.pBufMaxTS)
	}
	st.mu.Unlock()

	if snap := st.snapshotProbeBuf("n1", "t1", nil, nil, baseTS, baseTS+5); len(snap) != 0 {
		t.Fatalf("expected O(1) skip before minTS, got %d rows", len(snap))
	}
	if snap := st.snapshotProbeBuf("n1", "t1", nil, nil, baseTS+10, baseTS+25); len(snap) != 2 {
		t.Fatalf("expected 2 rows in [10,25], got %d", len(snap))
	}

	// 3. Partial overflow trimming preserves maxBufferPoints and keeps snapshotProbeBuf safe.
	fill := make([]ProbeRow, maxBufferPoints-2)
	for i := range fill {
		fill[i] = ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + 100 + int64(i), LatencyMs: 5}
	}
	st.EnqueueProbes(fill)
	st.mu.Lock()
	if len(st.pBuf) != maxBufferPoints {
		st.mu.Unlock()
		t.Fatalf("expected pBuf len=%d after partial overflow, got %d", maxBufferPoints, len(st.pBuf))
	}
	// First element (baseTS+20) was trimmed; second element (baseTS+10) is now at index 0.
	if st.pBuf[0].TS != baseTS+10 {
		st.mu.Unlock()
		t.Fatalf("expected first retained row TS=%d, got %d", baseTS+10, st.pBuf[0].TS)
	}
	if st.pBufMinTS > baseTS+10 || st.pBufMaxTS < baseTS+100+int64(len(fill)-1) {
		st.mu.Unlock()
		t.Fatalf("bounds not covering retained rows: min=%d max=%d", st.pBufMinTS, st.pBufMaxTS)
	}
	st.mu.Unlock()

	// 4. Batch >= maxBufferPoints retains only the tail and sets exact bounds from retained tail.
	big := make([]ProbeRow, maxBufferPoints+25)
	for i := range big {
		big[i] = ProbeRow{NodeID: "n2", TaskID: "t2", TS: baseTS + 1_000_000 + int64(i), LatencyMs: 7}
	}
	st.EnqueueProbes(big)
	st.mu.Lock()
	wantMin := baseTS + 1_000_000 + 25
	wantMax := baseTS + 1_000_000 + int64(maxBufferPoints+24)
	if len(st.pBuf) != maxBufferPoints || st.pBufMinTS != wantMin || st.pBufMaxTS != wantMax {
		st.mu.Unlock()
		t.Fatalf("unexpected >=maxBufferPoints bounds: len=%d min=%d (want %d) max=%d (want %d)",
			len(st.pBuf), st.pBufMinTS, wantMin, st.pBufMaxTS, wantMax)
	}
	st.mu.Unlock()

	// snapshotProbeBuf must skip old timestamps and find retained tail timestamps.
	if snap := st.snapshotProbeBuf("n2", "t2", nil, nil, baseTS, wantMin-1); len(snap) != 0 {
		t.Fatalf("expected 0 rows before retained tail minTS, got %d", len(snap))
	}
	if snap := st.snapshotProbeBuf("n2", "t2", nil, nil, wantMax-4, wantMax); len(snap) != 5 {
		t.Fatalf("expected 5 rows at tail of retained buffer, got %d", len(snap))
	}
}

func BenchmarkStoreEnqueueProbeSingle(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "ts.db"))
	if err != nil {
		b.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	rows := make([]ProbeRow, 256)
	baseTS := int64(1_700_000_000)
	for i := range rows {
		rows[i] = ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + int64(i), LatencyMs: 12.3}
	}

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			for _, r := range rows {
				st.EnqueueProbe(r)
			}
		}
	})
}

func BenchmarkStoreEnqueueProbesBatch(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "ts.db"))
	if err != nil {
		b.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	rows := make([]ProbeRow, 256)
	baseTS := int64(1_700_000_000)
	for i := range rows {
		rows[i] = ProbeRow{NodeID: "n1", TaskID: "t1", TS: baseTS + int64(i), LatencyMs: 12.3}
	}

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			st.EnqueueProbes(rows)
		}
	})
}






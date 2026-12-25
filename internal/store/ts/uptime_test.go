package ts

import (
	"math"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestQueryNodesUptimeAt(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	yesterday := now.AddDate(0, 0, -1)
	yStart := time.Date(yesterday.Year(), yesterday.Month(), yesterday.Day(), 0, 0, 0, 0, time.UTC)

	// Yesterday: 144 of 288 5-minute buckets = 50%
	for i := 0; i < 144; i++ {
		st.EnqueueMetric(MetricRow{
			NodeID: "node-a",
			TS:     yStart.Unix() + int64(i*300),
			CPU:    10,
		})
	}
	// Today (12:00 UTC -> 145 buckets): populate 145 buckets = 100%
	tStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	for i := 0; i < 145; i++ {
		st.EnqueueMetric(MetricRow{
			NodeID: "node-a",
			TS:     tStart.Unix() + int64(i*300),
			CPU:    20,
		})
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	res, err := st.QueryNodesUptimeAt(7, now)
	if err != nil {
		t.Fatalf("QueryNodesUptimeAt: %v", err)
	}
	summary, ok := res["node-a"]
	if !ok {
		t.Fatalf("expected node-a in uptime summary")
	}
	if len(summary.Days) != 7 {
		t.Fatalf("expected 7 day buckets, got %d", len(summary.Days))
	}
	if summary.Days[5].Pct != 50 {
		t.Fatalf("expected yesterday 50%%, got %.2f", summary.Days[5].Pct)
	}
	if summary.Days[6].Pct != 100 {
		t.Fatalf("expected today 100%%, got %.2f", summary.Days[6].Pct)
	}
	if summary.Uptime7d != 75 {
		t.Fatalf("expected 7d avg 75%%, got %.2f", summary.Uptime7d)
	}
}

func seedUptimeBenchmarkStore(tb testing.TB, now time.Time) *Store {
	tb.Helper()
	st, err := Open(filepath.Join(tb.TempDir(), "ts.db"))
	if err != nil {
		tb.Fatalf("open ts store: %v", err)
	}

	nowTS := now.UTC().Unix()
	rawStart := nowTS - 2*3600
	rollupStart := rawStart - 7*86400

	tx, err := st.db.Begin()
	if err != nil {
		_ = st.Close()
		tb.Fatalf("begin tx: %v", err)
	}
	rawStmt, err := tx.Prepare(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 1, 1)
	`)
	if err != nil {
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare raw: %v", err)
	}
	rollupStmt, err := tx.Prepare(`
		INSERT INTO metric_points_5m(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 1, 1)
	`)
	if err != nil {
		_ = rawStmt.Close()
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare rollup: %v", err)
	}
	bucketStmt, err := tx.Prepare(`INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts) VALUES (?, ?)`)
	if err != nil {
		_ = rawStmt.Close()
		_ = rollupStmt.Close()
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare bucket: %v", err)
	}

	for n := 0; n < 20; n++ {
		nodeID := "node-" + string(rune('a'+n))
		for ts := rollupStart; ts < rawStart; ts += 300 {
			bucket := (ts / 300) * 300
			if _, err := rollupStmt.Exec(nodeID, bucket); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert rollup: %v", err)
			}
			if _, err := bucketStmt.Exec(nodeID, bucket); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert rollup bucket: %v", err)
			}
		}
		var lastBucket int64 = -1
		for ts := rawStart; ts <= nowTS; ts += 5 {
			if _, err := rawStmt.Exec(nodeID, ts); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert raw: %v", err)
			}
			if bucket := (ts / 300) * 300; bucket != lastBucket {
				lastBucket = bucket
				if _, err := bucketStmt.Exec(nodeID, bucket); err != nil {
					_ = rawStmt.Close()
					_ = rollupStmt.Close()
					_ = bucketStmt.Close()
					_ = tx.Rollback()
					_ = st.Close()
					tb.Fatalf("insert raw bucket: %v", err)
				}
			}
		}
	}
	_ = rawStmt.Close()
	_ = rollupStmt.Close()
	_ = bucketStmt.Close()
	if err := tx.Commit(); err != nil {
		_ = st.Close()
		tb.Fatalf("commit seed: %v", err)
	}
	return st
}

func BenchmarkQueryNodesUptimeAt(b *testing.B) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st := seedUptimeBenchmarkStore(b, now)
	defer st.Close()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res, err := st.QueryNodesUptimeAt(30, now)
		if err != nil {
			b.Fatalf("QueryNodesUptimeAt: %v", err)
		}
		if len(res) != 20 {
			b.Fatalf("expected 20 nodes, got %d", len(res))
		}
	}
}

func seedUptimeRaw24hBenchmarkStore(tb testing.TB, now time.Time) *Store {
	tb.Helper()
	st, err := Open(filepath.Join(tb.TempDir(), "ts.db"))
	if err != nil {
		tb.Fatalf("open ts store: %v", err)
	}

	nowTS := now.UTC().Unix()
	rawStart := nowTS - 24*3600
	rollupStart := rawStart - 6*86400

	tx, err := st.db.Begin()
	if err != nil {
		_ = st.Close()
		tb.Fatalf("begin tx: %v", err)
	}
	rawStmt, err := tx.Prepare(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 1, 1)
	`)
	if err != nil {
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare raw: %v", err)
	}
	rollupStmt, err := tx.Prepare(`
		INSERT INTO metric_points_5m(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 1, 1)
	`)
	if err != nil {
		_ = rawStmt.Close()
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare rollup: %v", err)
	}
	bucketStmt, err := tx.Prepare(`INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts) VALUES (?, ?)`)
	if err != nil {
		_ = rawStmt.Close()
		_ = rollupStmt.Close()
		_ = tx.Rollback()
		_ = st.Close()
		tb.Fatalf("prepare bucket: %v", err)
	}

	for n := 0; n < 20; n++ {
		nodeID := "node-" + string(rune('a'+n))
		for ts := rollupStart; ts < rawStart; ts += 300 {
			bucket := (ts / 300) * 300
			if _, err := rollupStmt.Exec(nodeID, bucket); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert rollup: %v", err)
			}
			if _, err := bucketStmt.Exec(nodeID, bucket); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert rollup bucket: %v", err)
			}
		}
		var lastBucket int64 = -1
		for ts := rawStart; ts <= nowTS; ts += 2 {
			if _, err := rawStmt.Exec(nodeID, ts); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = bucketStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert raw: %v", err)
			}
			if bucket := (ts / 300) * 300; bucket != lastBucket {
				lastBucket = bucket
				if _, err := bucketStmt.Exec(nodeID, bucket); err != nil {
					_ = rawStmt.Close()
					_ = rollupStmt.Close()
					_ = bucketStmt.Close()
					_ = tx.Rollback()
					_ = st.Close()
					tb.Fatalf("insert raw bucket: %v", err)
				}
			}
		}
	}
	_ = rawStmt.Close()
	_ = rollupStmt.Close()
	_ = bucketStmt.Close()
	if err := tx.Commit(); err != nil {
		_ = st.Close()
		tb.Fatalf("commit seed: %v", err)
	}
	return st
}

func BenchmarkQueryNodesUptimeAt7dRaw24h(b *testing.B) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st := seedUptimeRaw24hBenchmarkStore(b, now)
	defer st.Close()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res, err := st.QueryNodesUptimeAt(7, now)
		if err != nil {
			b.Fatalf("QueryNodesUptimeAt: %v", err)
		}
		if len(res) != 20 {
			b.Fatalf("expected 20 nodes, got %d", len(res))
		}
	}
}

func explainQueryPlan(t *testing.T, st *Store, query string, args ...any) string {
	t.Helper()
	rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN failed: %v", err)
	}
	defer rows.Close()

	var lines []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatalf("scan explain row: %v", err)
		}
		lines = append(lines, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("explain rows err: %v", err)
	}
	return strings.Join(lines, "\n")
}

func TestRollupTimestampIndexesAndQueryPlan(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}

	// Verify rollup and uptime bucket timestamp indexes exist on fresh initialization.
	for _, idxName := range []string{"idx_metric_points_5m_ts", "idx_metric_points_1h_ts", "idx_uptime_buckets_5m_ts"} {
		var found string
		err := st.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, idxName).Scan(&found)
		if err != nil || found != idxName {
			_ = st.Close()
			t.Fatalf("expected index %s in sqlite_master, err=%v", idxName, err)
		}
	}

	// Simulate an existing pre-upgrade database missing the timestamp indexes, then reopen.
	if _, err := st.db.Exec(`DROP INDEX idx_metric_points_5m_ts; DROP INDEX idx_metric_points_1h_ts; DROP INDEX idx_uptime_buckets_5m_ts;`); err != nil {
		_ = st.Close()
		t.Fatalf("drop indexes: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	st, err = Open(dbPath)
	if err != nil {
		t.Fatalf("reopen ts store: %v", err)
	}
	defer st.Close()

	for _, idxName := range []string{"idx_metric_points_5m_ts", "idx_metric_points_1h_ts", "idx_uptime_buckets_5m_ts"} {
		var found string
		err := st.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, idxName).Scan(&found)
		if err != nil || found != idxName {
			t.Fatalf("expected migrated index %s after reopen, err=%v", idxName, err)
		}
	}

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	fromTS := time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC).Unix()
	nowTS := now.Unix()

	bucketsPlan := explainQueryPlan(t, st, uptimeBucketsRangeQuery, fromTS, fromTS, nowTS)
	if !strings.Contains(bucketsPlan, "SEARCH uptime_buckets_5m USING COVERING INDEX idx_uptime_buckets_5m_ts") {
		t.Fatalf("expected covering index search on uptime_buckets_5m, got plan:\n%s", bucketsPlan)
	}
	if strings.Contains(bucketsPlan, "SCAN ") || strings.Contains(bucketsPlan, "TEMP B-TREE") {
		t.Fatalf("unexpected table scan or temporary B-tree on uptime_buckets_5m:\n%s", bucketsPlan)
	}

	rollupPlan := explainQueryPlan(t, st, `SELECT node_id, ts FROM metric_points_5m WHERE ts >= ? AND ts <= ? ORDER BY ts ASC`, fromTS, nowTS)
	if !strings.Contains(rollupPlan, "SEARCH metric_points_5m USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points_5m, got plan:\n%s", rollupPlan)
	}
	if strings.Contains(rollupPlan, "SCAN metric_points_5m") {
		t.Fatalf("unexpected full table scan on metric_points_5m:\n%s", rollupPlan)
	}

	rawPlan := explainQueryPlan(t, st, `SELECT node_id, ts FROM metric_points WHERE ts >= ? AND ts <= ? ORDER BY ts ASC`, fromTS, nowTS)
	if !strings.Contains(rawPlan, "SEARCH metric_points USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points, got plan:\n%s", rawPlan)
	}
	if strings.Contains(rawPlan, "SCAN metric_points") {
		t.Fatalf("unexpected full table scan on metric_points:\n%s", rawPlan)
	}

	overlapPlan := explainQueryPlan(t, st, referenceUptimeOverlapQuery, fromTS, fromTS, nowTS, fromTS, nowTS)
	if !strings.Contains(overlapPlan, "SEARCH metric_points_5m USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points_5m in overlap query, got plan:\n%s", overlapPlan)
	}
	if strings.Contains(overlapPlan, "SCAN metric_points_5m") {
		t.Fatalf("unexpected full table scan on metric_points_5m in overlap query:\n%s", overlapPlan)
	}
}

const referenceUptimeOverlapQuery = `
	SELECT node_id,
	       CAST((ts - ?) / 86400 AS INTEGER) AS day_idx,
	       COUNT(DISTINCT CAST(ts / 300 AS INTEGER)) AS buckets
	FROM (
		SELECT node_id, ts FROM metric_points WHERE ts >= ? AND ts <= ?
		UNION ALL
		SELECT node_id, ts FROM metric_points_5m WHERE ts >= ? AND ts <= ?
	)
	GROUP BY node_id, day_idx
`

// referenceQueryNodesUptimeAt mirrors the original single-query UNION ALL implementation
// so parity tests can verify exact equivalence across all dataset shapes.
func referenceQueryNodesUptimeAt(t *testing.T, st *Store, days int, now time.Time) map[string]protocol.NodeUptimeSummary {
	t.Helper()
	if days <= 0 {
		days = 30
	}
	if days > 90 {
		days = 90
	}
	nowUTC := now.UTC()
	todayStart := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	fromTime := todayStart.AddDate(0, 0, -(days - 1))
	fromTS := fromTime.Unix()
	nowTS := nowUTC.Unix()

	rows, err := st.db.Query(referenceUptimeOverlapQuery, fromTS, fromTS, nowTS, fromTS, nowTS)
	if err != nil {
		t.Fatalf("reference query: %v", err)
	}
	defer rows.Close()

	byNode := make(map[string]map[int]int)
	for rows.Next() {
		var nid string
		var dayIdx, buckets int
		if err := rows.Scan(&nid, &dayIdx, &buckets); err != nil {
			t.Fatalf("reference scan: %v", err)
		}
		if dayIdx < 0 || dayIdx >= days {
			continue
		}
		m := byNode[nid]
		if m == nil {
			m = make(map[int]int)
			byNode[nid] = m
		}
		m[dayIdx] = buckets
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("reference rows err: %v", err)
	}

	elapsedTodayBuckets := int((nowTS-todayStart.Unix())/300) + 1
	if elapsedTodayBuckets < 1 {
		elapsedTodayBuckets = 1
	}
	if elapsedTodayBuckets > 288 {
		elapsedTodayBuckets = 288
	}

	out := make(map[string]protocol.NodeUptimeSummary, len(byNode))
	for nid, dm := range byNode {
		dayList := make([]protocol.UptimeDayBucket, days)
		var sum30, cnt30 float64
		var sum7, cnt7 float64
		for i := 0; i < days; i++ {
			d := fromTime.AddDate(0, 0, i)
			buckets := dm[i]
			denom := 288
			if i == days-1 {
				denom = elapsedTodayBuckets
			}
			pct := -1.0
			if buckets > 0 {
				raw := (float64(buckets) / float64(denom)) * 100.0
				if raw > 100.0 {
					raw = 100.0
				}
				pct = math.Round(raw*100) / 100
				sum30 += pct
				cnt30++
				if i >= days-7 {
					sum7 += pct
					cnt7++
				}
			}
			dayList[i] = protocol.UptimeDayBucket{
				Date:    d.Format("2006-01-02"),
				Pct:     pct,
				Samples: buckets,
			}
		}
		u30 := 0.0
		if cnt30 > 0 {
			u30 = math.Round((sum30/cnt30)*100) / 100
		}
		u7 := 0.0
		if cnt7 > 0 {
			u7 = math.Round((sum7/cnt7)*100) / 100
		}
		out[nid] = protocol.NodeUptimeSummary{
			NodeID:    nid,
			Uptime7d:  u7,
			Uptime30d: u30,
			Days:      dayList,
		}
	}
	return out
}

func insertRawPoint(t *testing.T, st *Store, nodeID string, ts int64) {
	t.Helper()
	st.EnqueueMetric(MetricRow{
		NodeID:      nodeID,
		TS:          ts,
		CPU:         10,
		RAMUsed:     100,
		DiskUsed:    100,
		NetInBps:    10,
		NetOutBps:   10,
		NetTotalIn:  10,
		NetTotalOut: 10,
		Load1:       0.5,
		Uptime:      100,
	})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush raw point: %v", err)
	}
}

func insertRollupPoint(t *testing.T, st *Store, nodeID string, ts int64) {
	t.Helper()
	if _, err := st.db.Exec(`
		INSERT OR REPLACE INTO metric_points_5m(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
	`, nodeID, ts); err != nil {
		t.Fatalf("insert rollup point: %v", err)
	}
	if _, err := st.db.Exec(`
		INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts) VALUES (?, ?)
	`, nodeID, floorBucket300(ts)); err != nil {
		t.Fatalf("insert rollup uptime bucket: %v", err)
	}
}

func TestQueryNodesUptimeAtParity(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 17, 45, 0, time.UTC)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).Unix()
	dayMinus1 := todayStart - 86400
	dayMinus3 := todayStart - 3*86400
	dayMinus10 := todayStart - 10*86400

	cases := []struct {
		name string
		seed func(t *testing.T, st *Store)
	}{
		{
			name: "empty",
			seed: func(t *testing.T, st *Store) {},
		},
		{
			name: "raw-only",
			seed: func(t *testing.T, st *Store) {
				// Multiple raw points inside the same 5m buckets across two nodes.
				for _, offset := range []int64{0, 15, 299, 300, 310, 900} {
					insertRawPoint(t, st, "node-a", todayStart+offset)
				}
				for _, offset := range []int64{0, 600, 1200} {
					insertRawPoint(t, st, "node-b", dayMinus1+offset)
				}
			},
		},
		{
			name: "rollup-only",
			seed: func(t *testing.T, st *Store) {
				for _, offset := range []int64{0, 300, 600, 610, 1500} {
					insertRollupPoint(t, st, "node-a", dayMinus3+offset)
				}
				insertRollupPoint(t, st, "node-b", dayMinus10+300)
			},
		},
		{
			name: "disjoint-raw-and-rollup-same-and-different-days",
			seed: func(t *testing.T, st *Store) {
				// Rollups up to todayStart + 600; raw starts at todayStart + 1200 (disjoint on same UTC day!).
				for _, offset := range []int64{0, 300, 600} {
					insertRollupPoint(t, st, "node-a", dayMinus3+offset)
					insertRollupPoint(t, st, "node-a", todayStart+offset)
				}
				for _, offset := range []int64{1200, 1210, 1500, 1800} {
					insertRawPoint(t, st, "node-a", todayStart+offset)
				}
				insertRollupPoint(t, st, "node-b", dayMinus1+300)
				insertRawPoint(t, st, "node-b", todayStart+1500)
			},
		},
		{
			name: "overlapping-raw-and-rollup",
			seed: func(t *testing.T, st *Store) {
				// Pure rollup before overlap: dayMinus10 and dayMinus3
				insertRollupPoint(t, st, "node-a", dayMinus10+300)
				insertRollupPoint(t, st, "node-a", dayMinus3+600)
				// Overlap window: dayMinus1 buckets 0, 300, 600 in both tables
				insertRollupPoint(t, st, "node-a", dayMinus1+0)
				insertRollupPoint(t, st, "node-a", dayMinus1+300)
				insertRollupPoint(t, st, "node-a", dayMinus1+600)
				insertRawPoint(t, st, "node-a", dayMinus1+10)
				insertRawPoint(t, st, "node-a", dayMinus1+305)
				insertRawPoint(t, st, "node-a", dayMinus1+900)
				// Pure raw after overlap: today
				insertRawPoint(t, st, "node-a", todayStart+300)
				insertRawPoint(t, st, "node-a", todayStart+315)
				insertRawPoint(t, st, "node-a", todayStart+600)
				// Node-b only in overlap + pure rollup
				insertRollupPoint(t, st, "node-b", dayMinus3+300)
				insertRollupPoint(t, st, "node-b", dayMinus1+300)
				insertRawPoint(t, st, "node-b", dayMinus1+320)
			},
		},
	}

	daysToTest := []int{-5, 0, 1, 7, 30, 90, 120}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
			if err != nil {
				t.Fatalf("open ts store: %v", err)
			}
			defer st.Close()
			tc.seed(t, st)

			for _, days := range daysToTest {
				got, err := st.QueryNodesUptimeAt(days, now)
				if err != nil {
					t.Fatalf("QueryNodesUptimeAt(days=%d): %v", days, err)
				}
				want := referenceQueryNodesUptimeAt(t, st, days, now)
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("parity mismatch for %s days=%d:\ngot:  %+v\nwant: %+v", tc.name, days, got, want)
				}
			}
		})
	}
}

func TestQueryNodesUptimeAtDoesNotScanMetricPoints(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).Unix()

	// Verify EXPLAIN QUERY PLAN never references metric_points.
	plan := explainQueryPlan(t, st, uptimeBucketsRangeQuery, todayStart-6*86400, todayStart-6*86400, now.Unix())
	if strings.Contains(plan, "metric_points") {
		t.Fatalf("uptime query plan must not reference metric_points:\n%s", plan)
	}
	if !strings.Contains(plan, "SEARCH uptime_buckets_5m USING COVERING INDEX idx_uptime_buckets_5m_ts") {
		t.Fatalf("expected covering index search on uptime_buckets_5m, got:\n%s", plan)
	}

	// Insert a normal point via writeBatch (populates both metric_points and uptime_buckets_5m).
	st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: todayStart + 300, CPU: 10})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	// Insert a raw-only point directly into metric_points (bypassing uptime_buckets_5m).
	if _, err := st.db.Exec(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES ('node-raw-only', ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
	`, todayStart+600); err != nil {
		t.Fatalf("direct insert metric_points: %v", err)
	}

	res, err := st.QueryNodesUptimeAt(7, now)
	if err != nil {
		t.Fatalf("QueryNodesUptimeAt: %v", err)
	}
	if _, ok := res["node-a"]; !ok {
		t.Fatalf("expected node-a from uptime_buckets_5m")
	}
	if _, ok := res["node-raw-only"]; ok {
		t.Fatalf("QueryNodesUptimeAt must not scan metric_points; unexpectedly saw node-raw-only")
	}
}

func TestMigrateNodeHistoryCopiesUptimeBuckets(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).Unix()
	for _, off := range []int64{0, 300, 600, 900} {
		st.EnqueueMetric(MetricRow{NodeID: "src-node", TS: todayStart + off, CPU: 15})
	}
	// Overlapping bucket already present on dst-node to ensure INSERT OR IGNORE works.
	st.EnqueueMetric(MetricRow{NodeID: "dst-node", TS: todayStart + 300, CPU: 20})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	if err := st.MigrateNodeHistory("src-node", "dst-node"); err != nil {
		t.Fatalf("MigrateNodeHistory: %v", err)
	}

	res, err := st.QueryNodesUptimeAt(7, now)
	if err != nil {
		t.Fatalf("QueryNodesUptimeAt: %v", err)
	}
	srcDays := res["src-node"].Days
	dstDays := res["dst-node"].Days
	if len(dstDays) != 7 || dstDays[6].Samples != 4 {
		t.Fatalf("expected dst-node to have 4 migrated uptime buckets today, got %+v", dstDays)
	}
	if !reflect.DeepEqual(srcDays, dstDays) {
		t.Fatalf("expected migrated dst-node uptime days to match src-node:\ndst: %+v\nsrc: %+v", dstDays, srcDays)
	}
}

func TestPruneRemovesExpiredUptimeBuckets(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	now := time.Now().UTC().Unix()
	expiredTS := now - 100*86400
	recentTS := now - 2*86400

	st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: expiredTS, CPU: 10})
	st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: recentTS, CPU: 10})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	if err := st.Prune(90*24*time.Hour, 14*24*time.Hour); err != nil {
		t.Fatalf("Prune: %v", err)
	}

	var count int
	var remainingBucket int64
	if err := st.db.QueryRow(`SELECT COUNT(*), COALESCE(MIN(bucket_ts), 0) FROM uptime_buckets_5m WHERE node_id = 'node-a'`).Scan(&count, &remainingBucket); err != nil {
		t.Fatalf("query uptime_buckets_5m: %v", err)
	}
	if count != 1 || remainingBucket != floorBucket300(recentTS) {
		t.Fatalf("expected only recent bucket %d to remain (count=1), got count=%d bucket=%d", floorBucket300(recentTS), count, remainingBucket)
	}
}

func TestUptimeBucketsUpgradeBackfillOnce(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ts.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).Unix()
	dayMinus2 := todayStart - 2*86400

	// Simulate a pre-upgrade DB: rows exist in metric_points and metric_points_5m,
	// while uptime_buckets_5m and ts_meta do not exist yet.
	if _, err := st.db.Exec(`DROP TABLE uptime_buckets_5m; DROP TABLE ts_meta;`); err != nil {
		_ = st.Close()
		t.Fatalf("drop tables: %v", err)
	}
	for _, ts := range []int64{todayStart + 10, todayStart + 250, todayStart + 305} {
		if _, err := st.db.Exec(`
			INSERT INTO metric_points(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES ('node-a', ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
		`, ts); err != nil {
			_ = st.Close()
			t.Fatalf("seed raw: %v", err)
		}
	}
	for _, ts := range []int64{dayMinus2, dayMinus2 + 300} {
		if _, err := st.db.Exec(`
			INSERT INTO metric_points_5m(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES ('node-a', ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
		`, ts); err != nil {
			_ = st.Close()
			t.Fatalf("seed rollup: %v", err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close pre-upgrade db: %v", err)
	}

	// First reopen: should backfill uptime_buckets_5m once and persist completion marker.
	st, err = Open(dbPath)
	if err != nil {
		t.Fatalf("reopen upgraded db: %v", err)
	}
	got, err := st.QueryNodesUptimeAt(7, now)
	if err != nil {
		_ = st.Close()
		t.Fatalf("QueryNodesUptimeAt after upgrade: %v", err)
	}
	want := referenceQueryNodesUptimeAt(t, st, 7, now)
	if !reflect.DeepEqual(got, want) {
		_ = st.Close()
		t.Fatalf("backfill parity mismatch:\ngot:  %+v\nwant: %+v", got, want)
	}

	// Insert a raw-only point directly into metric_points (without touching uptime_buckets_5m),
	// then close and reopen to verify migrate() skips re-scanning metric_points.
	if _, err := st.db.Exec(`
		INSERT INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES ('node-after-marker', ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
	`, todayStart+900); err != nil {
		_ = st.Close()
		t.Fatalf("insert post-upgrade raw point: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("close upgraded db: %v", err)
	}

	st, err = Open(dbPath)
	if err != nil {
		t.Fatalf("reopen already-migrated db: %v", err)
	}
	defer st.Close()

	var afterCount int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM uptime_buckets_5m WHERE node_id = 'node-after-marker'`).Scan(&afterCount); err != nil {
		t.Fatalf("query post-marker bucket count: %v", err)
	}
	if afterCount != 0 {
		t.Fatalf("expected migrate() to skip re-scanning metric_points once backfilled, got %d rows", afterCount)
	}
}

func TestWriteBatchUptimeBucketDeduplication(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	base := int64(1_700_000_100) // aligned to 300s
	// Multiple samples in the same 5m bucket within one flush.
	for _, off := range []int64{0, 2, 4, 6, 299} {
		st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: base + off, CPU: 10})
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("flush 1: %v", err)
	}
	// Second flush in the exact same 5m bucket (should hit in-memory dedup).
	st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: base + 120, CPU: 12})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush 2: %v", err)
	}
	// Third flush in the next 5m bucket.
	st.EnqueueMetric(MetricRow{NodeID: "node-a", TS: base + 300, CPU: 14})
	if err := st.Flush(); err != nil {
		t.Fatalf("flush 3: %v", err)
	}

	var cnt int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM uptime_buckets_5m WHERE node_id = 'node-a'`).Scan(&cnt); err != nil {
		t.Fatalf("count buckets: %v", err)
	}
	if cnt != 2 {
		t.Fatalf("expected exactly 2 distinct 5m buckets, got %d", cnt)
	}
}


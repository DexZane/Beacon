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

	for n := 0; n < 20; n++ {
		nodeID := "node-" + string(rune('a'+n))
		for ts := rollupStart; ts < rawStart; ts += 300 {
			bucket := (ts / 300) * 300
			if _, err := rollupStmt.Exec(nodeID, bucket); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert rollup: %v", err)
			}
		}
		for ts := rawStart; ts <= nowTS; ts += 5 {
			if _, err := rawStmt.Exec(nodeID, ts); err != nil {
				_ = rawStmt.Close()
				_ = rollupStmt.Close()
				_ = tx.Rollback()
				_ = st.Close()
				tb.Fatalf("insert raw: %v", err)
			}
		}
	}
	_ = rawStmt.Close()
	_ = rollupStmt.Close()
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

	// Verify both rollup timestamp indexes exist on fresh initialization.
	for _, idxName := range []string{"idx_metric_points_5m_ts", "idx_metric_points_1h_ts"} {
		var found string
		err := st.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, idxName).Scan(&found)
		if err != nil || found != idxName {
			_ = st.Close()
			t.Fatalf("expected index %s in sqlite_master, err=%v", idxName, err)
		}
	}

	// Simulate an existing pre-upgrade database missing the rollup timestamp indexes, then reopen.
	if _, err := st.db.Exec(`DROP INDEX idx_metric_points_5m_ts; DROP INDEX idx_metric_points_1h_ts;`); err != nil {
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

	for _, idxName := range []string{"idx_metric_points_5m_ts", "idx_metric_points_1h_ts"} {
		var found string
		err := st.db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, idxName).Scan(&found)
		if err != nil || found != idxName {
			t.Fatalf("expected migrated index %s after reopen, err=%v", idxName, err)
		}
	}

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	fromTS := time.Date(2026, 11, 9, 0, 0, 0, 0, time.UTC).Unix()
	nowTS := now.Unix()

	rollupPlan := explainQueryPlan(t, st, uptimeRollupRangeQuery, fromTS, nowTS)
	if !strings.Contains(rollupPlan, "SEARCH metric_points_5m USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points_5m, got plan:\n%s", rollupPlan)
	}
	if strings.Contains(rollupPlan, "SCAN metric_points_5m") {
		t.Fatalf("unexpected full table scan on metric_points_5m:\n%s", rollupPlan)
	}

	rawPlan := explainQueryPlan(t, st, uptimeRawRangeQuery, fromTS, nowTS)
	if !strings.Contains(rawPlan, "SEARCH metric_points USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points, got plan:\n%s", rawPlan)
	}
	if strings.Contains(rawPlan, "SCAN metric_points") {
		t.Fatalf("unexpected full table scan on metric_points:\n%s", rawPlan)
	}

	overlapPlan := explainQueryPlan(t, st, uptimeOverlapRangeQuery, fromTS, fromTS, nowTS, fromTS, nowTS)
	if !strings.Contains(overlapPlan, "SEARCH metric_points_5m USING COVERING INDEX") {
		t.Fatalf("expected covering index search on metric_points_5m in overlap query, got plan:\n%s", overlapPlan)
	}
	if strings.Contains(overlapPlan, "SCAN metric_points_5m") {
		t.Fatalf("unexpected full table scan on metric_points_5m in overlap query:\n%s", overlapPlan)
	}
}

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

	rows, err := st.db.Query(uptimeOverlapRangeQuery, fromTS, fromTS, nowTS, fromTS, nowTS)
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
	if _, err := st.db.Exec(`
		INSERT OR REPLACE INTO metric_points(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, 10, 100, 100, 10, 10, 10, 10, 0.5, 100, 0, 0)
	`, nodeID, ts); err != nil {
		t.Fatalf("insert raw point: %v", err)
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


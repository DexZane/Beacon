package ts

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"beacon/internal/protocol"
)

// BenchmarkProbeWorkload1M seeds the 1,051,200-row 30s-interval workload:
//   - 20 tasks on node-0 over 7d (403,200 rows)
//   - 25 nodes on task-matrix-7d over 7d (504,000 rows)
//   - 50 nodes on task-matrix-24h over 24h (144,000 rows)
//
// Run with: go test -v -run=^$ -bench=BenchmarkProbeWorkload1M -benchmem ./internal/store/ts
func BenchmarkProbeWorkload1M(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "bench_ts.db"))
	if err != nil {
		b.Fatalf("open ts.db: %v", err)
	}
	defer st.Close()

	const (
		intervalSec = int64(30)
		daySec      = int64(86400)
		weekSec     = 7 * daySec
	)
	toTS := int64(1_700_604_800)
	from7d := toTS - weekSec + intervalSec
	from24h := toTS - daySec + intervalSec

	// Seed 1,051,200 rows in a single transaction for fast setup
	tx, err := st.db.Begin()
	if err != nil {
		b.Fatalf("begin tx: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
	if err != nil {
		b.Fatalf("prepare: %v", err)
	}

	taskIDs20 := make([]string, 20)
	for t := 0; t < 20; t++ {
		tid := fmt.Sprintf("task-%02d", t)
		taskIDs20[t] = tid
		for ts := from7d; ts <= toTS; ts += intervalSec {
			lat := 15.0 + float64((ts/intervalSec+int64(t))%40)*0.5
			if (ts/intervalSec+int64(t))%50 == 0 {
				lat = -1
			}
			if _, err := stmt.Exec("node-00", tid, ts, lat); err != nil {
				b.Fatalf("seed 20x7d: %v", err)
			}
		}
	}
	nodes25 := make([]string, 25)
	for n := 0; n < 25; n++ {
		nid := fmt.Sprintf("m7d-node-%02d", n)
		nodes25[n] = nid
		for ts := from7d; ts <= toTS; ts += intervalSec {
			lat := 18.0 + float64((ts/intervalSec+int64(n))%50)*0.4
			if (ts/intervalSec+int64(n))%40 == 0 {
				lat = -1
			}
			if _, err := stmt.Exec(nid, "task-matrix-7d", ts, lat); err != nil {
				b.Fatalf("seed 25x7d: %v", err)
			}
		}
	}
	nodes50 := make([]string, 50)
	for n := 0; n < 50; n++ {
		nid := fmt.Sprintf("m24h-node-%02d", n)
		nodes50[n] = nid
		for ts := from24h; ts <= toTS; ts += intervalSec {
			lat := 12.0 + float64((ts/intervalSec+int64(n))%30)*0.5
			if (ts/intervalSec+int64(n))%45 == 0 {
				lat = -1
			}
			if _, err := stmt.Exec(nid, "task-matrix-24h", ts, lat); err != nil {
				b.Fatalf("seed 50x24h: %v", err)
			}
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit seed: %v", err)
	}

	var totalRows int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM probe_points`).Scan(&totalRows); err != nil {
		b.Fatalf("count rows: %v", err)
	}
	rollupStart := time.Now()
	if err := st.RollupProbesBefore(toTS + rollup1hBucketSec); err != nil {
		b.Fatalf("RollupProbesBefore: %v", err)
	}
	var rows5m, rows1h int
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM probe_points_5m`).Scan(&rows5m)
	_ = st.db.QueryRow(`SELECT COUNT(*) FROM probe_points_1h`).Scan(&rows1h)
	b.Logf("seeded probe_points rows=%d rolled_up 5m=%d 1h=%d in %v", totalRows, rows5m, rows1h, time.Since(rollupStart))

	measureOnce := func(name string, fn func() (int, error)) {
		runtime.GC()
		var m1, m2 runtime.MemStats
		runtime.ReadMemStats(&m1)
		start := time.Now()
		jsonBytes, err := fn()
		dur := time.Since(start)
		runtime.ReadMemStats(&m2)
		if err != nil {
			b.Fatalf("%s: %v", name, err)
		}
		allocMB := float64(m2.TotalAlloc-m1.TotalAlloc) / (1024 * 1024)
		b.Logf("%-28s wall=%8.2fms alloc=%6.2fMB json=%7.2fKB", name, float64(dur.Microseconds())/1000.0, allocMB, float64(jsonBytes)/1024.0)
	}

	// Baseline (pre-optimization) comparison on the same seeded DB:
	measureOnce("BASELINE node-probes 20x24h", func() (int, error) {
		series := make([]protocol.ProbeSeries, 0, len(taskIDs20))
		for _, tid := range taskIDs20 {
			pts, avg, loss, err := st.QueryProbes("node-00", tid, from24h, toTS)
			if err != nil {
				return 0, err
			}
			series = append(series, protocol.ProbeSeries{
				TaskID: tid, Name: tid, Kind: "tcp", AvgMs: avg, LossPct: loss, Points: pts,
			})
		}
		raw, err := json.Marshal(series)
		return len(raw), err
	})
	measureOnce("BASELINE node-probes 20x7d", func() (int, error) {
		series := make([]protocol.ProbeSeries, 0, len(taskIDs20))
		for _, tid := range taskIDs20 {
			pts, avg, loss, err := st.QueryProbes("node-00", tid, from7d, toTS)
			if err != nil {
				return 0, err
			}
			series = append(series, protocol.ProbeSeries{
				TaskID: tid, Name: tid, Kind: "tcp", AvgMs: avg, LossPct: loss, Points: pts,
			})
		}
		raw, err := json.Marshal(series)
		return len(raw), err
	})

	// Single-shot report matching investigation workload metrics
	measureOnce("node-probes 20 tasks x 24h", func() (int, error) {
		res, err := st.QueryNodeProbes("node-00", taskIDs20, from24h, toTS, 0)
		if err != nil {
			return 0, err
		}
		series := make([]protocol.ProbeSeries, 0, len(taskIDs20))
		for _, tid := range taskIDs20 {
			s := res[tid]
			series = append(series, protocol.ProbeSeries{
				TaskID: tid, Name: tid, Kind: "tcp", AvgMs: s.AvgMs, LossPct: s.LossPct, Points: s.Points,
			})
		}
		raw, err := json.Marshal(series)
		return len(raw), err
	})

	measureOnce("node-probes 20 tasks x 7d", func() (int, error) {
		res, err := st.QueryNodeProbes("node-00", taskIDs20, from7d, toTS, 0)
		if err != nil {
			return 0, err
		}
		series := make([]protocol.ProbeSeries, 0, len(taskIDs20))
		for _, tid := range taskIDs20 {
			s := res[tid]
			series = append(series, protocol.ProbeSeries{
				TaskID: tid, Name: tid, Kind: "tcp", AvgMs: s.AvgMs, LossPct: s.LossPct, Points: s.Points,
			})
		}
		raw, err := json.Marshal(series)
		return len(raw), err
	})

	measureOnce("matrix 50 nodes x 24h JSON", func() (int, error) {
		res, err := st.QueryProbeTaskStatsWithOptions("task-matrix-24h", from24h, toTS, ProbeTaskStatsOptions{NodeIDs: nodes50, StepSec: 0, IncludePoints: true})
		if err != nil {
			return 0, err
		}
		items := make([]protocol.ProbeMatrixItem, 0, len(res))
		for nid, s := range res {
			items = append(items, protocol.ProbeMatrixItem{
				NodeID: nid, NodeName: nid, Group: "prod", Status: "online",
				AvgMs: s.AvgMs, P95Ms: s.P95Ms, P99Ms: s.P99Ms, JitterMs: s.JitterMs, LossPct: s.LossPct, SampleCount: s.SampleCount, Points: s.Points,
			})
		}
		raw, err := json.Marshal(items)
		return len(raw), err
	})

	measureOnce("matrix 25 nodes x 7d JSON", func() (int, error) {
		res, err := st.QueryProbeTaskStatsWithOptions("task-matrix-7d", from7d, toTS, ProbeTaskStatsOptions{NodeIDs: nodes25, StepSec: 0, IncludePoints: true})
		if err != nil {
			return 0, err
		}
		items := make([]protocol.ProbeMatrixItem, 0, len(res))
		for nid, s := range res {
			items = append(items, protocol.ProbeMatrixItem{
				NodeID: nid, NodeName: nid, Group: "prod", Status: "online",
				AvgMs: s.AvgMs, P95Ms: s.P95Ms, P99Ms: s.P99Ms, JitterMs: s.JitterMs, LossPct: s.LossPct, SampleCount: s.SampleCount, Points: s.Points,
			})
		}
		raw, err := json.Marshal(items)
		return len(raw), err
	})

	measureOnce("matrix 25 nodes x 7d CSV", func() (int, error) {
		res, err := st.QueryProbeTaskStatsWithOptions("task-matrix-7d", from7d, toTS, ProbeTaskStatsOptions{NodeIDs: nodes25, StepSec: 0, IncludePoints: false})
		if err != nil {
			return 0, err
		}
		for nid, s := range res {
			if s.Points != nil {
				return 0, fmt.Errorf("expected nil Points for %s in CSV mode", nid)
			}
		}
		return 0, nil
	})

	b.ResetTimer()
	b.Run("NodeProbes_20x24h", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := st.QueryNodeProbes("node-00", taskIDs20, from24h, toTS, 0); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("NodeProbes_20x7d", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := st.QueryNodeProbes("node-00", taskIDs20, from7d, toTS, 0); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Matrix_50x24h_JSON", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := st.QueryProbeTaskStatsWithOptions("task-matrix-24h", from24h, toTS, ProbeTaskStatsOptions{NodeIDs: nodes50, StepSec: 0, IncludePoints: true}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Matrix_25x7d_JSON", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := st.QueryProbeTaskStatsWithOptions("task-matrix-7d", from7d, toTS, ProbeTaskStatsOptions{NodeIDs: nodes25, StepSec: 0, IncludePoints: true}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Matrix_25x7d_CSV", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if _, err := st.QueryProbeTaskStatsWithOptions("task-matrix-7d", from7d, toTS, ProbeTaskStatsOptions{NodeIDs: nodes25, StepSec: 0, IncludePoints: false}); err != nil {
				b.Fatal(err)
			}
		}
	})
}

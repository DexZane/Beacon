package ts

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestStoreLowMemoryOptionsAndStats(t *testing.T) {
	dir := t.TempDir()
	s, err := OpenWithOptions(filepath.Join(dir, "ts.db"), Options{LowMemory: true})
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer s.Close()

	if err := s.Ping(); err != nil {
		t.Fatalf("ping failed: %v", err)
	}
	now := time.Now().Unix()
	s.EnqueueMetric(MetricRow{
		NodeID:    "node-1",
		TS:        now,
		CPU:       22.5,
		RAMUsed:   512 << 20,
		DiskUsed:  10 << 30,
		NetInBps:  1024,
		NetOutBps: 2048,
	})

	if got := s.BufferLen(); got != 1 {
		t.Fatalf("expected buffer len 1 before flush, got %d", got)
	}
	s.Flush()
	if got := s.BufferLen(); got != 0 {
		t.Fatalf("expected buffer len 0 after flush, got %d", got)
	}
	if size := s.DBSizeBytes(); size <= 0 {
		t.Fatalf("expected positive DB size, got %d", size)
	}
	s.Prune(24*time.Hour, 24*time.Hour)
}

func BenchmarkQueryMetrics(b *testing.B) {
	dir := b.TempDir()
	s, err := Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("open ts: %v", err)
	}
	defer s.Close()

	const (
		nodeID    = "bench-node"
		memTotal  = int64(4 << 30)
		diskTotal = int64(100 << 30)
		daySec    = int64(86400)
	)
	toTS := int64(1_700_000_000)
	toTS = (toTS / 3600) * 3600

	// Seed a single-node 90-day 3-tier dataset:
	//   - metric_points:    77,760 rows (last 24h at 2s = 43,200 + prior 6d at 15s = 34,560)
	//   - metric_points_5m:  6,624 rows (days 7..30 at 300s)
	//   - metric_points_1h:  1,440 rows (days 30..90 at 3600s)
	tx, err := s.db.Begin()
	if err != nil {
		b.Fatalf("begin tx: %v", err)
	}
	seedTable := func(table string, startTS, endTS, interval int64) {
		stmt, err := tx.Prepare(`
			INSERT INTO ` + table + `(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			b.Fatalf("prepare %s: %v", table, err)
		}
		defer stmt.Close()
		for ts := startTS; ts < endTS; ts += interval {
			i := (ts - startTS) / interval
			if _, err := stmt.Exec(
				nodeID, ts,
				float64(10+(i%80)),
				int64(1<<30)+int64(i%500)*(1<<20),
				int64(20<<30)+int64(i%100)*(1<<20),
				int64(1000+(i%500)*10),
				int64(500+(i%300)*10),
				int64(100000+i*100),
				int64(50000+i*50),
				0.2+float64(i%20)*0.1,
				int64(100000+i),
				int(20+(i%50)),
				int(5+(i%15)),
			); err != nil {
				b.Fatalf("insert %s: %v", table, err)
			}
		}
	}
	seedTable("metric_points", toTS-daySec, toTS, 2)
	seedTable("metric_points", toTS-7*daySec, toTS-daySec, 15)
	seedTable("metric_points_5m", toTS-30*daySec, toTS-7*daySec, 300)
	seedTable("metric_points_1h", toTS-90*daySec, toTS-30*daySec, 3600)
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit seed: %v", err)
	}

	cases := []struct {
		name    string
		spanSec int64
		stepSec int64
	}{
		{name: "1h_step0", spanSec: 3600, stepSec: 0},
		{name: "24h_step0", spanSec: daySec, stepSec: 0},
		{name: "24h_step1", spanSec: daySec, stepSec: 1},
		{name: "7d_step0", spanSec: 7 * daySec, stepSec: 0},
		{name: "30d_step0", spanSec: 30 * daySec, stepSec: 0},
		{name: "90d_step0", spanSec: 90 * daySec, stepSec: 0},
	}

	for _, tc := range cases {
		fromTS := toTS - tc.spanSec
		b.Run(tc.name, func(b *testing.B) {
			var lastPoints int
			var lastJSONBytes int
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				pts, err := s.QueryMetrics(nodeID, memTotal, diskTotal, fromTS, toTS, tc.stepSec)
				if err != nil || len(pts) == 0 {
					b.Fatalf("query metrics failed: len=%d err=%v", len(pts), err)
				}
				raw, err := json.Marshal(pts)
				if err != nil {
					b.Fatalf("marshal metrics: %v", err)
				}
				lastPoints = len(pts)
				lastJSONBytes = len(raw)
			}
			b.ReportMetric(float64(lastPoints), "points/op")
			b.ReportMetric(float64(lastJSONBytes), "json_bytes/op")
		})
	}
}

func BenchmarkQueryRecentProbeStats(b *testing.B) {
	dir := b.TempDir()
	s, err := Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("open ts: %v", err)
	}
	defer s.Close()

	const (
		numNodes   = 50
		numProbes  = 20
		numSamples = 18 // 180s window at 10s interval => 50 * 20 * 18 = 18,000 rows
		interval   = 10
	)
	sinceTS := int64(1_700_000_000)

	for n := 0; n < numNodes; n++ {
		nodeID := fmt.Sprintf("node-%02d", n)
		for p := 0; p < numProbes; p++ {
			taskID := fmt.Sprintf("probe-%02d", p)
			for i := 0; i < numSamples; i++ {
				lat := float64(10 + (n+p+i)%40)
				if (n+p+i)%15 == 0 {
					lat = -1 // simulate packet loss
				}
				s.EnqueueProbe(ProbeRow{
					NodeID:    nodeID,
					TaskID:    taskID,
					TS:        sinceTS + int64(i*interval),
					LatencyMs: lat,
				})
			}
		}
	}
	if err := s.Flush(); err != nil {
		b.Fatalf("flush probe points: %v", err)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		byNode, byTask, err := s.QueryRecentProbeStats(sinceTS)
		if err != nil {
			b.Fatalf("QueryRecentProbeStats: %v", err)
		}
		if len(byNode) != numNodes || len(byTask) != numNodes*numProbes {
			b.Fatalf("unexpected result sizes: nodes=%d tasks=%d", len(byNode), len(byTask))
		}
	}
}

func runConcurrentFlushHarness(b *testing.B, s *Store, liveBaseTS int64, fn func() error) (maxFlush, avgFlush time.Duration, flushes int64) {
	b.Helper()
	var stopFlush atomic.Bool
	var maxFlushNs atomic.Int64
	var sumFlushNs atomic.Int64
	var flushCount atomic.Int64
	var flushErr atomic.Value
	done := make(chan struct{})
	go func() {
		defer close(done)
		seq := int64(0)
		for !stopFlush.Load() {
			seq++
			batch := make([]MetricRow, 10)
			for i := range batch {
				batch[i] = MetricRow{
					NodeID: fmt.Sprintf("live-%02d", i),
					TS:     liveBaseTS + seq,
					CPU:    25.0,
				}
			}
			s.EnqueueMetrics(batch)
			start := time.Now()
			if err := s.Flush(); err != nil {
				flushErr.Store(err)
				return
			}
			d := time.Since(start).Nanoseconds()
			sumFlushNs.Add(d)
			for {
				cur := maxFlushNs.Load()
				if d <= cur || maxFlushNs.CompareAndSwap(cur, d) {
					break
				}
			}
			flushCount.Add(1)
			time.Sleep(5 * time.Millisecond)
		}
	}()

	err := fn()
	stopFlush.Store(true)
	<-done
	if err != nil {
		b.Fatalf("maintenance op failed: %v", err)
	}
	if v := flushErr.Load(); v != nil {
		b.Fatalf("concurrent Flush failed: %v", v)
	}
	cnt := flushCount.Load()
	var avg time.Duration
	if cnt > 0 {
		avg = time.Duration(sumFlushNs.Load() / cnt)
	}
	return time.Duration(maxFlushNs.Load()), avg, cnt
}

func BenchmarkConcurrentFlushDuringMaintenance100Nodes(b *testing.B) {
	const numNodes = 100

	b.Run("Flush_Uncontended", func(b *testing.B) {
		var worstFlush time.Duration
		var totalAvgNs int64
		for i := 0; i < b.N; i++ {
			b.StopTimer()
			s, err := Open(filepath.Join(b.TempDir(), "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			now := time.Now().Unix()
			b.StartTimer()
			maxFlush, avgFlush, _ := runConcurrentFlushHarness(b, s, now, func() error {
				time.Sleep(150 * time.Millisecond)
				return nil
			})
			b.StopTimer()
			if maxFlush > worstFlush {
				worstFlush = maxFlush
			}
			totalAvgNs += avgFlush.Nanoseconds()
			_ = s.Close()
		}
		b.ReportMetric(float64(worstFlush.Microseconds())/1000.0, "max_flush_ms")
		b.ReportMetric(float64(totalAvgNs/int64(b.N))/1e6, "avg_flush_ms")
	})

	b.Run("RollupMetrics5m_100Nodes", func(b *testing.B) {
		var worstFlush time.Duration
		var totalAvgNs int64
		var totalFlushes int64
		for i := 0; i < b.N; i++ {
			b.StopTimer()
			s, err := Open(filepath.Join(b.TempDir(), "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			now := time.Now().Unix()
			baseTS := ((now - 10*86400) / 3600) * 3600
			tx, err := s.db.Begin()
			if err != nil {
				b.Fatalf("begin: %v", err)
			}
			stmt, err := tx.Prepare(`
				INSERT INTO metric_points(
					node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
					net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			if err != nil {
				b.Fatalf("prepare: %v", err)
			}
			for n := 0; n < numNodes; n++ {
				nid := fmt.Sprintf("node-%03d", n)
				for j := 0; j < 360; j++ { // 1h at 10s interval (36,000 rows, 12 x 300s chunks)
					ts := baseTS + int64(j*10)
					if _, err := stmt.Exec(nid, ts, float64((n+j)%100), int64(1<<30), int64(10<<30), int64(100+j), int64(50+j), int64(1000+j), int64(500+j), 0.5, int64(j), 5, 2); err != nil {
						b.Fatalf("insert: %v", err)
					}
				}
			}
			_ = stmt.Close()
			if err := tx.Commit(); err != nil {
				b.Fatalf("commit: %v", err)
			}
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)

			b.StartTimer()
			maxFlush, avgFlush, flushes := runConcurrentFlushHarness(b, s, now, func() error {
				return s.RollupMetricsBefore(baseTS + 3600)
			})
			b.StopTimer()
			if maxFlush > worstFlush {
				worstFlush = maxFlush
			}
			totalAvgNs += avgFlush.Nanoseconds()
			totalFlushes += flushes
			_ = s.Close()
		}
		b.ReportMetric(float64(worstFlush.Microseconds())/1000.0, "max_flush_ms")
		b.ReportMetric(float64(totalAvgNs/int64(b.N))/1e6, "avg_flush_ms")
		b.ReportMetric(float64(totalFlushes)/float64(b.N), "flushes/op")
	})

	b.Run("RollupMetrics1h_100Nodes", func(b *testing.B) {
		var worstFlush time.Duration
		var totalAvgNs int64
		var totalFlushes int64
		for i := 0; i < b.N; i++ {
			b.StopTimer()
			s, err := Open(filepath.Join(b.TempDir(), "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			now := time.Now().Unix()
			baseTS := ((now - 40*86400) / 3600) * 3600
			tx, err := s.db.Begin()
			if err != nil {
				b.Fatalf("begin: %v", err)
			}
			stmt, err := tx.Prepare(`
				INSERT INTO metric_points_5m(
					node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
					net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			if err != nil {
				b.Fatalf("prepare: %v", err)
			}
			for n := 0; n < numNodes; n++ {
				nid := fmt.Sprintf("node-%03d", n)
				for j := 0; j < 288; j++ { // 24h at 300s interval (28,800 rows, 4 x 6h chunks)
					ts := baseTS + int64(j*300)
					if _, err := stmt.Exec(nid, ts, float64((n+j)%100), int64(1<<30), int64(10<<30), int64(100+j), int64(50+j), int64(1000+j), int64(500+j), 0.5, int64(j), 5, 2); err != nil {
						b.Fatalf("insert: %v", err)
					}
				}
			}
			_ = stmt.Close()
			if err := tx.Commit(); err != nil {
				b.Fatalf("commit: %v", err)
			}
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)

			b.StartTimer()
			maxFlush, avgFlush, flushes := runConcurrentFlushHarness(b, s, now, func() error {
				return s.RollupMetrics1hBefore(baseTS + 24*3600)
			})
			b.StopTimer()
			if maxFlush > worstFlush {
				worstFlush = maxFlush
			}
			totalAvgNs += avgFlush.Nanoseconds()
			totalFlushes += flushes
			_ = s.Close()
		}
		b.ReportMetric(float64(worstFlush.Microseconds())/1000.0, "max_flush_ms")
		b.ReportMetric(float64(totalAvgNs/int64(b.N))/1e6, "avg_flush_ms")
		b.ReportMetric(float64(totalFlushes)/float64(b.N), "flushes/op")
	})

	b.Run("Prune_100Nodes", func(b *testing.B) {
		var worstFlush time.Duration
		var totalAvgNs int64
		var totalFlushes int64
		for i := 0; i < b.N; i++ {
			b.StopTimer()
			s, err := Open(filepath.Join(b.TempDir(), "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			now := time.Now().Unix()
			baseTS := ((now - 100*86400) / 3600) * 3600
			tx, err := s.db.Begin()
			if err != nil {
				b.Fatalf("begin: %v", err)
			}
			mStmt, err := tx.Prepare(`
				INSERT INTO metric_points(
					node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
					net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			if err != nil {
				b.Fatalf("prepare metric: %v", err)
			}
			for n := 0; n < numNodes; n++ {
				nid := fmt.Sprintf("node-%03d", n)
				for j := 0; j < 180; j++ { // 30m at 10s interval (18,000 rows)
					ts := baseTS + int64(j*10)
					if _, err := mStmt.Exec(nid, ts, float64((n+j)%100), int64(1<<30), int64(10<<30), int64(100+j), int64(50+j), int64(1000+j), int64(500+j), 0.5, int64(j), 5, 2); err != nil {
						b.Fatalf("insert metric: %v", err)
					}
				}
			}
			_ = mStmt.Close()

			pStmt, err := tx.Prepare(`INSERT INTO probe_points(node_id, task_id, ts, latency_ms) VALUES (?, ?, ?, ?)`)
			if err != nil {
				b.Fatalf("prepare probe: %v", err)
			}
			for n := 0; n < numNodes; n++ {
				nid := fmt.Sprintf("node-%03d", n)
				for j := 0; j < 150; j++ { // 30m at 12s interval (15,000 rows)
					ts := baseTS + int64(j*12)
					if _, err := pStmt.Exec(nid, "task-1", ts, float64(10+(n+j)%30)); err != nil {
						b.Fatalf("insert probe: %v", err)
					}
				}
			}
			_ = pStmt.Close()
			if err := tx.Commit(); err != nil {
				b.Fatalf("commit: %v", err)
			}
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)

			b.StartTimer()
			maxFlush, avgFlush, flushes := runConcurrentFlushHarness(b, s, now, func() error {
				return s.Prune(90*24*time.Hour, 14*24*time.Hour)
			})
			b.StopTimer()
			if maxFlush > worstFlush {
				worstFlush = maxFlush
			}
			totalAvgNs += avgFlush.Nanoseconds()
			totalFlushes += flushes
			_ = s.Close()
		}
		b.ReportMetric(float64(worstFlush.Microseconds())/1000.0, "max_flush_ms")
		b.ReportMetric(float64(totalAvgNs/int64(b.N))/1e6, "avg_flush_ms")
		b.ReportMetric(float64(totalFlushes)/float64(b.N), "flushes/op")
	})
}

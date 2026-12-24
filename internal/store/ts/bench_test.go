package ts

import (
	"encoding/json"
	"fmt"
	"path/filepath"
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

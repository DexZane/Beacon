package ts

import (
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

	base := time.Now().Unix() - 3600
	for i := 0; i < 600; i++ {
		s.EnqueueMetric(MetricRow{
			NodeID:    "bench-node",
			TS:        base + int64(i*6),
			CPU:       float64(i % 100),
			RAMUsed:   1 << 30,
			DiskUsed:  20 << 30,
			NetInBps:  int64(i * 100),
			NetOutBps: int64(i * 50),
		})
	}
	s.Flush()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		pts, err := s.QueryMetrics("bench-node", base, base+3600, 60, 4<<30, 100<<30)
		if err != nil || len(pts) == 0 {
			b.Fatalf("query metrics failed: len=%d err=%v", len(pts), err)
		}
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

package ts

import (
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

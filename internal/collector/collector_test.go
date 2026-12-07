package collector

import "testing"

func TestCollectorStaticAndSnapshot(t *testing.T) {
	c := New()
	spec := c.Static()
	if spec.CPUCores < 1 {
		t.Fatalf("expected CPUCores >= 1, got %d", spec.CPUCores)
	}
	if spec.MemTotal <= 0 {
		t.Fatalf("expected MemTotal > 0, got %d", spec.MemTotal)
	}
	if spec.DiskTotal <= 0 {
		t.Fatalf("expected DiskTotal > 0, got %d", spec.DiskTotal)
	}

	snap := c.Snapshot()
	if snap.TS <= 0 {
		t.Fatalf("expected valid timestamp, got %d", snap.TS)
	}
	if snap.CPU < 0 || snap.CPU > 100 {
		t.Fatalf("expected CPU in [0,100], got %v", snap.CPU)
	}
	if snap.RAMUsed <= 0 {
		t.Fatalf("expected real RAMUsed > 0, got %d", snap.RAMUsed)
	}
}

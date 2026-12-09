package collector

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestParseNvidiaSMIGPUsAndApps(t *testing.T) {
	raw := `0, NVIDIA A100-SXM4-80GB, GPU-aaaa-1111, 62, 87, 49152, 81920, 245.5, 400.0
1, NVIDIA A100-SXM4-80GB, GPU-bbbb-2222, 41, 0, 1024, 81920, [N/A], 400.0`

	gpus := parseNvidiaSMIGPUs(raw)
	if len(gpus) != 2 {
		t.Fatalf("len(gpus) = %d, want 2", len(gpus))
	}
	if gpus[0].Index != 0 || gpus[0].TempC != 62 || gpus[0].UtilPct != 87 || gpus[0].MemUsedMB != 49152 || gpus[0].MemTotalMB != 81920 || gpus[0].PowerW != 245.5 {
		t.Fatalf("unexpected GPU 0: %+v", gpus[0])
	}
	if gpus[1].PowerW != 0 || gpus[1].PowerLimitW != 400 {
		t.Fatalf("unexpected GPU 1 [N/A] handling: %+v", gpus[1])
	}

	procRaw := `GPU-aaaa-1111, 12345, /usr/bin/python3, 45056
GPU-aaaa-1111, 12346, /usr/bin/python3, 2048`
	procs := parseNvidiaSMIComputeApps(procRaw)
	if procs["GPU-aaaa-1111"] != "python3 (44.0G)" {
		t.Fatalf("unexpected top proc: %q", procs["GPU-aaaa-1111"])
	}

	ext := BuildGPUExtMetrics(gpus)
	if ext["gpu.count"].Value != 2 {
		t.Fatalf("gpu.count = %v, want 2", ext["gpu.count"].Value)
	}
	if ext["gpu.max_temp"].Value != 62 {
		t.Fatalf("gpu.max_temp = %v, want 62", ext["gpu.max_temp"].Value)
	}
	if ext["gpu.0.vram_pct"].Value != 60 {
		t.Fatalf("gpu.0.vram_pct = %v, want 60", ext["gpu.0.vram_pct"].Value)
	}
}

func TestGPUCollectorCachingAndModeOff(t *testing.T) {
	off := NewGPUCollector("off", time.Second)
	if res := off.Collect(context.Background()); res != nil {
		t.Fatalf("expected nil when mode is off, got %+v", res)
	}

	now := time.Unix(1000, 0)
	calls := 0
	gc := NewGPUCollector("auto", 5*time.Second)
	gc.nowFn = func() time.Time { return now }
	gc.lookPathFn = func(string) (string, error) { return "/usr/bin/nvidia-smi", nil }
	gc.runCmdFn = func(_ context.Context, _ string, args ...string) ([]byte, error) {
		if len(args) > 0 && args[0] == "--query-gpu=index,name,uuid,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit" {
			calls++
			return []byte("0, NVIDIA GeForce RTX 4090, GPU-123, 58, 70, 12288, 24576, 300.0, 450.0\n"), nil
		}
		return nil, errors.New("no apps")
	}

	first := gc.Collect(context.Background())
	if len(first) != 1 || calls != 1 {
		t.Fatalf("first collect len=%d calls=%d", len(first), calls)
	}
	now = now.Add(2 * time.Second)
	second := gc.Collect(context.Background())
	if len(second) != 1 || calls != 1 {
		t.Fatalf("expected cached result within interval, calls=%d", calls)
	}
	now = now.Add(4 * time.Second)
	third := gc.Collect(context.Background())
	if len(third) != 1 || calls != 2 {
		t.Fatalf("expected refresh after interval, calls=%d", calls)
	}
}

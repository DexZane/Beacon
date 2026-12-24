package collector

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSanitizeExtKey(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"gpu_temp", "gpu_temp"},
		{"gpu.temp-0", "gpu.temp-0"},
		{"  GPU Temp (C)  ", "GPU_Temp__C_"},
		{"a/b:c@d", "a_b_c_d"},
		{"", ""},
		{"   ", ""},
		{"...", ""},
		{"!!!", ""},
		{strings.Repeat("a", 80), strings.Repeat("a", 64)},
	}
	for _, tc := range cases {
		if got := SanitizeExtKey(tc.in); got != tc.want {
			t.Errorf("SanitizeExtKey(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestExtCollectorJSONTextfiles(t *testing.T) {
	dir := t.TempDir()

	// Full ExtMetric + float64 + malformed entry mixed in one JSON file
	writeTestFile(t, filepath.Join(dir, "01-gpu.json"), `{
		"gpu_temp": {"value": 68.5, "unit": "°C", "label": "GPU Temp", "group": "GPU"},
		"gpu_fan": 1850,
		"_comment": "should be ignored",
		"missing_val": {"unit": "%", "label": "No Value"},
		"GPU Power (W)": {"value": 210.2, "unit": "W", "group": "GPU"}
	}`, 0o644)

	// Malformed JSON should be skipped without affecting valid files
	writeTestFile(t, filepath.Join(dir, "02-broken.json"), `{not valid json`, 0o644)

	// Hidden JSON file should be skipped
	writeTestFile(t, filepath.Join(dir, ".hidden.json"), `{"secret": 999}`, 0o644)

	// Oversized JSON (>64KB) should be skipped
	oversized := `{"big": 1, "pad": "` + strings.Repeat("x", DefaultExtMaxBytes+128) + `"}`
	writeTestFile(t, filepath.Join(dir, "03-oversized.json"), oversized, 0o644)

	// Ignored extensions even with JSON content
	writeTestFile(t, filepath.Join(dir, "readme.md"), `{"from_md": 1}`, 0o755)
	writeTestFile(t, filepath.Join(dir, "notes.txt"), `{"from_txt": 1}`, 0o755)
	writeTestFile(t, filepath.Join(dir, "old.disabled"), `{"from_disabled": 1}`, 0o755)

	ec := NewExtCollector(dir, time.Second)
	ec.logf = nil // silence expected warnings in test output

	got := ec.Collect(context.Background())
	if len(got) != 3 {
		t.Fatalf("len(got) = %d, want 3: %+v", len(got), got)
	}
	if m := got["gpu_temp"]; m.Value != 68.5 || m.Unit != "°C" || m.Label != "GPU Temp" || m.Group != "GPU" {
		t.Fatalf("unexpected gpu_temp: %+v", m)
	}
	if m := got["gpu_fan"]; m.Value != 1850 || m.Unit != "" || m.Label != "" {
		t.Fatalf("unexpected gpu_fan: %+v", m)
	}
	if m := got["GPU_Power__W_"]; m.Value != 210.2 || m.Unit != "W" || m.Group != "GPU" {
		t.Fatalf("unexpected sanitized key metric: %+v", m)
	}
	if _, exists := got["secret"]; exists {
		t.Fatalf("hidden file should not be loaded")
	}
}

func TestExtCollectorScriptsAndResilience(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell script test skipped on windows")
	}

	dir := t.TempDir()

	// Valid executable script
	writeTestFile(t, filepath.Join(dir, "10-ok.sh"), `#!/bin/sh
echo '{"nvme_temp": {"value": 42, "unit": "°C", "label": "NVMe Temp", "group": "Storage"}, "queue_depth": 4}'
`, 0o755)

	// Non-executable script must be skipped
	writeTestFile(t, filepath.Join(dir, "11-noexec.sh"), `#!/bin/sh
echo '{"should_not_run": 1}'
`, 0o644)

	// Script that exits non-zero must not break others
	writeTestFile(t, filepath.Join(dir, "12-fail.sh"), `#!/bin/sh
echo "boom" >&2
exit 1
`, 0o755)

	// Script outputting invalid JSON must not break others
	writeTestFile(t, filepath.Join(dir, "13-badjson.sh"), `#!/bin/sh
echo "not-json-output"
`, 0o755)

	// Script exceeding 64KB stdout cap must be rejected
	writeTestFile(t, filepath.Join(dir, "14-huge.sh"), `#!/bin/sh
head -c 70000 /dev/zero | tr '\0' 'a'
`, 0o755)

	// Subdirectory should be skipped
	if err := os.Mkdir(filepath.Join(dir, "subdir"), 0o755); err != nil {
		t.Fatalf("mkdir subdir: %v", err)
	}

	ec := NewExtCollector(dir, time.Second)
	ec.logf = nil

	got := ec.Collect(context.Background())
	if len(got) != 2 {
		t.Fatalf("len(got) = %d, want 2: %+v", len(got), got)
	}
	if m := got["nvme_temp"]; m.Value != 42 || m.Unit != "°C" || m.Group != "Storage" {
		t.Fatalf("unexpected nvme_temp: %+v", m)
	}
	if m := got["queue_depth"]; m.Value != 4 {
		t.Fatalf("unexpected queue_depth: %+v", m)
	}
}

func TestExtCollectorScriptTimeout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell script test skipped on windows")
	}

	dir := t.TempDir()

	writeTestFile(t, filepath.Join(dir, "01-slow.sh"), `#!/bin/sh
sleep 3
echo '{"too_slow": 1}'
`, 0o755)

	writeTestFile(t, filepath.Join(dir, "02-fast.json"), `{"fast_metric": 7}`, 0o644)

	ec := NewExtCollector(dir, time.Second)
	ec.scriptTimeout = 150 * time.Millisecond
	ec.logf = nil

	start := time.Now()
	got := ec.Collect(context.Background())
	elapsed := time.Since(start)

	if elapsed > 1500*time.Millisecond {
		t.Fatalf("timeout took too long: %v", elapsed)
	}
	if _, exists := got["too_slow"]; exists {
		t.Fatalf("timed out script should not produce metrics")
	}
	if got["fast_metric"].Value != 7 {
		t.Fatalf("expected sibling fast_metric=7, got %+v", got)
	}
}

func TestExtCollectorMinIntervalCachingAndConcurrency(t *testing.T) {
	dir := t.TempDir()
	metricFile := filepath.Join(dir, "metrics.json")
	writeTestFile(t, metricFile, `{"counter": 1}`, 0o644)

	now := time.Unix(1700000000, 0)
	var nowMu sync.Mutex
	ec := NewExtCollector(dir, 10*time.Second)
	ec.nowFn = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}

	first := ec.Collect(context.Background())
	if first["counter"].Value != 1 {
		t.Fatalf("first counter = %v, want 1", first["counter"].Value)
	}
	// Mutating returned map must not pollute internal cache
	first["counter"] = first["counter"]
	delete(first, "counter")

	// Update file on disk, but keep time within 10s interval
	writeTestFile(t, metricFile, `{"counter": 2}`, 0o644)
	nowMu.Lock()
	now = now.Add(5 * time.Second)
	nowMu.Unlock()

	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			cached := ec.Collect(context.Background())
			if cached["counter"].Value != 1 {
				t.Errorf("expected cached counter=1 within interval, got %+v", cached)
			}
		}()
	}
	wg.Wait()

	// Advance past minInterval
	nowMu.Lock()
	now = now.Add(6 * time.Second)
	nowMu.Unlock()

	refreshed := ec.Collect(context.Background())
	if refreshed["counter"].Value != 2 {
		t.Fatalf("refreshed counter = %v, want 2", refreshed["counter"].Value)
	}
}

func TestExtCollectorMissingDirAndCollectorIntegration(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "does-not-exist")
	ec := NewExtCollector(missing, 10*time.Second)
	if got := ec.Collect(context.Background()); got != nil {
		t.Fatalf("expected nil for missing dir, got %+v", got)
	}

	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "app.json"), `{"active_conns": {"value": 128, "label": "Active Conns"}}`, 0o644)

	c := NewWithOptions(Options{
		CollectorsDir:      dir,
		CollectorsInterval: 10 * time.Second,
	})
	snap := c.SnapshotContext(context.Background())
	if snap.Ext["active_conns"].Value != 128 || snap.Ext["active_conns"].Label != "Active Conns" {
		t.Fatalf("expected SnapshotContext to include ext metric, got %+v", snap.Ext)
	}
}

func TestExtCollectorConcurrentScriptsAndDeterministicMerge(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell script test skipped on windows")
	}

	dir := t.TempDir()
	for i := 1; i <= 6; i++ {
		name := filepath.Join(dir, "0"+string(rune('0'+i))+"-slow.sh")
		script := "#!/bin/sh\nsleep 0.12\necho '{\"s" + string(rune('0'+i)) + "\": " + string(rune('0'+i)) + ", \"shared\": " + string(rune('0'+i)) + "}'\n"
		writeTestFile(t, name, script, 0o755)
	}

	ec := NewExtCollector(dir, time.Second)
	ec.logf = nil

	start := time.Now()
	got := ec.Collect(context.Background())
	elapsed := time.Since(start)

	if len(got) != 7 {
		t.Fatalf("len(got) = %d, want 7: %+v", len(got), got)
	}
	if got["shared"].Value != 6 {
		t.Fatalf("expected deterministic sorted-order merge shared=6, got %v", got["shared"].Value)
	}
	// Sequential execution of 6 x 120ms = 720ms; with 4 workers expect ~240ms.
	if elapsed >= 600*time.Millisecond {
		t.Fatalf("expected concurrent bounded execution (<600ms), took %v", elapsed)
	}
}

func TestExtCollectorRetainsCacheOnTransientFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell script test skipped on windows")
	}

	dir := t.TempDir()
	scriptPath := filepath.Join(dir, "01-check.sh")
	writeTestFile(t, scriptPath, "#!/bin/sh\necho '{\"stable\": 42}'\n", 0o755)

	ec := NewExtCollector(dir, time.Second)
	ec.scriptTimeout = 120 * time.Millisecond
	ec.logf = nil

	ec.Refresh(context.Background())
	if got := ec.Cached(); got["stable"].Value != 42 {
		t.Fatalf("expected cached stable=42 after initial refresh, got %+v", got)
	}

	// Simulate transient timeout on next refresh; last valid cache must be retained.
	writeTestFile(t, scriptPath, "#!/bin/sh\nsleep 2\necho '{\"stable\": 99}'\n", 0o755)
	ec.Refresh(context.Background())
	if got := ec.Cached(); got["stable"].Value != 42 {
		t.Fatalf("expected cached stable=42 retained on transient timeout, got %+v", got)
	}
}

func writeTestFile(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatalf("chmod %s: %v", path, err)
	}
}

package collector

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestExtCollectorPermissionAndSymlinkHardening(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX script permission and symlink test")
	}

	dir := t.TempDir()
	validScript := filepath.Join(dir, "01-ok.sh")
	worldWritable := filepath.Join(dir, "02-world.sh")
	groupWritable := filepath.Join(dir, "03-group.sh")
	symlinkScript := filepath.Join(dir, "04-link.sh")

	writeScript := func(path, metricName string, perm os.FileMode) {
		t.Helper()
		content := "#!/bin/sh\necho '{\"" + metricName + "\":{\"label\":\"Test\",\"value\":42}}'\n"
		if err := os.WriteFile(path, []byte(content), perm); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
		if err := os.Chmod(path, perm); err != nil {
			t.Fatalf("chmod %s: %v", path, err)
		}
	}

	writeScript(validScript, "ok_metric", 0o755)
	writeScript(worldWritable, "world_metric", 0o777)
	writeScript(groupWritable, "group_metric", 0o775)
	if err := os.Symlink(validScript, symlinkScript); err != nil {
		t.Fatalf("symlink: %v", err)
	}

	ec := NewExtCollector(dir, time.Millisecond)
	metrics := ec.Collect(context.Background())

	if len(metrics) != 1 {
		t.Fatalf("expected exactly 1 safe metric, got %d: %+v", len(metrics), metrics)
	}
	if _, ok := metrics["ok_metric"]; !ok {
		t.Fatalf("expected ok_metric in map, got %+v", metrics)
	}
}

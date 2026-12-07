package main

import (
	"path/filepath"
	"testing"

	"beacon/internal/store/core"
)

func TestRunBackup(t *testing.T) {
	dir := t.TempDir()
	dataDir := filepath.Join(dir, "data")
	st, err := core.Open(filepath.Join(dataDir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	_, _ = st.AppendAudit("admin", "test.backup", "system", "bk", "before backup")
	_ = st.Close()

	outFile := filepath.Join(dir, "snapshot.db")
	if err := runBackup([]string{"-data", dataDir, "-out", outFile}); err != nil {
		t.Fatalf("runBackup: %v", err)
	}

	restored, err := core.Open(outFile)
	if err != nil {
		t.Fatalf("open backup: %v", err)
	}
	defer restored.Close()

	logs, err := restored.ListAuditLogs(10)
	if err != nil || len(logs) != 1 || logs[0].Action != "test.backup" {
		t.Fatalf("unexpected logs in backup: %+v err=%v", logs, err)
	}

	if err := runBackup([]string{"-data", dataDir}); err == nil {
		t.Fatalf("expected error when -out is missing")
	}
}

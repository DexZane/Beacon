package core

import (
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestPruneAlertEvents(t *testing.T) {
	st, _ := openTestStore(t)

	now := time.Now().Unix()
	oldTS := now - int64((100 * 24 * time.Hour).Seconds())
	recentTS := now - 600

	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`
		INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at)
		VALUES (?, 'rule-1', 'CPU High', 'node-1', 'Node 1', ?, 95.0, 'msg', ?, ?)
	`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}

	// 1,250 old resolved rows (> 1 batch of 1,000).
	for i := 0; i < 1250; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("old-res-%04d", i), "resolved", oldTS+int64(i), oldTS+int64(i)+10); err != nil {
			t.Fatalf("insert old resolved %d: %v", i, err)
		}
	}
	// 5 old firing rows (must NEVER be pruned by age or maxRows).
	for i := 0; i < 5; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("old-fire-%02d", i), "firing", oldTS+int64(i), 0); err != nil {
			t.Fatalf("insert old firing %d: %v", i, err)
		}
	}
	// 1,350 recent resolved rows (for row-cap pruning across batches).
	for i := 0; i < 1350; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("new-res-%04d", i), "resolved", recentTS+int64(i), recentTS+int64(i)+5); err != nil {
			t.Fatalf("insert recent resolved %d: %v", i, err)
		}
	}
	// 1 old-started but recently-resolved row (must NOT be pruned by age).
	if _, err := stmt.Exec("old-start-new-res", "resolved", oldTS, recentTS+2000); err != nil {
		t.Fatalf("insert old-start-new-res: %v", err)
	}

	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	countByStatus := func(status string) int {
		var c int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM alert_events WHERE status = ?`, status).Scan(&c); err != nil {
			t.Fatalf("count %s: %v", status, err)
		}
		return c
	}

	// Non-positive arguments must be no-ops.
	deleted, err := st.PruneAlertEvents(0, 0)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAlertEvents(0, 0) = (%d, %v), want (0, nil)", deleted, err)
	}
	deleted, err = st.PruneAlertEvents(-time.Hour, -10)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAlertEvents(-1h, -10) = (%d, %v), want (0, nil)", deleted, err)
	}
	if got := countByStatus("resolved"); got != 2601 {
		t.Fatalf("resolved after no-op = %d, want 2601", got)
	}
	if got := countByStatus("firing"); got != 5 {
		t.Fatalf("firing after no-op = %d, want 5", got)
	}

	// Age pruning deletes only the 1,250 old resolved rows, preserving firing and recently resolved.
	deleted, err = st.PruneAlertEvents(90*24*time.Hour, 0)
	if err != nil || deleted != 1250 {
		t.Fatalf("PruneAlertEvents(90d, 0) = (%d, %v), want (1250, nil)", deleted, err)
	}
	if got := countByStatus("resolved"); got != 1351 {
		t.Fatalf("resolved after age prune = %d, want 1351", got)
	}
	if got := countByStatus("firing"); got != 5 {
		t.Fatalf("firing after age prune = %d, want 5", got)
	}

	// Row-cap pruning trims 1,351 resolved -> 50 resolved, keeping all 5 firing alerts intact.
	deleted, err = st.PruneAlertEvents(0, 50)
	if err != nil || deleted != 1301 {
		t.Fatalf("PruneAlertEvents(0, 50) = (%d, %v), want (1301, nil)", deleted, err)
	}
	if got := countByStatus("resolved"); got != 50 {
		t.Fatalf("resolved after maxRows prune = %d, want 50", got)
	}
	if got := countByStatus("firing"); got != 5 {
		t.Fatalf("firing after maxRows prune = %d, want 5", got)
	}

	// Calling again when resolved <= maxRows is a no-op.
	deleted, err = st.PruneAlertEvents(0, 50)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAlertEvents(0, 50) second call = (%d, %v), want (0, nil)", deleted, err)
	}
}

func TestAlertAndAuditLimitClamping(t *testing.T) {
	st, _ := openTestStore(t)

	now := time.Now().Unix()
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	evStmt, err := tx.Prepare(`
		INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at)
		VALUES (?, 'rule-1', 'Rule 1', 'node-clamp', 'Node Clamp', 'resolved', 80.0, 'msg', ?, ?)
	`)
	if err != nil {
		t.Fatalf("prepare alert_events: %v", err)
	}
	auditStmt, err := tx.Prepare(`
		INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at)
		VALUES ('admin', 'node.update', 'node', 'node-clamp', 'summary', ?)
	`)
	if err != nil {
		t.Fatalf("prepare audit_logs: %v", err)
	}

	for i := 0; i < 620; i++ {
		if _, err := evStmt.Exec(fmt.Sprintf("ev-%04d", i), now-int64(i), now-int64(i)+1); err != nil {
			t.Fatalf("insert alert_event %d: %v", i, err)
		}
		if _, err := auditStmt.Exec(now - int64(i)); err != nil {
			t.Fatalf("insert audit_log %d: %v", i, err)
		}
	}
	_ = evStmt.Close()
	_ = auditStmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	evs, err := st.ListAlertEvents(50000)
	if err != nil {
		t.Fatalf("ListAlertEvents: %v", err)
	}
	if len(evs) != maxAlertEventQueryLimit {
		t.Fatalf("ListAlertEvents(50000) len = %d, want %d", len(evs), maxAlertEventQueryLimit)
	}

	nodeEvs, err := st.ListAlertEventsByNode("node-clamp", 50000)
	if err != nil {
		t.Fatalf("ListAlertEventsByNode: %v", err)
	}
	if len(nodeEvs) != maxAlertEventQueryLimit {
		t.Fatalf("ListAlertEventsByNode(50000) len = %d, want %d", len(nodeEvs), maxAlertEventQueryLimit)
	}

	audits, err := st.ListAuditLogsByTarget("node-clamp", "Node Clamp", 50000)
	if err != nil {
		t.Fatalf("ListAuditLogsByTarget: %v", err)
	}
	if len(audits) != maxAuditLogQueryLimit {
		t.Fatalf("ListAuditLogsByTarget(50000) len = %d, want %d", len(audits), maxAuditLogQueryLimit)
	}
}

func TestBackupDoesNotAcquireWriteMuAndAllowsConcurrentWrites(t *testing.T) {
	st, dir := openTestStore(t)

	// Seed some data so VACUUM INTO has real pages to copy.
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES ('admin', 'seed', 'system', 'sys', ?, ?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	now := time.Now().Unix()
	for i := 0; i < 1000; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("seed-payload-%04d", i), now-int64(i)); err != nil {
			t.Fatalf("seed %d: %v", i, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	// Prove Backup() does not acquire writeMu: hold writeMu across the entire Backup() call.
	st.writeMu.Lock()
	backupPath := filepath.Join(dir, "backups", "nonblocking-check.db")
	done := make(chan error, 1)
	go func() {
		done <- st.Backup(backupPath)
	}()

	select {
	case err := <-done:
		st.writeMu.Unlock()
		if err != nil {
			t.Fatalf("Backup() while writeMu held failed: %v", err)
		}
	case <-time.After(5 * time.Second):
		st.writeMu.Unlock()
		t.Fatalf("Backup() deadlocked waiting for writeMu")
	}

	if err := ValidateSnapshot(backupPath); err != nil {
		t.Fatalf("ValidateSnapshot(%s): %v", backupPath, err)
	}

	// Also verify concurrent writes succeed alongside concurrent Backup() calls.
	var wg sync.WaitGroup
	errCh := make(chan error, 24)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			p := filepath.Join(dir, "backups", fmt.Sprintf("concurrent-%d.db", idx))
			if err := st.Backup(p); err != nil {
				errCh <- fmt.Errorf("backup %d: %w", idx, err)
			}
		}(i)
	}
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if _, err := st.AppendAudit("admin", "node.update", "node", fmt.Sprintf("n-%d", idx), "concurrent write"); err != nil {
				errCh <- fmt.Errorf("write %d: %w", idx, err)
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent backup/write error: %v", err)
	}
}

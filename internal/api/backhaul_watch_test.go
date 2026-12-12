package api

import (
	"path/filepath"
	"testing"

	"beacon/internal/diag"
	"beacon/internal/hub"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestEvaluateBackhaulResultsDetectsDowngrade(t *testing.T) {
	dir := t.TempDir()
	c, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer c.Close()

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	h := hub.New(c, tsStore)
	defer h.Close()

	srv := NewServer(c, tsStore, h, "")
	defer srv.Close()

	// Initial premium baseline should not trigger downgrade.
	srv.evaluateBackhaulResults("node-1", "JP-Tokyo", 1700000000, []diag.BackhaulResult{
		{Code: "ct", Carrier: "电信", City: "上海", Route: "电信 CN2 GIA (AS4809)", Grade: "premium", Hops: 9},
		{Code: "cu", Carrier: "联通", City: "上海", Route: "联通 9929 精品网 (AS9929)", Grade: "premium", Hops: 10},
	})

	page, err := c.QueryAuditLogs(core.AuditLogFilter{Action: "node.route_downgrade", Limit: 10})
	if err != nil {
		t.Fatalf("query audit logs: %v", err)
	}
	if len(page.Items) != 0 {
		t.Fatalf("expected 0 downgrade audits on baseline, got %d", len(page.Items))
	}

	// Downgrade ct from premium to standard; cu stays premium.
	srv.evaluateBackhaulResults("node-1", "JP-Tokyo", 1700003600, []diag.BackhaulResult{
		{Code: "ct", Carrier: "电信", City: "上海", Route: "电信 163 骨干网 (AS4134)", Grade: "standard", Hops: 14},
		{Code: "cu", Carrier: "联通", City: "上海", Route: "联通 9929 精品网 (AS9929)", Grade: "premium", Hops: 10},
	})

	page, err = c.QueryAuditLogs(core.AuditLogFilter{Action: "node.route_downgrade", Limit: 10})
	if err != nil {
		t.Fatalf("query audit logs after downgrade: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("expected 1 downgrade audit, got %d", len(page.Items))
	}
	if page.Items[0].TargetID != "node-1" {
		t.Fatalf("expected target_id node-1, got %q", page.Items[0].TargetID)
	}
}

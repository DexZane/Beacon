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

func TestEvaluateBackhaulResultsRejectsSyntheticCarriersAndBoundsAmplification(t *testing.T) {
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

	// 1. Synthetic/unknown carrier codes alone must not pollute lastGrades, latestByNode, or audit logs.
	synthetic := make([]diag.BackhaulResult, 0, 50)
	for i := 0; i < 25; i++ {
		code := "synthetic-" + string(rune('a'+(i%26))) + "-" + string(rune('0'+(i%10)))
		synthetic = append(synthetic,
			diag.BackhaulResult{Code: code, Carrier: "Fake", Route: "Fake Premium", Grade: "premium", Hops: 5},
			diag.BackhaulResult{Code: code, Carrier: "Fake", Route: "Fake Standard", Grade: "standard", Hops: 12},
		)
	}
	srv.evaluateBackhaulResults("node-1", "JP-Tokyo", 1700000000, synthetic)

	srv.backhaul.mu.Lock()
	if len(srv.backhaul.lastGrades["node-1"]) != 0 {
		t.Fatalf("expected 0 lastGrades entries for synthetic carriers, got %+v", srv.backhaul.lastGrades["node-1"])
	}
	if _, exists := srv.backhaul.latestByNode["node-1"]; exists {
		t.Fatalf("expected no latestByNode entry when only synthetic carriers were supplied")
	}
	srv.backhaul.mu.Unlock()

	page, err := c.QueryAuditLogs(core.AuditLogFilter{Action: "node.route_downgrade", Limit: 20})
	if err != nil {
		t.Fatalf("query audit logs: %v", err)
	}
	if len(page.Items) != 0 {
		t.Fatalf("expected 0 downgrade audits for synthetic carriers, got %d", len(page.Items))
	}

	// 2. Establish a legitimate premium baseline for ct.
	srv.evaluateBackhaulResults("node-1", "JP-Tokyo", 1700001000, []diag.BackhaulResult{
		{Code: "ct", Carrier: "电信", City: "上海", Route: "电信 CN2 GIA (AS4809)", Grade: "premium", Hops: 9},
		{Code: "custom", Carrier: "自定义", Route: "Custom", Grade: "premium", Hops: 8},
	})

	// 3. Send an oversized response oscillating ct premium/standard plus unknown codes.
	// Only the first ct entry should be evaluated -> at most 1 downgrade audit, and only known carriers cached.
	amplified := make([]diag.BackhaulResult, 0, 40)
	for i := 0; i < 10; i++ {
		amplified = append(amplified,
			diag.BackhaulResult{Code: "ct", Carrier: "电信", City: "上海", Route: "电信 163 骨干网 (AS4134)", Grade: "standard", Hops: 14},
			diag.BackhaulResult{Code: "ct", Carrier: "电信", City: "上海", Route: "电信 CN2 GIA (AS4809)", Grade: "premium", Hops: 9},
			diag.BackhaulResult{Code: "fake-carrier", Carrier: "Fake", Route: "Fake", Grade: "standard", Hops: 20},
		)
	}
	srv.evaluateBackhaulResults("node-1", "JP-Tokyo", 1700002000, amplified)

	srv.backhaul.mu.Lock()
	grades := srv.backhaul.lastGrades["node-1"]
	cache := srv.backhaul.latestByNode["node-1"]
	srv.backhaul.mu.Unlock()

	if len(grades) != 1 || grades["ct"].Grade != "standard" {
		t.Fatalf("expected only ct=standard in lastGrades, got %+v", grades)
	}
	if len(cache.Routes) != 1 || cache.Routes[0].Code != "ct" {
		t.Fatalf("expected only ct in latestByNode.Routes, got %+v", cache.Routes)
	}

	page, err = c.QueryAuditLogs(core.AuditLogFilter{Action: "node.route_downgrade", Limit: 20})
	if err != nil {
		t.Fatalf("query audit logs after amplified response: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("expected exactly 1 downgrade audit despite oscillating payload, got %d", len(page.Items))
	}
}

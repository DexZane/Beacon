package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"beacon/internal/diag"
	"beacon/internal/hub"
	"beacon/internal/protocol"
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

func seedBackhaulTestNodes(tb testing.TB, srv *Server, count int) []string {
	tb.Helper()
	ids := make([]string, 0, count)
	checkedAt := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	for i := 0; i < count; i++ {
		node, _, err := srv.core.EnrollNode(protocol.AgentHello{
			Name:   fmt.Sprintf("Node-%03d", i),
			Group:  "edge",
			Region: "jp",
			IPv4:   fmt.Sprintf("198.51.100.%d", (i%250)+1),
		}, fmt.Sprintf("198.51.100.%d", (i%250)+1))
		if err != nil {
			tb.Fatalf("EnrollNode %d: %v", i, err)
		}
		ids = append(ids, node.ID)
	}
	srv.hub.InvalidateNodesCache()
	if _, err := srv.hub.SnapshotNodes(false, false, false); err != nil {
		tb.Fatalf("warm SnapshotNodes: %v", err)
	}

	srv.backhaul.mu.Lock()
	srv.backhaul.running = false
	srv.backhaul.lastCheckedAt = checkedAt
	for i, id := range ids {
		srv.backhaul.latestByNode[id] = backhaulNodeCache{
			CheckedAt: checkedAt.Unix(),
			Routes: []diag.BackhaulResult{
				{Code: "ct", Carrier: "电信", City: "上海", Target: "202.96.209.133", Route: "电信 CN2 GIA (AS4809)", Grade: "premium", Hops: 9 + (i % 3)},
				{Code: "cu", Carrier: "联通", City: "上海", Target: "210.22.97.1", Route: "联通 9929 精品网 (AS9929)", Grade: "premium", Hops: 10},
				{Code: "cm", Carrier: "移动", City: "上海", Target: "211.136.112.200", Route: "移动 CMIN2 (AS58807)", Grade: "premium", Hops: 11},
			},
		}
	}
	srv.backhaul.mu.Unlock()
	return ids
}

func TestHandleListNodesBackhaulNodeIDFilter(t *testing.T) {
	srv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	ids := seedBackhaulTestNodes(t, srv, 5)
	targetID := ids[2]

	type backhaulResp struct {
		OK   bool `json:"ok"`
		Data struct {
			Running       bool                 `json:"running"`
			LastCheckedAt int64                `json:"last_checked_at"`
			Items         []BackhaulNodeRecord `json:"items"`
		} `json:"data"`
	}

	// 1. Omitted node_id returns all seeded nodes.
	respAll := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/backhaul", cookies, "", nil)
	defer respAll.Body.Close()
	if respAll.StatusCode != http.StatusOK {
		t.Fatalf("GET all backhaul status = %d", respAll.StatusCode)
	}
	var allEnv backhaulResp
	if err := json.NewDecoder(respAll.Body).Decode(&allEnv); err != nil {
		t.Fatalf("decode all backhaul: %v", err)
	}
	if !allEnv.OK || len(allEnv.Data.Items) != 5 {
		t.Fatalf("expected 5 items for fleet-wide query, got ok=%v len=%d", allEnv.OK, len(allEnv.Data.Items))
	}
	if allEnv.Data.LastCheckedAt == 0 {
		t.Fatalf("expected non-zero last_checked_at")
	}

	// 2. Specific node_id returns only that matching node record.
	respOne := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/backhaul?node_id="+url.QueryEscape(targetID), cookies, "", nil)
	defer respOne.Body.Close()
	if respOne.StatusCode != http.StatusOK {
		t.Fatalf("GET single backhaul status = %d", respOne.StatusCode)
	}
	var oneEnv backhaulResp
	if err := json.NewDecoder(respOne.Body).Decode(&oneEnv); err != nil {
		t.Fatalf("decode single backhaul: %v", err)
	}
	if !oneEnv.OK || len(oneEnv.Data.Items) != 1 {
		t.Fatalf("expected 1 item for node_id=%s, got ok=%v len=%d", targetID, oneEnv.OK, len(oneEnv.Data.Items))
	}
	if oneEnv.Data.Items[0].NodeID != targetID {
		t.Fatalf("expected node_id %q, got %q", targetID, oneEnv.Data.Items[0].NodeID)
	}
	if len(oneEnv.Data.Items[0].Routes) != 3 {
		t.Fatalf("expected 3 cached routes for node %q, got %d", targetID, len(oneEnv.Data.Items[0].Routes))
	}
	if oneEnv.Data.LastCheckedAt != allEnv.Data.LastCheckedAt {
		t.Fatalf("expected last_checked_at %d, got %d", allEnv.Data.LastCheckedAt, oneEnv.Data.LastCheckedAt)
	}

	// 3. Unknown node_id returns HTTP 200 with empty items array (not null).
	respMissing := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/backhaul?node_id=nonexistent-node-id", cookies, "", nil)
	defer respMissing.Body.Close()
	if respMissing.StatusCode != http.StatusOK {
		t.Fatalf("GET unknown backhaul status = %d", respMissing.StatusCode)
	}
	var missingEnv backhaulResp
	if err := json.NewDecoder(respMissing.Body).Decode(&missingEnv); err != nil {
		t.Fatalf("decode unknown backhaul: %v", err)
	}
	if !missingEnv.OK || missingEnv.Data.Items == nil || len(missingEnv.Data.Items) != 0 {
		t.Fatalf("expected empty non-nil items slice for unknown node_id, got ok=%v items=%#v", missingEnv.OK, missingEnv.Data.Items)
	}
	if missingEnv.Data.LastCheckedAt != allEnv.Data.LastCheckedAt {
		t.Fatalf("expected last_checked_at %d for unknown node_id, got %d", allEnv.Data.LastCheckedAt, missingEnv.Data.LastCheckedAt)
	}

	// 4. Whitespace-only node_id falls back to fleet-wide list.
	respBlank := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/backhaul?node_id=%20%20", cookies, "", nil)
	defer respBlank.Body.Close()
	if respBlank.StatusCode != http.StatusOK {
		t.Fatalf("GET blank node_id status = %d", respBlank.StatusCode)
	}
	var blankEnv backhaulResp
	if err := json.NewDecoder(respBlank.Body).Decode(&blankEnv); err != nil {
		t.Fatalf("decode blank node_id backhaul: %v", err)
	}
	if !blankEnv.OK || len(blankEnv.Data.Items) != 5 {
		t.Fatalf("expected 5 items for blank node_id, got ok=%v len=%d", blankEnv.OK, len(blankEnv.Data.Items))
	}
}

func BenchmarkHandleListNodesBackhaul(b *testing.B) {
	for _, n := range []int{50, 200, 500} {
		b.Run(fmt.Sprintf("nodes=%d", n), func(b *testing.B) {
			dir := b.TempDir()
			c, err := core.Open(filepath.Join(dir, "core.db"))
			if err != nil {
				b.Fatalf("open core: %v", err)
			}
			defer c.Close()

			tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			defer tsStore.Close()

			h := hub.New(c, tsStore)
			defer h.Close()

			srv := NewServer(c, tsStore, h, "")
			defer srv.Close()

			ids := seedBackhaulTestNodes(b, srv, n)
			targetID := ids[n/2]

			b.Run("all", func(b *testing.B) {
				req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/backhaul", nil)
				b.ReportAllocs()
				b.ResetTimer()
				var totalBytes int64
				for i := 0; i < b.N; i++ {
					rec := httptest.NewRecorder()
					srv.handleListNodesBackhaul(rec, req)
					if rec.Code != http.StatusOK {
						b.Fatalf("status = %d", rec.Code)
					}
					totalBytes += int64(rec.Body.Len())
				}
				b.ReportMetric(float64(totalBytes)/float64(b.N), "resp_bytes/op")
			})

			b.Run("single", func(b *testing.B) {
				req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/backhaul?node_id="+url.QueryEscape(targetID), nil)
				b.ReportAllocs()
				b.ResetTimer()
				var totalBytes int64
				for i := 0; i < b.N; i++ {
					rec := httptest.NewRecorder()
					srv.handleListNodesBackhaul(rec, req)
					if rec.Code != http.StatusOK {
						b.Fatalf("status = %d", rec.Code)
					}
					totalBytes += int64(rec.Body.Len())
				}
				b.ReportMetric(float64(totalBytes)/float64(b.N), "resp_bytes/op")
			})
		})
	}
}

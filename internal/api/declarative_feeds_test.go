package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	"beacon/internal/traffic"
)

func TestDeclarativeConfigAndFeeds(t *testing.T) {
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

	sessionToken, _, _, err := c.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Beacon Test",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: sessionToken}
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessionToken)

	// 1. Declarative import
	importPayload := DeclarativeConfig{
		Version: 1,
		Probes: []protocol.ProbeTask{
			{Name: "CF DNS", Kind: "tcp", Target: "1.1.1.1:443", IntervalSec: 30, TimeoutMs: 2000, Enabled: true},
		},
		AlertRules: []protocol.AlertRule{
			{Name: "High CPU", Metric: "cpu", Operator: "gte", Threshold: 90, DurationSec: 30, Enabled: true},
		},
	}
	bodyBytes, _ := json.Marshal(importPayload)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/system/declarative", bytes.NewReader(bodyBytes))
	req.Header.Set(csrfHeaderName, csrfToken)
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("import declarative status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 2. Declarative export
	reqExp := httptest.NewRequest(http.MethodGet, "/api/v1/system/declarative", nil)
	reqExp.AddCookie(cookie)
	recExp := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recExp, reqExp)
	if recExp.Code != http.StatusOK || !strings.Contains(recExp.Body.String(), "CF DNS") || !strings.Contains(recExp.Body.String(), "High CPU") {
		t.Fatalf("export declarative unexpected: status=%d body=%s", recExp.Code, recExp.Body.String())
	}

	// 3. RSS /feed.xml
	if _, err := c.CreateIncident(protocol.IncidentItem{
		Title:    "Tokyo Maintenance",
		Body:     "Scheduled network maintenance",
		Status:   "monitoring",
		Severity: "warning",
	}); err != nil {
		t.Fatalf("create incident: %v", err)
	}
	reqRSS := httptest.NewRequest(http.MethodGet, "/feed.xml", nil)
	recRSS := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recRSS, reqRSS)
	if recRSS.Code != http.StatusOK || !strings.Contains(recRSS.Body.String(), "<rss version=\"2.0\">") || !strings.Contains(recRSS.Body.String(), "Tokyo Maintenance") {
		t.Fatalf("rss feed unexpected: status=%d body=%s", recRSS.Code, recRSS.Body.String())
	}

	// 4. iCal /api/v1/nodes/calendar.ics
	node, _, err := c.EnrollNode(protocol.AgentHello{
		Name:  "expiry-node",
		Group: "prod",
	}, "198.51.100.10")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	expTS := time.Date(2027, 3, 15, 0, 0, 0, 0, time.UTC).Unix()
	if _, _, err := c.UpdateNode(node.ID, core.NodePatch{ExpiredAt: &expTS}); err != nil {
		t.Fatalf("update node expiry: %v", err)
	}
	h.InvalidateNodesCache()

	reqICS := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/calendar.ics", nil)
	reqICS.AddCookie(cookie)
	recICS := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recICS, reqICS)
	if recICS.Code != http.StatusOK || !strings.Contains(recICS.Body.String(), "BEGIN:VCALENDAR") || !strings.Contains(recICS.Body.String(), "20270315") {
		t.Fatalf("ical feed unexpected: status=%d body=%s", recICS.Code, recICS.Body.String())
	}
}

func TestDeclarativeImportBatchAndCacheInvalidation(t *testing.T) {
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

	sessionToken, _, _, err := c.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Beacon Test",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: sessionToken}
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessionToken)

	doImport := func(cfg DeclarativeConfig) map[string]any {
		t.Helper()
		raw, _ := json.Marshal(cfg)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/system/declarative", bytes.NewReader(raw))
		req.Header.Set(csrfHeaderName, csrfToken)
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("import status=%d body=%s", rec.Code, rec.Body.String())
		}
		var env struct {
			Data map[string]any `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		return env.Data
	}

	// Warm probesCache.
	if _, err := c.ListProbes(); err != nil {
		t.Fatalf("ListProbes warm: %v", err)
	}
	genBefore := c.ProbesCacheGen()
	queriesBefore := c.ProbeListQueryCount()

	// 1. All-invalid import must return 0 upserts and NOT invalidate probesCache.
	resEmpty := doImport(DeclarativeConfig{
		Version: 1,
		Probes: []protocol.ProbeTask{
			{Name: "   ", Target: "1.1.1.1:443"},
			{Name: "No Target", Target: "   "},
		},
		AlertRules: []protocol.AlertRule{
			{Name: "", Metric: "cpu"},
			{Name: "Bad Metric", Metric: "not_a_real_metric"},
		},
	})
	if resEmpty["probes_upserted"] != float64(0) || resEmpty["rules_upserted"] != float64(0) {
		t.Fatalf("expected 0 upserts on all-invalid import, got %+v", resEmpty)
	}
	if c.ProbesCacheGen() != genBefore {
		t.Fatalf("expected probesCacheGen unchanged on all-invalid import, got delta=%d", c.ProbesCacheGen()-genBefore)
	}
	if _, err := c.ListProbes(); err != nil {
		t.Fatalf("ListProbes after invalid import: %v", err)
	}
	if c.ProbeListQueryCount() != queriesBefore {
		t.Fatalf("expected warm cache hit after invalid import, got query delta=%d", c.ProbeListQueryCount()-queriesBefore)
	}

	// 2. Multi-probe + multi-rule import with duplicates invalidates probesCache exactly once.
	origCreatedAt := int64(1700001234)
	probes := make([]protocol.ProbeTask, 0, 22)
	for i := 0; i < 20; i++ {
		probes = append(probes, protocol.ProbeTask{
			ID:          fmt.Sprintf("decl-probe-%02d", i),
			Name:        fmt.Sprintf("Decl Probe %d", i),
			Kind:        "TCP",
			Target:      fmt.Sprintf("198.51.100.%d:443", i+1),
			IPFamily:    "IPv4",
			IntervalSec: 0,
			TimeoutMs:   0,
			Enabled:     true,
			CreatedAt:   origCreatedAt,
		})
	}
	// Duplicate ID in same import + invalid entry.
	probes = append(probes,
		protocol.ProbeTask{
			ID:        "decl-probe-00",
			Name:      "Decl Probe 0 Overridden",
			Kind:      "http",
			Target:    "https://example.com",
			Enabled:   false,
			CreatedAt: origCreatedAt + 999,
		},
		protocol.ProbeTask{Name: "", Target: "ignored"},
	)

	rules := []protocol.AlertRule{
		{ID: "decl-rule-1", Name: "Rule 1", Metric: "cpu", Operator: "invalid-op", Threshold: 85, DurationSec: -5, Enabled: true},
		{ID: "decl-rule-1", Name: "Rule 1 Final", Metric: "cpu", Operator: "gt", Threshold: 92, DurationSec: 45, Enabled: true},
		{Name: "Rule Auto ID", Metric: "ram", Operator: "gte", Threshold: 80, DurationSec: 30, Enabled: true},
		{Name: "Invalid Metric Rule", Metric: "bogus"},
	}

	genBefore = c.ProbesCacheGen()
	resBulk := doImport(DeclarativeConfig{Version: 1, Probes: probes, AlertRules: rules})
	if resBulk["probes_upserted"] != float64(21) || resBulk["rules_upserted"] != float64(3) {
		t.Fatalf("unexpected bulk import counts: %+v", resBulk)
	}
	if c.ProbesCacheGen() != genBefore+1 {
		t.Fatalf("expected probesCache to invalidate exactly once per import, got delta=%d", c.ProbesCacheGen()-genBefore)
	}

	p0, err := c.GetProbe("decl-probe-00")
	if err != nil || p0 == nil {
		t.Fatalf("GetProbe decl-probe-00: err=%v p=%+v", err, p0)
	}
	if p0.Name != "Decl Probe 0 Overridden" || p0.Kind != "http" || p0.Target != "https://example.com" || p0.Enabled {
		t.Fatalf("unexpected decl-probe-00: %+v", p0)
	}
	if p0.CreatedAt != origCreatedAt {
		t.Fatalf("expected decl-probe-00 created_at=%d preserved, got %d", origCreatedAt, p0.CreatedAt)
	}
	p1, err := c.GetProbe("decl-probe-01")
	if err != nil || p1 == nil || p1.Kind != "tcp" || p1.IPFamily != "ipv4" || p1.IntervalSec != 60 || p1.TimeoutMs != 3000 {
		t.Fatalf("unexpected normalized decl-probe-01: err=%v p=%+v", err, p1)
	}

	// 3. Second import updating existing probe preserves created_at and invalidates cache once.
	genBefore = c.ProbesCacheGen()
	resUpdate := doImport(DeclarativeConfig{
		Version: 1,
		Probes: []protocol.ProbeTask{
			{ID: "decl-probe-01", Name: "Decl Probe 1 Updated", Kind: "tls", Target: "1.1.1.1:853", Enabled: true},
		},
	})
	if resUpdate["probes_upserted"] != float64(1) {
		t.Fatalf("unexpected update import counts: %+v", resUpdate)
	}
	if c.ProbesCacheGen() != genBefore+1 {
		t.Fatalf("expected 1 probesCache invalidation on update import, got delta=%d", c.ProbesCacheGen()-genBefore)
	}
	p1After, err := c.GetProbe("decl-probe-01")
	if err != nil || p1After == nil || p1After.Name != "Decl Probe 1 Updated" || p1After.CreatedAt != origCreatedAt {
		t.Fatalf("expected decl-probe-01 updated with preserved created_at=%d, got err=%v p=%+v", origCreatedAt, err, p1After)
	}
}

func TestNodesBatchTrafficResetDay(t *testing.T) {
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

	sessionToken, _, _, err := c.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Beacon Test",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: sessionToken}
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessionToken)

	ids := make([]string, 0, 5)
	for i := 0; i < 5; i++ {
		n, _, err := c.EnrollNode(protocol.AgentHello{Name: fmt.Sprintf("reset-node-%d", i)}, "198.51.100.1")
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		ids = append(ids, n.ID)
		used := int64(1024 * (i + 1))
		if err := h.CalibrateTrafficDirectional(n.ID, &used, nil, nil, "sum", 1); err != nil {
			t.Fatalf("CalibrateTrafficDirectional %d: %v", i, err)
		}
	}

	newResetDay := 15
	body, _ := json.Marshal(core.NodeBatchPatch{
		IDs:             ids,
		TrafficResetDay: &newResetDay,
	})
	req := httptest.NewRequest(http.MethodPatch, "/api/v1/nodes/batch", bytes.NewReader(body))
	req.Header.Set(csrfHeaderName, csrfToken)
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/v1/nodes/batch status=%d body=%s", rec.Code, rec.Body.String())
	}

	expectedPK := traffic.PeriodKey(time.Now(), newResetDay)
	ledgers, err := c.LoadTrafficLedgers()
	if err != nil {
		t.Fatalf("LoadTrafficLedgers: %v", err)
	}
	for _, id := range ids {
		l, ok := ledgers[id]
		if !ok {
			t.Fatalf("missing ledger for node %s", id)
		}
		if l.PeriodKey != expectedPK {
			t.Fatalf("node %s period_key=%q, want %q", id, l.PeriodKey, expectedPK)
		}
	}
}

func BenchmarkImportDeclarativeBulk(b *testing.B) {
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

	sessionToken, _, _, err := c.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Beacon Bench",
	}, time.Hour)
	if err != nil {
		b.Fatalf("setup: %v", err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: sessionToken}

	reqCSRF := httptest.NewRequest(http.MethodGet, "/api/v1/auth/csrf", nil)
	reqCSRF.AddCookie(cookie)
	recCSRF := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recCSRF, reqCSRF)
	if recCSRF.Code != http.StatusOK {
		b.Fatalf("GET /api/v1/auth/csrf status=%d body=%s", recCSRF.Code, recCSRF.Body.String())
	}
	var csrfEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	if err := json.Unmarshal(recCSRF.Body.Bytes(), &csrfEnv); err != nil || !csrfEnv.OK || csrfEnv.Data.CSRFToken == "" {
		b.Fatalf("unexpected csrf token response: %s", recCSRF.Body.String())
	}
	csrfToken := csrfEnv.Data.CSRFToken

	cfg := DeclarativeConfig{Version: 1}
	for i := 0; i < 50; i++ {
		cfg.Probes = append(cfg.Probes, protocol.ProbeTask{
			ID:          fmt.Sprintf("bench-decl-probe-%03d", i),
			Name:        fmt.Sprintf("Bench Probe %d", i),
			Kind:        "tcp",
			Target:      fmt.Sprintf("198.51.100.%d:443", i+1),
			IntervalSec: 30,
			TimeoutMs:   2000,
			Enabled:     true,
		})
		cfg.AlertRules = append(cfg.AlertRules, protocol.AlertRule{
			ID:          fmt.Sprintf("bench-decl-rule-%03d", i),
			Name:        fmt.Sprintf("Bench Rule %d", i),
			Metric:      "cpu",
			Operator:    "gte",
			Threshold:   90,
			DurationSec: 60,
			Enabled:     true,
		})
	}
	payload, _ := json.Marshal(cfg)
	handler := srv.Handler()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/system/declarative", bytes.NewReader(payload))
		req.Header.Set(csrfHeaderName, csrfToken)
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("import status=%d body=%s", rec.Code, rec.Body.String())
		}
	}
}

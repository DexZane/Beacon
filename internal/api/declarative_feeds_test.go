package api

import (
	"bytes"
	"encoding/json"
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

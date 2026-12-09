package api

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestPrometheusMetricsAuthAndFormat(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer cs.Close()

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tss.Close()

	_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Test Beacon",
	}, sessionTTL)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}

	h := hub.New(cs, tss)
	defer h.Close()
	srv := NewServer(cs, tss, h, "")
	defer srv.Close()

	// 1. Unauthenticated /metrics must be rejected with 401
	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /metrics, got %d", rec.Code)
	}

	// 2. Read-only API token with metrics:read must succeed
	_, rawTok, err := cs.CreateAPIToken("prom-scraper", []string{scopeMetricsRead}, 0)
	if err != nil {
		t.Fatalf("create api token: %v", err)
	}
	req2 := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req2.Header.Set("Authorization", "Bearer "+rawTok)
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized /metrics, got %d: %s", rec2.Code, rec2.Body.String())
	}
	body := rec2.Body.String()
	if !strings.Contains(body, "beacon_alerts_firing_total") {
		t.Fatalf("expected beacon_alerts_firing_total in metrics output, got: %s", body)
	}
}

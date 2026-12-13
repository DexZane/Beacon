package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"beacon/internal/hub"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newTestServerWithEmbed(t *testing.T) (*Server, func()) {
	t.Helper()
	dir := t.TempDir()
	coreStore, err := core.OpenWithOptions(filepath.Join(dir, "core.db"), core.Options{LowMemory: true})
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	tsStore, err := ts.OpenWithOptions(filepath.Join(dir, "ts.db"), ts.Options{LowMemory: true})
	if err != nil {
		_ = coreStore.Close()
		t.Fatalf("open ts: %v", err)
	}
	h := hub.New(coreStore, tsStore)
	embedFS := fstest.MapFS{
		"index.html":        {Data: []byte("<!doctype html><title>Beacon</title>")},
		"fonts/allo.woff2":  {Data: []byte("fake-font-payload-bytes")},
		"assets/app-123.js": {Data: []byte("console.log('beacon');")},
	}
	srv := NewServer(coreStore, tsStore, h, "", embedFS)
	cleanup := func() {
		srv.Close()
		h.Close()
		_ = tsStore.Close()
		_ = coreStore.Close()
	}
	return srv, cleanup
}

func TestHealthzAndReadyzEndpoints(t *testing.T) {
	srv, cleanup := newTestServerWithEmbed(t)
	defer cleanup()

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected /healthz 200, got %d", rec.Code)
	}
	var health struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode /healthz: %v", err)
	}
	if !health.OK || health.Data["status"] != "ok" {
		t.Fatalf("unexpected /healthz payload: %+v", health)
	}

	req2 := httptest.NewRequest(http.MethodGet, "/readyz", nil)
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected /readyz 200, got %d body=%s", rec2.Code, rec2.Body.String())
	}
	var ready struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &ready); err != nil {
		t.Fatalf("decode /readyz: %v", err)
	}
	if !ready.OK || ready.Data["status"] != "ready" {
		t.Fatalf("unexpected /readyz payload: %+v", ready)
	}
}

func TestEmbeddedStaticETagAndNotModified(t *testing.T) {
	srv, cleanup := newTestServerWithEmbed(t)
	defer cleanup()

	req1 := httptest.NewRequest(http.MethodGet, "/fonts/allo.woff2", nil)
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 for font, got %d", rec1.Code)
	}
	etag := rec1.Header().Get("ETag")
	if !strings.HasPrefix(etag, `W/"`) {
		t.Fatalf("expected weak ETag, got %q", etag)
	}

	req2 := httptest.NewRequest(http.MethodGet, "/fonts/allo.woff2", nil)
	req2.Header.Set("If-None-Match", etag)
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching ETag, got %d", rec2.Code)
	}
	if rec2.Body.Len() != 0 {
		t.Fatalf("expected empty body on 304, got %d bytes", rec2.Body.Len())
	}
}

func TestHTTPSAwareCSPTightening(t *testing.T) {
	srv, cleanup := newTestServerWithEmbed(t)
	defer cleanup()
	if err := srv.SetTrustedProxies([]string{"127.0.0.1/32"}); err != nil {
		t.Fatalf("set trusted proxies: %v", err)
	}

	httpReq := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	httpRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(httpRec, httpReq)
	httpCSP := httpRec.Header().Get("Content-Security-Policy")
	if !strings.Contains(httpCSP, "img-src 'self' data: blob: https: http:") {
		t.Fatalf("expected HTTP CSP to allow http: img-src, got %q", httpCSP)
	}

	httpsReq := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	httpsReq.RemoteAddr = "127.0.0.1:12345"
	httpsReq.Header.Set("X-Forwarded-Proto", "https")
	httpsRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(httpsRec, httpsReq)
	httpsCSP := httpsRec.Header().Get("Content-Security-Policy")
	if strings.Contains(httpsCSP, "img-src 'self' data: blob: https: http:") {
		t.Fatalf("expected HTTPS CSP to exclude http: img-src, got %q", httpsCSP)
	}
	if !strings.Contains(httpsCSP, "img-src 'self' data: blob: https:;") {
		t.Fatalf("expected HTTPS CSP to restrict img-src to https:, got %q", httpsCSP)
	}
}

func TestPrometheusSelfMonitoringMetrics(t *testing.T) {
	srv, cleanup := newTestServerWithEmbed(t)
	defer cleanup()

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	srv.handlePrometheusMetrics(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected /metrics 200, got %d", rec.Code)
	}
	body := rec.Body.String()
	for _, metric := range []string{
		"beacon_server_agents_online ",
		"beacon_server_ws_streams ",
		"beacon_server_ts_buffer_len ",
		`beacon_server_db_bytes{db="core"} `,
		`beacon_server_db_bytes{db="ts"} `,
	} {
		if !strings.Contains(body, metric) {
			t.Fatalf("expected Prometheus output to contain %q", metric)
		}
	}
}

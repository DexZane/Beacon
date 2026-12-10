package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGzipMiddlewareCompressesJSONAndJS(t *testing.T) {
	payload := strings.Repeat(`{"ok":true,"node":"tokyo-01","cpu":12.5}`, 20)
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(payload))
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("expected Content-Encoding=gzip, got %q", got)
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary to contain Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}
	if rec.Body.Len() >= len(payload) {
		t.Fatalf("expected compressed body smaller than %d, got %d", len(payload), rec.Body.Len())
	}

	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer zr.Close()
	raw, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("read gunzipped: %v", err)
	}
	if string(raw) != payload {
		t.Fatalf("gunzipped payload mismatch")
	}
}

func TestGzipMiddlewareSkipsNonCompressibleAndExcludedPaths(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/binary" {
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write([]byte("raw-binary-data"))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: ok\n\n"))
	}))

	for _, path := range []string{"/binary", "/api/v1/stream", "/branding/bg.mp4", "/api/v1/system/backup"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if got := rec.Header().Get("Content-Encoding"); got != "" {
			t.Fatalf("path %s should not be gzipped, got Content-Encoding=%q", path, got)
		}
	}
}

func TestStaticCacheControlHeaders(t *testing.T) {
	cases := []struct {
		rel  string
		want string
	}{
		{"assets/index-abc123.js", "public, max-age=31536000, immutable"},
		{"assets/style-def456.css", "public, max-age=31536000, immutable"},
		{"index.html", "no-cache"},
		{"", "no-cache"},
		{"favicon.svg", "public, max-age=3600"},
	}
	for _, tc := range cases {
		rec := httptest.NewRecorder()
		setStaticCacheControl(rec, tc.rel)
		if got := rec.Header().Get("Cache-Control"); got != tc.want {
			t.Fatalf("rel=%q: want Cache-Control=%q, got %q", tc.rel, tc.want, got)
		}
	}
}

package probe

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestHTTPAndTCPProbes(t *testing.T) {
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer httpSrv.Close()

	latHTTP := Run(protocol.AgentProbeSpec{
		ID:        "p-http",
		Kind:      "http",
		Target:    httpSrv.URL,
		TimeoutMs: 2000,
	})
	if latHTTP <= 0 {
		t.Fatalf("expected positive HTTP probe latency, got %v", latHTTP)
	}

	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer errSrv.Close()

	if lat := Run(protocol.AgentProbeSpec{
		ID:        "p-http-500",
		Kind:      "http",
		Target:    errSrv.URL,
		TimeoutMs: 2000,
	}); lat != -1 {
		t.Fatalf("expected -1 for HTTP 500, got %v", lat)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("tcp listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	latTCP := Run(protocol.AgentProbeSpec{
		ID:        "p-tcp",
		Kind:      "tcp",
		Target:    ln.Addr().String(),
		TimeoutMs: 2000,
	})
	if latTCP <= 0 {
		t.Fatalf("expected positive TCP probe latency, got %v", latTCP)
	}
}

func TestExtractHostAndHelpers(t *testing.T) {
	cases := map[string]string{
		"https://example.com:8443/path": "example.com",
		"http://1.1.1.1/health":         "1.1.1.1",
		"[2001:db8::1]:443":             "2001:db8::1",
		"[2001:db8::1]":                 "2001:db8::1",
		" 8.8.8.8 ":                     "8.8.8.8",
	}
	for in, want := range cases {
		if got := extractHost(in); got != want {
			t.Errorf("extractHost(%q) = %q, want %q", in, got, want)
		}
	}

	if got := roundMs(10 * time.Microsecond); got != 0.1 {
		t.Fatalf("roundMs(10us) = %v, want 0.1", got)
	}
	if got := roundMs(12340 * time.Microsecond); got != 12.3 {
		t.Fatalf("roundMs(12.34ms) = %v, want 12.3", got)
	}
	if !isPermissionOrSocketErr(errors.New("operation not permitted")) {
		t.Fatalf("expected permission error to be detected")
	}
	if isPermissionOrSocketErr(errors.New("i/o timeout")) {
		t.Fatalf("timeout should not be treated as permission error")
	}
}

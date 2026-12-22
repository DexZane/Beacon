package probe

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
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

type countingListener struct {
	net.Listener
	accepts atomic.Int32
}

func (l *countingListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err == nil {
		l.accepts.Add(1)
	}
	return c, err
}

func TestRunHTTPAndTLSSingleHandshakeCertExtraction(t *testing.T) {
	// 1. HTTPS probe via RunContext extracts CertInfo in a single handshake.
	rawHTTPLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	httpLn := &countingListener{Listener: rawHTTPLn}
	httpsSrv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	httpsSrv.Listener = httpLn
	httpsSrv.StartTLS()
	defer httpsSrv.Close()

	roots := x509.NewCertPool()
	roots.AddCert(httpsSrv.Certificate())
	prevRoots := testRootCAs.Swap(roots)
	t.Cleanup(func() { testRootCAs.Store(prevRoots) })

	httpRes := RunContext(context.Background(), protocol.AgentProbeSpec{
		ID:        "p-https",
		Kind:      "http",
		Target:    httpsSrv.URL,
		TimeoutMs: 2000,
	})
	if httpRes.LatencyMs <= 0 {
		t.Fatalf("expected positive HTTPS latency, got %v", httpRes.LatencyMs)
	}
	if httpRes.CertInfo == nil || !httpRes.CertInfo.Valid || httpRes.CertInfo.Error != "" {
		t.Fatalf("expected valid CertInfo from HTTPS handshake, got %+v", httpRes.CertInfo)
	}
	wantDays := CertInfoFromX509(httpsSrv.Certificate(), time.Now()).DaysLeft
	if httpRes.CertInfo.DaysLeft != wantDays {
		t.Fatalf("HTTPS CertInfo.DaysLeft = %d, want %d", httpRes.CertInfo.DaysLeft, wantDays)
	}
	if got := httpLn.accepts.Load(); got != 1 {
		t.Fatalf("expected exactly 1 TLS handshake dial for runHTTP, got %d", got)
	}

	// 2. TLS probe via RunContext extracts CertInfo in a single handshake.
	rawTLSLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("tls listen: %v", err)
	}
	tlsCounter := &countingListener{Listener: rawTLSLn}
	tlsLn := tls.NewListener(tlsCounter, &tls.Config{
		Certificates: httpsSrv.TLS.Certificates,
		MinVersion:   tls.VersionTLS12,
	})
	defer tlsLn.Close()

	go func() {
		for {
			c, err := tlsLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				if tc, ok := conn.(*tls.Conn); ok {
					_ = tc.Handshake()
				}
			}(c)
		}
	}()

	tlsRes := RunContext(context.Background(), protocol.AgentProbeSpec{
		ID:        "p-tls",
		Kind:      "tls",
		Target:    rawTLSLn.Addr().String(),
		TimeoutMs: 2000,
	})
	if tlsRes.LatencyMs <= 0 {
		t.Fatalf("expected positive TLS latency, got %v", tlsRes.LatencyMs)
	}
	if tlsRes.CertInfo == nil || !tlsRes.CertInfo.Valid || tlsRes.CertInfo.Error != "" {
		t.Fatalf("expected valid CertInfo from TLS handshake, got %+v", tlsRes.CertInfo)
	}
	if tlsRes.CertInfo.DaysLeft != wantDays {
		t.Fatalf("TLS CertInfo.DaysLeft = %d, want %d", tlsRes.CertInfo.DaysLeft, wantDays)
	}
	if got := tlsCounter.accepts.Load(); got != 1 {
		t.Fatalf("expected exactly 1 TLS handshake dial for runTLS, got %d", got)
	}
}

func TestRunContextCancellation(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			// Hold connection open without responding.
			go func(conn net.Conn) {
				time.Sleep(5 * time.Second)
				_ = conn.Close()
			}(c)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()

	start := time.Now()
	res := RunContext(ctx, protocol.AgentProbeSpec{
		ID:        "p-cancel",
		Kind:      "http",
		Target:    "https://" + ln.Addr().String(),
		TimeoutMs: 5000,
	})
	elapsed := time.Since(start)

	if res.LatencyMs != -1 {
		t.Fatalf("expected -1 on cancelled probe, got %v", res.LatencyMs)
	}
	if elapsed > time.Second {
		t.Fatalf("expected prompt cancellation, took %v", elapsed)
	}
}

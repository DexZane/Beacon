package probe

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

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

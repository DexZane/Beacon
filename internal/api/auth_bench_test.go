package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newBenchServer(b *testing.B, lowMemory bool) (*Server, *core.Store, string, string, string, string) {
	b.Helper()
	dir := b.TempDir()
	cs, err := core.OpenWithOptions(filepath.Join(dir, "core.db"), core.Options{LowMemory: lowMemory})
	if err != nil {
		b.Fatalf("OpenWithOptions core: %v", err)
	}
	b.Cleanup(func() { _ = cs.Close() })

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("Open ts: %v", err)
	}
	b.Cleanup(func() { _ = tss.Close() })

	sessTok, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Bench Beacon",
		PublicViewMode: "minimal",
	}, sessionTTL)
	if err != nil {
		b.Fatalf("SetupInitialSystem: %v", err)
	}
	// Pre-populate session metadata so steady-state reads don't trigger metadata backfill writes.
	cs.TouchSessionMeta(core.HashToken(sessTok), "127.0.0.1", "BeaconBench/1.0")

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:   "bench-node-1",
		Group:  "prod",
		Region: "us-east",
		IPv4:   "198.51.100.10",
	}, "198.51.100.10")
	if err != nil {
		b.Fatalf("EnrollNode: %v", err)
	}

	_, rawBearer, err := cs.CreateAPIToken("bench-reader", []string{scopeNodesRead, scopeEventsRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		b.Fatalf("CreateAPIToken: %v", err)
	}
	// Warm last_used_at so steady-state Bearer reads stay in the 5-minute throttle window.
	if _, err := cs.ValidateAPIToken(rawBearer); err != nil {
		b.Fatalf("ValidateAPIToken warmup: %v", err)
	}

	h := hub.New(cs, tss)
	srv := NewServer(cs, tss, h, "")
	b.Cleanup(func() { srv.Close() })

	sessHash := core.HashToken(sessTok)
	csrfTok, err := srv.csrf.getOrCreate(sessHash, sessionTTL)
	if err != nil {
		b.Fatalf("csrf.getOrCreate: %v", err)
	}
	srv.stepUp.grant(sessHash, time.Hour)

	return srv, cs, sessTok, csrfTok, rawBearer, node.ID
}

func runParallelHTTPBench(b *testing.B, cs *core.Store, handler http.Handler, parallelism int, newReq func() *http.Request) {
	b.Helper()
	prevProcs := runtime.GOMAXPROCS(0)
	if prevProcs < 1 {
		prevProcs = 1
	}
	b.SetParallelism(max(1, parallelism/prevProcs))
	if parallelism > 0 && prevProcs > parallelism {
		// Pin GOMAXPROCS temporarily isn't needed; use exact goroutine count via SetParallelism when possible.
		b.SetParallelism(1)
	}
	waitBefore := cs.DBStats().WaitCount
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, newReq())
			if rec.Code != http.StatusOK {
				b.Fatalf("unexpected status %d: %s", rec.Code, rec.Body.String())
			}
		}
	})
	b.StopTimer()
	waitDelta := cs.DBStats().WaitCount - waitBefore
	b.ReportMetric(float64(waitDelta)/float64(b.N), "waits/op")
}

func BenchmarkAuthHandlers(b *testing.B) {
	modes := []struct {
		name      string
		lowMemory bool
	}{
		{name: "Default4Conn", lowMemory: false},
		{name: "LowMemory2Conn", lowMemory: true},
	}

	for _, mode := range modes {
		b.Run(mode.name, func(b *testing.B) {
			b.Run("CookieGETNodes", func(b *testing.B) {
				srv, cs, sessTok, _, _, _ := newBenchServer(b, mode.lowMemory)
				handler := srv.Handler()
				runParallelHTTPBench(b, cs, handler, 4, func() *http.Request {
					req := httptest.NewRequest(http.MethodGet, "http://example.local/api/v1/nodes", nil)
					req.RemoteAddr = "127.0.0.1:12345"
					req.Header.Set("User-Agent", "BeaconBench/1.0")
					req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
					return req
				})
			})

			b.Run("CookieStepUpTOTPSetup", func(b *testing.B) {
				srv, cs, sessTok, csrfTok, _, _ := newBenchServer(b, mode.lowMemory)
				handler := srv.Handler()
				runParallelHTTPBench(b, cs, handler, 4, func() *http.Request {
					req := httptest.NewRequest(http.MethodPost, "http://example.local/api/v1/auth/totp/setup", bytes.NewReader([]byte(`{}`)))
					req.RemoteAddr = "127.0.0.1:12345"
					req.Header.Set("User-Agent", "BeaconBench/1.0")
					req.Header.Set("Origin", "http://example.local")
					req.Header.Set("X-Beacon-Request", "1")
					req.Header.Set(csrfHeaderName, csrfTok)
					req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
					return req
				})
			})

			b.Run("BearerGETNodes", func(b *testing.B) {
				srv, cs, _, _, rawBearer, _ := newBenchServer(b, mode.lowMemory)
				handler := srv.Handler()
				runParallelHTTPBench(b, cs, handler, 4, func() *http.Request {
					req := httptest.NewRequest(http.MethodGet, "http://example.local/api/v1/nodes", nil)
					req.RemoteAddr = "127.0.0.1:12345"
					req.Header.Set("Authorization", "Bearer "+rawBearer)
					return req
				})
			})
		})
	}
}

package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newM13TestServer(t *testing.T) (*Server, *core.Store, string) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	t.Cleanup(func() { _ = tss.Close() })

	h := hub.New(cs, tss)
	t.Cleanup(func() { h.Close() })

	srv := NewServer(cs, tss, h, "")
	t.Cleanup(func() { srv.Close() })

	sessToken, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "Password123!",
		SiteName: "Beacon Test",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	return srv, cs, sessToken
}

func TestStrictEqualHostAndDevCORS(t *testing.T) {
	if !equalHost("localhost:8080", "localhost:8080", false) {
		t.Fatalf("exact host:port should match")
	}
	if equalHost("localhost:5173", "localhost:8080", false) {
		t.Fatalf("cross-port localhost must be rejected when allowDevCORS=false")
	}
	if equalHost("127.0.0.1:3000", "localhost:8080", false) {
		t.Fatalf("cross-port loopback must be rejected when allowDevCORS=false")
	}
	if !equalHost("localhost:5173", "localhost:8080", true) {
		t.Fatalf("cross-port localhost should be allowed when allowDevCORS=true")
	}
	if equalHost("evil.example:8080", "localhost:8080", true) {
		t.Fatalf("non-loopback host must always be rejected")
	}
}

func TestBrowserCSRFAntiHeaderEnforcement(t *testing.T) {
	srv, _, sessToken := newM13TestServer(t)
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessToken)

	// Browser mutating request with Origin + Cookie but WITHOUT X-Beacon-Request: 1 -> 403
	req := httptest.NewRequest(http.MethodPatch, "http://localhost:8080/api/v1/settings", bytes.NewBufferString(`{"site_name":"Hack"}`))
	req.Host = "localhost:8080"
	req.Header.Set("Origin", "http://localhost:8080")
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without X-Beacon-Request header, got %d: %s", rec.Code, rec.Body.String())
	}

	// Same request WITH X-Beacon-Request: 1 and valid CSRF token -> 200
	req2 := httptest.NewRequest(http.MethodPatch, "http://localhost:8080/api/v1/settings", bytes.NewBufferString(`{"site_name":"Beacon OK"}`))
	req2.Host = "localhost:8080"
	req2.Header.Set("Origin", "http://localhost:8080")
	req2.Header.Set("X-Beacon-Request", "1")
	req2.Header.Set(csrfHeaderName, csrfToken)
	req2.Header.Set("Content-Type", "application/json")
	req2.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 with X-Beacon-Request header, got %d: %s", rec2.Code, rec2.Body.String())
	}

	// Cross-port localhost Origin rejected by default -> 403
	req3 := httptest.NewRequest(http.MethodPatch, "http://localhost:8080/api/v1/settings", bytes.NewBufferString(`{"site_name":"CrossPort"}`))
	req3.Host = "localhost:8080"
	req3.Header.Set("Origin", "http://localhost:5173")
	req3.Header.Set("X-Beacon-Request", "1")
	req3.Header.Set(csrfHeaderName, csrfToken)
	req3.Header.Set("Content-Type", "application/json")
	req3.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	rec3 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-port localhost origin by default, got %d", rec3.Code)
	}
}

func TestTerminalTicketStepUpAndSingleUse(t *testing.T) {
	srv, cs, sessToken := newM13TestServer(t)
	srv.SetRequireStepUp(true)
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessToken)

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Type: "agent.hello",
		Name: "test-node",
	}, "1.2.3.4")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}

	// 1. Request terminal ticket before Step-Up -> 403 STEP_UP_REQUIRED
	req := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/v1/nodes/"+node.ID+"/terminal/ticket", nil)
	req.Host = "localhost:8080"
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfToken)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), errCodeStepUp) {
		t.Fatalf("expected 403 STEP_UP_REQUIRED, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. Complete Step-Up with admin password
	suReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/v1/auth/step-up", bytes.NewBufferString(`{"password":"Password123!"}`))
	suReq.Host = "localhost:8080"
	suReq.Header.Set("X-Beacon-Request", "1")
	suReq.Header.Set(csrfHeaderName, csrfToken)
	suReq.Header.Set("Content-Type", "application/json")
	suReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	suRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(suRec, suReq)
	if suRec.Code != http.StatusOK {
		t.Fatalf("step-up failed: %d %s", suRec.Code, suRec.Body.String())
	}

	// 3. Request terminal ticket after Step-Up -> 200 with ticket
	tReq := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/v1/nodes/"+node.ID+"/terminal/ticket", nil)
	tReq.Host = "localhost:8080"
	tReq.Header.Set("X-Beacon-Request", "1")
	tReq.Header.Set(csrfHeaderName, csrfToken)
	tReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	tRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(tRec, tReq)
	if tRec.Code != http.StatusOK {
		t.Fatalf("expected 200 ticket, got %d: %s", tRec.Code, tRec.Body.String())
	}
	var resp struct {
		OK   bool `json:"ok"`
		Data struct {
			Ticket string `json:"ticket"`
		} `json:"data"`
	}
	if err := json.Unmarshal(tRec.Body.Bytes(), &resp); err != nil || resp.Data.Ticket == "" {
		t.Fatalf("invalid ticket response: %s", tRec.Body.String())
	}

	// 4. Terminal WS without ticket -> 403
	wsNoTkt := httptest.NewRequest(http.MethodGet, "http://localhost:8080/ws/terminal/"+node.ID, nil)
	wsNoTkt.Host = "localhost:8080"
	wsNoTkt.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
	wsRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(wsRec, wsNoTkt)
	if wsRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without terminal ticket, got %d", wsRec.Code)
	}

	// 5. Consume ticket once succeeds; second consume fails (single-use)
	sessHash := core.HashToken(sessToken)
	if !srv.terminalTickets.consume(resp.Data.Ticket, node.ID, sessHash, time.Now()) {
		t.Fatalf("expected first ticket consume to succeed")
	}
	if srv.terminalTickets.consume(resp.Data.Ticket, node.ID, sessHash, time.Now()) {
		t.Fatalf("expected second ticket consume to fail (single-use)")
	}
}

func TestUploadedBrandingSandboxCSP(t *testing.T) {
	srv, cs, _ := newM13TestServer(t)
	brandingDir := filepath.Join(cs.DataDir(), "branding")
	if err := os.MkdirAll(brandingDir, 0o700); err != nil {
		t.Fatalf("mkdir branding: %v", err)
	}
	imgPath := filepath.Join(brandingDir, "upload-test.png")
	// Minimal PNG header
	if err := os.WriteFile(imgPath, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o600); err != nil {
		t.Fatalf("write png: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "http://localhost:8080/branding/upload-test.png", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 serving uploaded branding, got %d", rec.Code)
	}
	if csp := rec.Header().Get("Content-Security-Policy"); csp != "default-src 'none'; sandbox" {
		t.Fatalf("expected sandbox CSP on uploaded branding, got %q", csp)
	}
}

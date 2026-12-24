package api

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newTestHardeningServer(t *testing.T) (*Server, *core.Store, string) {
	t.Helper()
	dir := t.TempDir()
	coreStore, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	t.Cleanup(func() { _ = coreStore.Close() })

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	t.Cleanup(func() { _ = tsStore.Close() })

	h := hub.New(coreStore, tsStore)
	t.Cleanup(h.Close)

	sessTok, _, _, err := coreStore.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "test-admin-pass-2026",
		SiteName: "Beacon Test",
	}, 24*time.Hour)
	if err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	srv := NewServer(coreStore, tsStore, h, "")
	t.Cleanup(srv.Close)
	return srv, coreStore, sessTok
}

func fetchTestCSRFToken(t *testing.T, handler http.Handler, sessTok string) string {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/csrf", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/auth/csrf status=%d body=%s", rec.Code, rec.Body.String())
	}
	var env protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || !env.OK || env.Data.CSRFToken == "" {
		t.Fatalf("unexpected csrf token response: %s", rec.Body.String())
	}
	return env.Data.CSRFToken
}

func TestHardening_EnrollAndNodeTokenRotateAPI(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/enroll-token/rotate", strings.NewReader(`{"ttl_sec":600,"max_uses":3}`))
	req.Host = "beacon.local"
	req.Header.Set("Origin", "http://beacon.local")
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfTok)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("rotate enroll token status=%d body=%s", rec.Code, rec.Body.String())
	}
	var env struct {
		OK   bool `json:"ok"`
		Data struct {
			Token     string `json:"enroll_token"`
			ExpiresAt int64  `json:"expires_at"`
			MaxUses   int    `json:"max_uses"`
			UseCount  int    `json:"use_count"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || !env.OK || env.Data.Token == "" || env.Data.MaxUses != 3 || env.Data.ExpiresAt == 0 {
		t.Fatalf("unexpected enroll rotate response: %s", rec.Body.String())
	}

	node, oldTok, err := coreStore.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "node-alpha",
		Group: "prod",
	}, "192.0.2.1")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}

	rotReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+node.ID+"/token/rotate", nil)
	rotReq.Host = "beacon.local"
	rotReq.Header.Set("Origin", "http://beacon.local")
	rotReq.Header.Set("X-Beacon-Request", "1")
	rotReq.Header.Set(csrfHeaderName, csrfTok)
	rotReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	rotRec := httptest.NewRecorder()
	handler.ServeHTTP(rotRec, rotReq)
	if rotRec.Code != http.StatusOK {
		t.Fatalf("rotate node token status=%d body=%s", rotRec.Code, rotRec.Body.String())
	}
	if found, _ := coreStore.FindNodeByToken(oldTok); found != nil {
		t.Fatalf("expected old node token to be revoked after rotation")
	}
}

func TestHardening_StepUpAuthFlow(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	srv.SetRequireStepUp(true)
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	node, _, err := coreStore.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "node-stepup",
		Group: "prod",
	}, "192.0.2.2")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+node.ID+"/token/rotate", nil)
	req.Host = "beacon.local"
	req.Header.Set("Origin", "http://beacon.local")
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfTok)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), errCodeStepUp) {
		t.Fatalf("expected 403 STEP_UP_REQUIRED before step-up, got %d body=%s", rec.Code, rec.Body.String())
	}

	badStepReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/step-up", strings.NewReader(`{"password":"wrong-password"}`))
	badStepReq.Host = "beacon.local"
	badStepReq.Header.Set("Origin", "http://beacon.local")
	badStepReq.Header.Set("X-Beacon-Request", "1")
	badStepReq.Header.Set(csrfHeaderName, csrfTok)
	badStepReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	badStepRec := httptest.NewRecorder()
	handler.ServeHTTP(badStepRec, badStepReq)
	if badStepRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong step-up password, got %d", badStepRec.Code)
	}

	okStepReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/step-up", strings.NewReader(`{"password":"test-admin-pass-2026"}`))
	okStepReq.Host = "beacon.local"
	okStepReq.Header.Set("Origin", "http://beacon.local")
	okStepReq.Header.Set("X-Beacon-Request", "1")
	okStepReq.Header.Set(csrfHeaderName, csrfTok)
	okStepReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	okStepRec := httptest.NewRecorder()
	handler.ServeHTTP(okStepRec, okStepReq)
	if okStepRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid step-up, got %d body=%s", okStepRec.Code, okStepRec.Body.String())
	}

	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+node.ID+"/token/rotate", nil)
	req2.Host = "beacon.local"
	req2.Header.Set("Origin", "http://beacon.local")
	req2.Header.Set("X-Beacon-Request", "1")
	req2.Header.Set(csrfHeaderName, csrfTok)
	req2.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 after step-up, got %d body=%s", rec2.Code, rec2.Body.String())
	}
}

func TestHardening_StepUpBatchOpsAndNodeUpgrade(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	srv.SetRequireStepUp(true)
	handler := srv.Handler()

	node, _, err := coreStore.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "node-stepup-ops",
		Group: "prod",
	}, "192.0.2.3")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}

	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	doPost := func(path, payload string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(payload))
		req.Host = "beacon.local"
		req.Header.Set("Origin", "http://beacon.local")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Beacon-Request", "1")
		req.Header.Set(csrfHeaderName, csrfTok)
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	restartPayload := `{"ids":["` + node.ID + `"],"action":"service_restart","target":"nginx"}`
	restartRec := doPost("/api/v1/nodes/batch-ops", restartPayload)
	if restartRec.Code != http.StatusForbidden || !strings.Contains(restartRec.Body.String(), errCodeStepUp) {
		t.Fatalf("expected 403 STEP_UP_REQUIRED for batch-ops service_restart before step-up, got %d body=%s", restartRec.Code, restartRec.Body.String())
	}

	paddedRestartPayload := `{"ids":["` + node.ID + `"],"action":" SERVICE_RESTART ","target":"nginx"}`
	paddedRestartRec := doPost("/api/v1/nodes/batch-ops", paddedRestartPayload)
	if paddedRestartRec.Code != http.StatusForbidden || !strings.Contains(paddedRestartRec.Body.String(), errCodeStepUp) {
		t.Fatalf("expected 403 STEP_UP_REQUIRED for padded/uppercase batch-ops service_restart before step-up, got %d body=%s", paddedRestartRec.Code, paddedRestartRec.Body.String())
	}

	uptimePayload := `{"ids":["` + node.ID + `"],"action":"uptime"}`
	uptimeRec := doPost("/api/v1/nodes/batch-ops", uptimePayload)
	if uptimeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for read-only batch-ops uptime without step-up, got %d body=%s", uptimeRec.Code, uptimeRec.Body.String())
	}

	upgradePayload := `{"version":"v0.0.1","url":"https://example.invalid/agent","sha256":"0000000000000000000000000000000000000000000000000000000000000000"}`
	upgradeRec := doPost("/api/v1/nodes/"+node.ID+"/upgrade", upgradePayload)
	if upgradeRec.Code != http.StatusForbidden || !strings.Contains(upgradeRec.Body.String(), errCodeStepUp) {
		t.Fatalf("expected 403 STEP_UP_REQUIRED for node upgrade before step-up, got %d body=%s", upgradeRec.Code, upgradeRec.Body.String())
	}

	stepRec := doPost("/api/v1/auth/step-up", `{"password":"test-admin-pass-2026"}`)
	if stepRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid step-up, got %d body=%s", stepRec.Code, stepRec.Body.String())
	}

	restartAfterRec := doPost("/api/v1/nodes/batch-ops", restartPayload)
	if restartAfterRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for batch-ops service_restart after step-up, got %d body=%s", restartAfterRec.Code, restartAfterRec.Body.String())
	}

	upgradeAfterRec := doPost("/api/v1/nodes/"+node.ID+"/upgrade", upgradePayload)
	if upgradeAfterRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 (offline node past step-up) for node upgrade after step-up, got %d body=%s", upgradeAfterRec.Code, upgradeAfterRec.Body.String())
	}
}

func TestHardening_PublicRateLimitAndWSTracker(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	srv.publicLimiter = newPublicRateLimiter(60, 2, 100)
	handler := srv.Handler()

	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
		req.RemoteAddr = "198.51.100.7:12345"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if i <= 2 && rec.Code != http.StatusOK {
			t.Fatalf("req %d expected 200, got %d", i, rec.Code)
		}
		if i == 3 {
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("req 3 expected 429, got %d", rec.Code)
			}
			if rec.Header().Get("Retry-After") == "" {
				t.Fatalf("expected Retry-After header on 429")
			}
		}
	}

	adminReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	adminReq.RemoteAddr = "198.51.100.7:12345"
	adminReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	adminRec := httptest.NewRecorder()
	handler.ServeHTTP(adminRec, adminReq)
	if adminRec.Code != http.StatusOK {
		t.Fatalf("expected admin request to bypass public rate limiter, got %d", adminRec.Code)
	}

	// Invalid Bearer tokens must not bypass publicLimiter on /api/v1/incidents or /api/v1/stream.
	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/incidents", nil)
		req.RemoteAddr = "198.51.100.8:12345"
		req.Header.Set("Authorization", "Bearer invalid")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if i <= 2 && rec.Code != http.StatusOK {
			t.Fatalf("invalid bearer incidents req %d expected 200, got %d", i, rec.Code)
		}
		if i == 3 {
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("invalid bearer incidents req 3 expected 429, got %d", rec.Code)
			}
			if rec.Header().Get("Retry-After") == "" {
				t.Fatalf("expected Retry-After header on 429 for invalid bearer incidents")
			}
		}
	}

	emptyBearerReq := httptest.NewRequest(http.MethodGet, "/api/v1/incidents", nil)
	emptyBearerReq.RemoteAddr = "198.51.100.8:12345"
	emptyBearerReq.Header.Set("Authorization", "Bearer   ")
	emptyBearerRec := httptest.NewRecorder()
	handler.ServeHTTP(emptyBearerRec, emptyBearerReq)
	if emptyBearerRec.Code != http.StatusTooManyRequests {
		t.Fatalf("empty bearer incidents req expected 429, got %d", emptyBearerRec.Code)
	}

	invalidStreamReq := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil)
	invalidStreamReq.RemoteAddr = "198.51.100.8:12345"
	invalidStreamReq.Header.Set("Authorization", "Bearer invalid")
	invalidStreamRec := httptest.NewRecorder()
	handler.ServeHTTP(invalidStreamRec, invalidStreamReq)
	if invalidStreamRec.Code != http.StatusTooManyRequests {
		t.Fatalf("invalid bearer stream req expected 429, got %d", invalidStreamRec.Code)
	}
	if invalidStreamRec.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429 for invalid bearer stream")
	}

	// Valid API token remains exempt from publicLimiter on both endpoints.
	_, validTok, err := coreStore.CreateAPIToken("rate-limit-reader", []string{scopeNodesRead}, 0)
	if err != nil {
		t.Fatalf("create api token: %v", err)
	}

	validIncidentsReq := httptest.NewRequest(http.MethodGet, "/api/v1/incidents", nil)
	validIncidentsReq.RemoteAddr = "198.51.100.8:12345"
	validIncidentsReq.Header.Set("Authorization", "Bearer "+validTok)
	validIncidentsRec := httptest.NewRecorder()
	handler.ServeHTTP(validIncidentsRec, validIncidentsReq)
	if validIncidentsRec.Code != http.StatusOK {
		t.Fatalf("expected valid bearer token to bypass public rate limiter on incidents, got %d", validIncidentsRec.Code)
	}

	streamCtx, cancel := context.WithCancel(context.Background())
	cancel()
	validStreamReq := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil).WithContext(streamCtx)
	validStreamReq.RemoteAddr = "198.51.100.8:12345"
	validStreamReq.Header.Set("Authorization", "Bearer "+validTok)
	validStreamRec := httptest.NewRecorder()
	handler.ServeHTTP(validStreamRec, validStreamReq)
	if validStreamRec.Code != http.StatusOK {
		t.Fatalf("expected valid bearer token to bypass public rate limiter on stream, got %d", validStreamRec.Code)
	}

	tracker := newWSConnTracker(2, 3)
	if ok, _ := tracker.acquire("198.51.100.1"); !ok {
		t.Fatal("acquire 1 failed")
	}
	if ok, _ := tracker.acquire("198.51.100.1"); !ok {
		t.Fatal("acquire 2 failed")
	}
	if ok, _ := tracker.acquire("198.51.100.1"); ok {
		t.Fatal("expected 3rd connection from same IP to be rejected")
	}
	if ok, _ := tracker.acquire("198.51.100.2"); !ok {
		t.Fatal("acquire global 3rd from another IP failed")
	}
	if ok, _ := tracker.acquire("198.51.100.3"); ok {
		t.Fatal("expected 4th global connection to be rejected")
	}
	tracker.release("198.51.100.1")
	if ok, _ := tracker.acquire("198.51.100.3"); !ok {
		t.Fatal("expected acquire to succeed after release")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestHardening_UpgradeEd25519Verification(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}
	payload := []byte("beacon-server-test-binary-v4.5.0")
	digest := sha256.Sum256(payload)
	shaHex := hex.EncodeToString(digest[:])
	sigHex := hex.EncodeToString(ed25519.Sign(priv, digest[:]))
	pubHex := hex.EncodeToString(pub)

	client := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(bytes.NewReader(payload)),
				Header:     make(http.Header),
			}, nil
		}),
	}

	target := filepath.Join(t.TempDir(), "beacon-server")
	if err := os.WriteFile(target, []byte("old-binary"), 0o755); err != nil {
		t.Fatalf("write target: %v", err)
	}

	if err := downloadAndReplaceBinaryVerified(context.Background(), client, "https://beacon.local/beacon", shaHex, "", pubHex, target); err == nil {
		t.Fatalf("expected error when signature is missing while pubkey is configured")
	}

	badSig := strings.Repeat("00", ed25519.SignatureSize)
	if err := downloadAndReplaceBinaryVerified(context.Background(), client, "https://beacon.local/beacon", shaHex, badSig, pubHex, target); err == nil {
		t.Fatalf("expected error for invalid Ed25519 signature")
	}

	if err := downloadAndReplaceBinaryVerified(context.Background(), client, "https://beacon.local/beacon", shaHex, sigHex, pubHex, target); err != nil {
		t.Fatalf("expected valid Ed25519 signature to pass, got: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("replaced binary content mismatch: err=%v", err)
	}
}

func TestHardening_HeadersAndExternalThemeIsolation(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	if err := srv.SetTrustedProxies([]string{"127.0.0.1/32"}); err != nil {
		t.Fatalf("set trusted proxies: %v", err)
	}

	themesDir := filepath.Join(t.TempDir(), "themes")
	themeDir := filepath.Join(themesDir, "neon-custom")
	if err := os.MkdirAll(themeDir, 0o755); err != nil {
		t.Fatalf("mkdir theme: %v", err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "theme.json"), []byte(`{"id":"neon-custom","name":"Neon Custom","entry":"index.html"}`), 0o644); err != nil {
		t.Fatalf("write theme.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "index.html"), []byte("<html><body>custom theme</body></html>"), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "app.js"), []byte("console.log('theme');"), 0o644); err != nil {
		t.Fatalf("write app.js: %v", err)
	}
	srv.SetThemesDir(themesDir)

	handler := srv.Handler()

	httpsReq := httptest.NewRequest(http.MethodGet, "/api/v1/bootstrap", nil)
	httpsReq.RemoteAddr = "127.0.0.1:54321"
	httpsReq.Header.Set("X-Forwarded-Proto", "https")
	httpsRec := httptest.NewRecorder()
	handler.ServeHTTP(httpsRec, httpsReq)
	if got := httpsRec.Header().Get("Strict-Transport-Security"); !strings.Contains(got, "max-age=31536000") {
		t.Fatalf("expected HSTS header on HTTPS request, got %q", got)
	}

	httpReq := httptest.NewRequest(http.MethodGet, "/api/v1/bootstrap", nil)
	httpReq.RemoteAddr = "127.0.0.1:54321"
	httpRec := httptest.NewRecorder()
	handler.ServeHTTP(httpRec, httpReq)
	if got := httpRec.Header().Get("Strict-Transport-Security"); got != "" {
		t.Fatalf("expected no HSTS header on plain HTTP request, got %q", got)
	}

	assertExternalThemeSandboxCSP := func(label, csp string) {
		t.Helper()
		if !strings.Contains(csp, "sandbox allow-scripts") {
			t.Fatalf("%s: expected sandbox allow-scripts in CSP, got %q", label, csp)
		}
		if strings.Contains(csp, "allow-same-origin") {
			t.Fatalf("%s: CSP must NOT include allow-same-origin, got %q", label, csp)
		}
		if !strings.Contains(csp, "form-action 'none'") || !strings.Contains(csp, "base-uri 'none'") {
			t.Fatalf("%s: expected strict external theme CSP, got %q", label, csp)
		}
	}

	themeIndexReq := httptest.NewRequest(http.MethodGet, "/themes/neon-custom/", nil)
	themeIndexRec := httptest.NewRecorder()
	handler.ServeHTTP(themeIndexRec, themeIndexReq)
	if themeIndexRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for theme index, got %d", themeIndexRec.Code)
	}
	assertExternalThemeSandboxCSP("GET /themes/neon-custom/", themeIndexRec.Header().Get("Content-Security-Policy"))

	themeReq := httptest.NewRequest(http.MethodGet, "/themes/neon-custom/app.js", nil)
	themeRec := httptest.NewRecorder()
	handler.ServeHTTP(themeRec, themeReq)
	if themeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for theme asset, got %d", themeRec.Code)
	}
	if themeRec.Header().Get("X-Beacon-Theme-Isolated") != "1" {
		t.Fatalf("expected X-Beacon-Theme-Isolated: 1 on external theme asset")
	}
	assertExternalThemeSandboxCSP("GET /themes/neon-custom/app.js", themeRec.Header().Get("Content-Security-Policy"))

	site, err := coreStore.GetSettings()
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	site.PublicViewMode = "neon-custom"
	if err := coreStore.SaveSettings(site); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	rootReq := httptest.NewRequest(http.MethodGet, "/", nil)
	rootRec := httptest.NewRecorder()
	handler.ServeHTTP(rootRec, rootReq)
	if rootRec.Header().Get("X-Beacon-Theme-Isolated") != "1" {
		t.Fatalf("expected X-Beacon-Theme-Isolated: 1 when serving external theme at /")
	}
	assertExternalThemeSandboxCSP("GET /", rootRec.Header().Get("Content-Security-Policy"))

	// Public read-only status endpoints allow non-credentialed cross-origin reads for sandboxed themes
	for _, pubPath := range []string{"/api/v1/bootstrap", "/api/v1/nodes", "/api/v1/themes", "/api/v1/incidents"} {
		pubReq := httptest.NewRequest(http.MethodGet, pubPath, nil)
		pubRec := httptest.NewRecorder()
		handler.ServeHTTP(pubRec, pubReq)
		if pubRec.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("expected Access-Control-Allow-Origin: * on public GET %s, got %q", pubPath, pubRec.Header().Get("Access-Control-Allow-Origin"))
		}
		if pubRec.Header().Get("Access-Control-Allow-Credentials") != "" {
			t.Fatalf("must not set Access-Control-Allow-Credentials on public GET %s", pubPath)
		}
		if pubPath == "/api/v1/bootstrap" && strings.Contains(pubRec.Body.String(), "csrf_token") {
			t.Fatalf("GET /api/v1/bootstrap must not expose csrf_token")
		}
	}

	// Admin-only GET endpoints must NOT send permissive CORS headers
	for _, adminPath := range []string{"/api/v1/auth/csrf", "/api/v1/nodes/enroll-token", "/api/v1/nodes/backhaul", "/api/v1/audit-logs"} {
		admReq := httptest.NewRequest(http.MethodGet, adminPath, nil)
		admReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		admRec := httptest.NewRecorder()
		handler.ServeHTTP(admRec, admReq)
		if got := admRec.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("admin GET %s must not send Access-Control-Allow-Origin, got %q", adminPath, got)
		}
	}

	// Cookie-authenticated mutating requests without CSRF token must be rejected regardless of Referer
	for _, tc := range []struct {
		name    string
		referer string
	}{
		{name: "themes_referer", referer: "http://beacon.local/themes/neon-custom/index.html"},
		{name: "empty_referer", referer: ""},
		{name: "root_referer", referer: "http://beacon.local/"},
	} {
		mutReq := httptest.NewRequest(http.MethodPatch, "/api/v1/settings", strings.NewReader(`{"site_name":"Blocked"}`))
		mutReq.Host = "beacon.local"
		mutReq.Header.Set("Origin", "http://beacon.local")
		mutReq.Header.Set("Sec-Fetch-Site", "same-origin")
		mutReq.Header.Set("X-Beacon-Request", "1")
		mutReq.Header.Set("Content-Type", "application/json")
		if tc.referer != "" {
			mutReq.Header.Set("Referer", tc.referer)
		}
		mutReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		mutRec := httptest.NewRecorder()
		handler.ServeHTTP(mutRec, mutReq)
		if mutRec.Code != http.StatusForbidden {
			t.Fatalf("case %s: expected 403 without CSRF token, got %d body=%s", tc.name, mutRec.Code, mutRec.Body.String())
		}
		if got := mutRec.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("case %s: mutating endpoint must not send Access-Control-Allow-Origin, got %q", tc.name, got)
		}
	}

	// CSRF token bound to another session must be rejected
	otherSessTok, err := coreStore.CreateSession("admin", time.Hour)
	if err != nil {
		t.Fatalf("create second session: %v", err)
	}
	otherCSRF := fetchTestCSRFToken(t, handler, otherSessTok)
	wrongCSRFReq := httptest.NewRequest(http.MethodPatch, "/api/v1/settings", strings.NewReader(`{"site_name":"CrossSession"}`))
	wrongCSRFReq.Host = "beacon.local"
	wrongCSRFReq.Header.Set("Origin", "http://beacon.local")
	wrongCSRFReq.Header.Set("Sec-Fetch-Site", "same-origin")
	wrongCSRFReq.Header.Set("X-Beacon-Request", "1")
	wrongCSRFReq.Header.Set(csrfHeaderName, otherCSRF)
	wrongCSRFReq.Header.Set("Content-Type", "application/json")
	wrongCSRFReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	wrongCSRFRec := httptest.NewRecorder()
	handler.ServeHTTP(wrongCSRFRec, wrongCSRFReq)
	if wrongCSRFRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 with another session's CSRF token, got %d body=%s", wrongCSRFRec.Code, wrongCSRFRec.Body.String())
	}

	// Valid session-bound CSRF token from GET /api/v1/auth/csrf succeeds
	validCSRF := fetchTestCSRFToken(t, handler, sessTok)
	okMutReq := httptest.NewRequest(http.MethodPatch, "/api/v1/settings", strings.NewReader(`{"site_name":"Beacon Valid"}`))
	okMutReq.Host = "beacon.local"
	okMutReq.Header.Set("Origin", "http://beacon.local")
	okMutReq.Header.Set("Sec-Fetch-Site", "same-origin")
	okMutReq.Header.Set("X-Beacon-Request", "1")
	okMutReq.Header.Set(csrfHeaderName, validCSRF)
	okMutReq.Header.Set("Content-Type", "application/json")
	okMutReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	okMutRec := httptest.NewRecorder()
	handler.ServeHTTP(okMutRec, okMutReq)
	if okMutRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid CSRF token, got %d body=%s", okMutRec.Code, okMutRec.Body.String())
	}
}

type testSSEStream struct {
	resp      *http.Response
	cancel    context.CancelFunc
	closed    chan error
	snapCount atomic.Int64
}

func (st *testSSEStream) close() {
	st.cancel()
	_ = st.resp.Body.Close()
}

func openTestSSE(t *testing.T, tsURL, sessCookie, bearerToken string) *testSSEStream {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, tsURL+"/api/v1/stream", nil)
	if err != nil {
		cancel()
		t.Fatalf("new sse request: %v", err)
	}
	if sessCookie != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessCookie})
	}
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		t.Fatalf("open sse stream: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		cancel()
		t.Fatalf("expected 200 for SSE stream, got %d body=%s", resp.StatusCode, string(body))
	}
	reader := bufio.NewReader(resp.Body)
	// Read initial snapshot event ("event: snapshot\ndata: ...\n\n") to ensure handler is active.
	for i := 0; i < 3; i++ {
		if _, err := reader.ReadString('\n'); err != nil {
			_ = resp.Body.Close()
			cancel()
			t.Fatalf("read initial sse frame line %d: %v", i, err)
		}
	}
	st := &testSSEStream{
		resp:   resp,
		cancel: cancel,
		closed: make(chan error, 1),
	}
	st.snapCount.Store(1)
	go func() {
		for {
			line, err := reader.ReadString('\n')
			if strings.HasPrefix(line, "data:") {
				st.snapCount.Add(1)
			}
			if err != nil {
				st.closed <- err
				return
			}
		}
	}()
	return st
}

func expectSSEClosed(t *testing.T, st *testSSEStream, label string) {
	t.Helper()
	select {
	case <-st.closed:
		// Stream closed promptly as expected.
	case <-time.After(2 * time.Second):
		t.Fatalf("%s: timed out waiting for SSE stream to close", label)
	}
}

func TestHardening_SSERevocation(t *testing.T) {
	srv, coreStore, sessTok := newTestHardeningServer(t)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)

	doAdminMutation := func(method, path, cookieVal, body string) *http.Response {
		t.Helper()
		var bodyReader io.Reader
		if body != "" {
			bodyReader = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, ts.URL+path, bodyReader)
		if err != nil {
			t.Fatalf("new request %s %s: %v", method, path, err)
		}
		req.Header.Set("Origin", ts.URL)
		req.Header.Set("X-Beacon-Request", "1")
		if cookieVal != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: cookieVal})
			req.Header.Set(csrfHeaderName, fetchTestCSRFToken(t, srv.Handler(), cookieVal))
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("do request %s %s: %v", method, path, err)
		}
		return resp
	}

	// 1. Logout terminates the logged-out session's SSE stream immediately.
	t.Run("logout", func(t *testing.T) {
		logoutSess, err := coreStore.CreateSessionWithMeta("admin", "127.0.0.1", "test-logout", time.Hour)
		if err != nil {
			t.Fatalf("create logout session: %v", err)
		}
		st := openTestSSE(t, ts.URL, logoutSess, "")
		defer st.close()

		mutResp := doAdminMutation(http.MethodPost, "/api/v1/auth/logout", logoutSess, "")
		_ = mutResp.Body.Close()
		if mutResp.StatusCode != http.StatusOK {
			t.Fatalf("logout status=%d", mutResp.StatusCode)
		}
		expectSSEClosed(t, st, "logout")
	})

	// 2. Session revocation terminates the revoked session's SSE stream immediately.
	t.Run("session_revoke", func(t *testing.T) {
		victimSess, err := coreStore.CreateSessionWithMeta("admin", "127.0.0.1", "test-victim", time.Hour)
		if err != nil {
			t.Fatalf("create victim session: %v", err)
		}
		prefix := core.HashToken(victimSess)[:16]

		st := openTestSSE(t, ts.URL, victimSess, "")
		defer st.close()

		mutResp := doAdminMutation(http.MethodDelete, "/api/v1/auth/sessions/"+prefix, sessTok, "")
		body, _ := io.ReadAll(mutResp.Body)
		_ = mutResp.Body.Close()
		if mutResp.StatusCode != http.StatusOK {
			t.Fatalf("revoke session status=%d body=%s", mutResp.StatusCode, string(body))
		}
		expectSSEClosed(t, st, "session_revoke")
	})

	// 3. API token revocation terminates the token's SSE stream immediately.
	t.Run("api_token_revoke", func(t *testing.T) {
		tok, rawToken, err := coreStore.CreateAPIToken("sse-test-token", []string{scopeNodesRead}, 0)
		if err != nil {
			t.Fatalf("create api token: %v", err)
		}

		st := openTestSSE(t, ts.URL, "", rawToken)
		defer st.close()

		mutResp := doAdminMutation(http.MethodDelete, "/api/v1/tokens/"+tok.ID, sessTok, "")
		body, _ := io.ReadAll(mutResp.Body)
		_ = mutResp.Body.Close()
		if mutResp.StatusCode != http.StatusOK {
			t.Fatalf("revoke api token status=%d body=%s", mutResp.StatusCode, string(body))
		}
		expectSSEClosed(t, st, "api_token_revoke")
	})

	// 4. Password change terminates other sessions' SSE streams while keeping the current session open.
	t.Run("password_change", func(t *testing.T) {
		otherSess, err := coreStore.CreateSessionWithMeta("admin", "127.0.0.1", "test-other", time.Hour)
		if err != nil {
			t.Fatalf("create other session: %v", err)
		}
		otherStream := openTestSSE(t, ts.URL, otherSess, "")
		defer otherStream.close()

		keepStream := openTestSSE(t, ts.URL, sessTok, "")
		defer keepStream.close()

		mutResp := doAdminMutation(http.MethodPost, "/api/v1/auth/password", sessTok, `{"old_password":"test-admin-pass-2026","new_password":"new-admin-pass-2026"}`)
		body, _ := io.ReadAll(mutResp.Body)
		_ = mutResp.Body.Close()
		if mutResp.StatusCode != http.StatusOK {
			t.Fatalf("change password status=%d body=%s", mutResp.StatusCode, string(body))
		}
		expectSSEClosed(t, otherStream, "password_change_other_session")

		// Verify the current session's SSE stream is NOT closed by password change.
		select {
		case err := <-keepStream.closed:
			t.Fatalf("expected current session SSE stream to stay open after password change, got err=%v", err)
		case <-time.After(250 * time.Millisecond):
			// Still open as expected.
		}
	})

	// 5. Demo mode SSE streams are not tracked for session revocation.
	t.Run("demo_mode_not_disconnected", func(t *testing.T) {
		srv.SetDemoMode(true)
		defer srv.SetDemoMode(false)

		st := openTestSSE(t, ts.URL, "", "")
		defer st.close()

		srv.sseStreams.disconnectBySession("demo-session")
		srv.sseStreams.disconnectOtherSessions("")

		select {
		case err := <-st.closed:
			t.Fatalf("expected demo SSE stream to remain open, got err=%v", err)
		case <-time.After(250 * time.Millisecond):
			// Still open as expected.
		}
	})
}

func TestHardening_SSEConcurrencyCap(t *testing.T) {
	srv, _, _ := newTestHardeningServer(t)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)

	streams := make([]*testSSEStream, 0, defaultWSMaxPerIP)
	defer func() {
		for _, st := range streams {
			st.close()
		}
	}()

	for i := 0; i < defaultWSMaxPerIP; i++ {
		streams = append(streams, openTestSSE(t, ts.URL, "", ""))
	}

	// The (defaultWSMaxPerIP + 1)-th concurrent unauthenticated SSE stream must be rejected with 429.
	overResp, err := http.Get(ts.URL + "/api/v1/stream")
	if err != nil {
		t.Fatalf("over-limit sse request: %v", err)
	}
	_ = overResp.Body.Close()
	if overResp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected HTTP 429 when exceeding defaultWSMaxPerIP (%d), got %d", defaultWSMaxPerIP, overResp.StatusCode)
	}

	// Closing one stream must release its slot so a new unauthenticated stream succeeds.
	streams[0].close()
	streams = streams[1:]

	deadline := time.Now().Add(2 * time.Second)
	for {
		reqCtx, reqCancel := context.WithCancel(context.Background())
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, ts.URL+"/api/v1/stream", nil)
		if err != nil {
			reqCancel()
			t.Fatalf("new retry sse request: %v", err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			reqCancel()
			t.Fatalf("retry sse request: %v", err)
		}
		if resp.StatusCode == http.StatusOK {
			streams = append(streams, &testSSEStream{resp: resp, cancel: reqCancel, closed: make(chan error, 1)})
			break
		}
		_ = resp.Body.Close()
		reqCancel()
		if time.Now().After(deadline) {
			t.Fatalf("expected SSE slot to be released after client disconnect, last status=%d", resp.StatusCode)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestHardening_ChangePasswordRateLimit(t *testing.T) {
	srv, _, sessTok := newTestHardeningServer(t)
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	doChangePassword := func(payload string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/password", strings.NewReader(payload))
		req.RemoteAddr = "198.51.100.10:12345"
		req.Host = "beacon.local"
		req.Header.Set("Origin", "http://beacon.local")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Beacon-Request", "1")
		req.Header.Set(csrfHeaderName, csrfTok)
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// Malformed JSON and short new_password must return 400 without recording rate-limit failures.
	if rec := doChangePassword("{invalid-json"); rec.Code != http.StatusBadRequest {
		t.Fatalf("malformed json: expected 400, got %d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doChangePassword(`{"old_password":"wrong","new_password":"short"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("short new_password: expected 400, got %d body=%s", rec.Code, rec.Body.String())
	}
	if srv.loginLimiter.size() != 0 {
		t.Fatalf("expected 400 validation errors not to record rate-limit failures, got size=%d", srv.loginLimiter.size())
	}

	// 4 invalid password attempts return 401, then a valid password change succeeds and resets the counter.
	for i := 0; i < 4; i++ {
		rec := doChangePassword(`{"old_password":"wrong-password","new_password":"new-admin-pass-2026"}`)
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
			t.Fatalf("attempt %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	okRec := doChangePassword(`{"old_password":"test-admin-pass-2026","new_password":"new-admin-pass-2026"}`)
	if okRec.Code != http.StatusOK {
		t.Fatalf("valid password change after 4 failures: expected 200, got %d body=%s", okRec.Code, okRec.Body.String())
	}
	if srv.loginLimiter.size() != 0 {
		t.Fatalf("expected valid password change to reset rate limiter, got size=%d", srv.loginLimiter.size())
	}

	// 5 consecutive invalid attempts return 401, and the 6th attempt returns 429 even with valid credentials.
	for i := 0; i < 5; i++ {
		rec := doChangePassword(`{"old_password":"still-wrong","new_password":"another-admin-pass-2026"}`)
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
			t.Fatalf("lockout attempt %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	lockedRec := doChangePassword(`{"old_password":"new-admin-pass-2026","new_password":"another-admin-pass-2026"}`)
	if lockedRec.Code != http.StatusTooManyRequests || !strings.Contains(lockedRec.Body.String(), string(protocol.ErrTooManyRequests)) {
		t.Fatalf("6th attempt after 5 failures: expected 429 TOO_MANY_REQUESTS, got %d body=%s", lockedRec.Code, lockedRec.Body.String())
	}
}



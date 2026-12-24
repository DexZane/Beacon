package api

import (
	"bytes"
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

	"beacon/internal/hooks"
	"beacon/internal/protocol"
)

func setupAuthedTestServer(t *testing.T) (*Server, *httptest.Server, []*http.Cookie, func()) {
	t.Helper()
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	body, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon M7",
		PublicViewMode: "minimal",
	})
	req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/setup", bytes.NewReader(body))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cleanup()
		t.Fatal(err)
	}
	cookies := resp.Cookies()
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		cleanup()
		t.Fatalf("setup failed: %d", resp.StatusCode)
	}
	return apiSrv, httpSrv, cookies, cleanup
}

func doAuthedJSON(t *testing.T, method, url string, cookies []*http.Cookie, origin string, payload any) *http.Response {
	t.Helper()
	var r io.Reader
	if payload != nil {
		raw, _ := json.Marshal(payload)
		r = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatal(err)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Beacon-Request", "1")
		if isMutatingMethod(method) && len(cookies) > 0 {
			csrfReq, _ := http.NewRequest(http.MethodGet, origin+"/api/v1/auth/csrf", nil)
			for _, c := range cookies {
				csrfReq.AddCookie(c)
			}
			if csrfResp, err := http.DefaultClient.Do(csrfReq); err == nil {
				var csrfEnv protocol.ApiResponse[struct {
					CSRFToken string `json:"csrf_token"`
				}]
				_ = json.NewDecoder(csrfResp.Body).Decode(&csrfEnv)
				_ = csrfResp.Body.Close()
				if csrfEnv.Data.CSRFToken != "" {
					req.Header.Set(csrfHeaderName, csrfEnv.Data.CSRFToken)
				}
			}
		}
	}
	for _, c := range cookies {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestM7X1X2BrandAndExternalThemes(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	// Create an external theme pack in <dataDir>/themes/retro
	themesDir := filepath.Join(apiSrv.core.DataDir(), "themes")
	retroDir := filepath.Join(themesDir, "retro")
	if err := os.MkdirAll(retroDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(retroDir, "theme.json"), []byte(`{
		"id": "retro",
		"name": "Retro Terminal",
		"version": "1.0.0",
		"author": "Beacon",
		"description": "Green CRT"
	}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(retroDir, "index.html"), []byte("<!doctype html><h1>RETRO_THEME_OK</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(retroDir, "style.css"), []byte("body{color:#0f0}"), 0o644); err != nil {
		t.Fatal(err)
	}

	// X2: GET /api/v1/themes lists builtin + retro
	resp, err := http.Get(httpSrv.URL + "/api/v1/themes")
	if err != nil {
		t.Fatal(err)
	}
	var themesEnv protocol.ApiResponse[[]protocol.ThemeInfo]
	_ = json.NewDecoder(resp.Body).Decode(&themesEnv)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(themesEnv.Data) != 3 {
		t.Fatalf("expected 3 themes, got status=%d len=%d", resp.StatusCode, len(themesEnv.Data))
	}

	// X1: Invalid brand settings rejected
	for name, patch := range map[string]map[string]any{
		"bad_hex":   {"primary_color": "red"},
		"bad_logo":  {"logo_url": "javascript:alert(1)"},
		"bad_css":   {"custom_css": "body{}</style><script>alert(1)</script>"},
		"huge_css":  {"custom_css": strings.Repeat("a", maxCustomCSSLen+1)},
		"bad_theme": {"public_view_mode": "does-not-exist"},
	} {
		r := doAuthedJSON(t, http.MethodPatch, httpSrv.URL+"/api/v1/settings", cookies, httpSrv.URL, patch)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusBadRequest {
			t.Fatalf("case %s: expected 400, got %d", name, r.StatusCode)
		}
	}

	// X1 + X2: Valid brand + switch public_view_mode to "retro"
	r := doAuthedJSON(t, http.MethodPatch, httpSrv.URL+"/api/v1/settings", cookies, httpSrv.URL, map[string]any{
		"logo_url":         "https://cdn.example.com/logo.svg",
		"primary_color":    "#10b981",
		"custom_css":       ".card { border-radius: 12px; }",
		"public_view_mode": "retro",
	})
	var setEnv protocol.ApiResponse[protocol.SiteSettings]
	_ = json.NewDecoder(r.Body).Decode(&setEnv)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || setEnv.Data.PublicViewMode != "retro" || setEnv.Data.PrimaryColor != "#10b981" {
		t.Fatalf("unexpected settings response: status=%d data=%+v", r.StatusCode, setEnv.Data)
	}

	// Root "/" now serves external theme entry HTML
	rootResp, err := http.Get(httpSrv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	rootBody, _ := io.ReadAll(rootResp.Body)
	_ = rootResp.Body.Close()
	if !strings.Contains(string(rootBody), "RETRO_THEME_OK") {
		t.Fatalf("expected external theme HTML on /, got %q", string(rootBody))
	}

	// /themes/retro/style.css serves theme asset
	cssResp, err := http.Get(httpSrv.URL + "/themes/retro/style.css")
	if err != nil {
		t.Fatal(err)
	}
	cssBody, _ := io.ReadAll(cssResp.Body)
	_ = cssResp.Body.Close()
	if cssResp.StatusCode != http.StatusOK || !strings.Contains(string(cssBody), "#0f0") {
		t.Fatalf("expected theme css, got status=%d body=%q", cssResp.StatusCode, string(cssBody))
	}

	// Path traversal (URL-encoded ..) and symlink escape blocked with 404
	_ = os.Symlink(filepath.Join(apiSrv.core.DataDir(), "core.db"), filepath.Join(retroDir, "escape.db"))
	for _, badURL := range []string{
		httpSrv.URL + "/themes/retro/%2e%2e/%2e%2e/core.db",
		httpSrv.URL + "/themes/retro/escape.db",
	} {
		travResp, err := http.Get(badURL)
		if err != nil {
			t.Fatal(err)
		}
		_ = travResp.Body.Close()
		if travResp.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", badURL, travResp.StatusCode)
		}
	}

	// Strict isolation: /admin and /setup MUST still serve embedded control plane SPA
	for _, p := range []string{"/admin", "/admin/settings", "/setup"} {
		admResp, err := http.Get(httpSrv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		admBody, _ := io.ReadAll(admResp.Body)
		_ = admResp.Body.Close()
		if !strings.Contains(string(admBody), "Beacon Embedded SPA") {
			t.Fatalf("path %s must serve embedded SPA, got %q", p, string(admBody))
		}
	}
}

func TestM7X3X4X5ExtAlertHooksAndReadOnlyTokens(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	// Seed a node so nodes/timeline endpoints have data
	node, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "gpu-node-1",
		Group:  "ai",
		Region: "us-west",
		IPv4:   "198.51.100.42",
	}, "198.51.100.42")
	if err != nil {
		t.Fatal(err)
	}
	apiSrv.hub.InvalidateNodesCache()

	// X3: Alert rule with ext:gpu_temp accepted, invalid ext rejected
	r := doAuthedJSON(t, http.MethodPost, httpSrv.URL+"/api/v1/alerts/rules", cookies, httpSrv.URL, map[string]any{
		"name":      "GPU High Temp",
		"metric":    "ext:gpu_temp",
		"operator":  "gt",
		"threshold": 80,
	})
	_ = r.Body.Close()
	if r.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 for ext:gpu_temp rule, got %d", r.StatusCode)
	}
	rBad := doAuthedJSON(t, http.MethodPost, httpSrv.URL+"/api/v1/alerts/rules", cookies, httpSrv.URL, map[string]any{
		"name":      "Bad Ext",
		"metric":    "ext:bad key!",
		"operator":  "gt",
		"threshold": 10,
	})
	_ = rBad.Body.Close()
	if rBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid ext metric, got %d", rBad.StatusCode)
	}

	// X4: Event Hook CRUD + Test + Deliveries
	var gotSig string
	var gotBody []byte
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotSig = r.Header.Get("X-Beacon-Signature")
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer receiver.Close()

	hookSecret := "hook-secret-123"
	rCreateHook := doAuthedJSON(t, http.MethodPost, httpSrv.URL+"/api/v1/hooks", cookies, httpSrv.URL, map[string]any{
		"name":   "Ops Webhook",
		"url":    receiver.URL,
		"events": []string{hooks.EventAlertFiring, hooks.EventNodeEnroll},
		"secret": hookSecret,
	})
	var hookEnv protocol.ApiResponse[protocol.EventHook]
	_ = json.NewDecoder(rCreateHook.Body).Decode(&hookEnv)
	_ = rCreateHook.Body.Close()
	if rCreateHook.StatusCode != http.StatusCreated || !hookEnv.Data.HasSecret {
		t.Fatalf("create hook failed: status=%d data=%+v", rCreateHook.StatusCode, hookEnv.Data)
	}

	rTestHook := doAuthedJSON(t, http.MethodPost, httpSrv.URL+"/api/v1/hooks/"+hookEnv.Data.ID+"/test", cookies, httpSrv.URL, nil)
	var dlvEnv protocol.ApiResponse[protocol.HookDelivery]
	_ = json.NewDecoder(rTestHook.Body).Decode(&dlvEnv)
	_ = rTestHook.Body.Close()
	if rTestHook.StatusCode != http.StatusOK || !dlvEnv.Data.Success || gotSig != hooks.SignPayload(hookSecret, gotBody) {
		t.Fatalf("test hook failed: status=%d dlv=%+v sig=%q", rTestHook.StatusCode, dlvEnv.Data, gotSig)
	}

	rListDlv := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/hooks/"+hookEnv.Data.ID+"/deliveries", cookies, "", nil)
	var dlvsEnv protocol.ApiResponse[[]protocol.HookDelivery]
	_ = json.NewDecoder(rListDlv.Body).Decode(&dlvsEnv)
	_ = rListDlv.Body.Close()
	if rListDlv.StatusCode != http.StatusOK || len(dlvsEnv.Data) != 1 {
		t.Fatalf("expected 1 hook delivery, got status=%d len=%d", rListDlv.StatusCode, len(dlvsEnv.Data))
	}

	// X5: Read-Only API Tokens
	rTok := doAuthedJSON(t, http.MethodPost, httpSrv.URL+"/api/v1/tokens", cookies, httpSrv.URL, map[string]any{
		"name":            "readonly-bot",
		"scopes":          []string{"nodes:read", "events:read"},
		"expires_in_days": 7,
	})
	var tokEnv protocol.ApiResponse[protocol.APITokenCreateResponse]
	_ = json.NewDecoder(rTok.Body).Decode(&tokEnv)
	_ = rTok.Body.Close()
	if rTok.StatusCode != http.StatusCreated || !strings.HasPrefix(tokEnv.Data.RawToken, "bcn_api_") {
		t.Fatalf("create token failed: status=%d data=%+v", rTok.StatusCode, tokEnv.Data)
	}
	rawTok := tokEnv.Data.RawToken

	callWithToken := func(method, path string, body string) *http.Response {
		var rdr io.Reader
		if body != "" {
			rdr = strings.NewReader(body)
		}
		req, _ := http.NewRequest(method, httpSrv.URL+path, rdr)
		req.Header.Set("Authorization", "Bearer "+rawTok)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// Allowed: GET /api/v1/nodes (nodes:read) -> returns unmasked IPv4
	nResp := callWithToken(http.MethodGet, "/api/v1/nodes", "")
	var nodesEnv protocol.ApiResponse[[]protocol.NodeItem]
	_ = json.NewDecoder(nResp.Body).Decode(&nodesEnv)
	_ = nResp.Body.Close()
	if nResp.StatusCode != http.StatusOK || len(nodesEnv.Data) != 1 || nodesEnv.Data[0].IPv4 != "198.51.100.42" {
		t.Fatalf("expected unmasked node via nodes:read token, status=%d data=%+v", nResp.StatusCode, nodesEnv.Data)
	}

	// Seed a node alert event, a node-scoped audit entry, and an unrelated system audit entry mentioning the node name
	if err := apiSrv.core.CreateAlertEvent(protocol.AlertEvent{
		ID:        "evt-m7-timeline-1",
		RuleID:    "rule-m7",
		RuleName:  "GPU High Temp",
		NodeID:    node.ID,
		NodeName:  node.Name,
		Status:    "firing",
		Value:     91,
		Message:   "gpu temp high",
		StartedAt: time.Now().Unix(),
	}); err != nil {
		t.Fatalf("seed alert event: %v", err)
	}
	if _, err := apiSrv.core.AppendAudit("admin", "node.update", "node", node.ID, "updated "+node.Name); err != nil {
		t.Fatalf("seed node audit: %v", err)
	}
	if _, err := apiSrv.core.AppendAudit("admin", "system.setup", "system", "bootstrap", "bootstrap mentioned "+node.Name); err != nil {
		t.Fatalf("seed system audit: %v", err)
	}

	// Allowed: GET /api/v1/nodes/{id}/timeline (events:read) -> returns alert events but zero audit entries
	tlResp := callWithToken(http.MethodGet, "/api/v1/nodes/"+node.ID+"/timeline", "")
	var tlEnv protocol.ApiResponse[[]protocol.TimelineItem]
	_ = json.NewDecoder(tlResp.Body).Decode(&tlEnv)
	_ = tlResp.Body.Close()
	if tlResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on timeline with events:read token, got %d", tlResp.StatusCode)
	}
	var tokenAlertCount, tokenAuditCount int
	for _, item := range tlEnv.Data {
		switch item.Kind {
		case "alert":
			tokenAlertCount++
		case "audit":
			tokenAuditCount++
		}
	}
	if tokenAuditCount != 0 {
		t.Fatalf("expected 0 audit items for events:read token, got %d (%+v)", tokenAuditCount, tlEnv.Data)
	}
	if tokenAlertCount != 1 {
		t.Fatalf("expected 1 alert item for events:read token, got %d (%+v)", tokenAlertCount, tlEnv.Data)
	}

	// Admin session still receives node-scoped audit entries (and excludes unrelated non-node audit entries)
	admTlResp := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/"+node.ID+"/timeline", cookies, "", nil)
	var admTlEnv protocol.ApiResponse[[]protocol.TimelineItem]
	_ = json.NewDecoder(admTlResp.Body).Decode(&admTlEnv)
	_ = admTlResp.Body.Close()
	if admTlResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on timeline with admin session, got %d", admTlResp.StatusCode)
	}
	var adminAlertCount, adminNodeAuditCount int
	for _, item := range admTlEnv.Data {
		switch item.Kind {
		case "alert":
			adminAlertCount++
		case "audit":
			if strings.Contains(item.Title, "system.setup") {
				t.Fatalf("unexpected non-node audit entry leaked into node timeline: %+v", item)
			}
			if strings.Contains(item.Title, "node.update") {
				adminNodeAuditCount++
			}
		}
	}
	if adminAlertCount != 1 || adminNodeAuditCount != 1 {
		t.Fatalf("expected 1 alert and 1 node-scoped audit item for admin session, got alerts=%d audits=%d data=%+v", adminAlertCount, adminNodeAuditCount, admTlEnv.Data)
	}

	// Rejected (403): admin-only GET /api/v1/audit-logs with Bearer token
	audTokResp := callWithToken(http.MethodGet, "/api/v1/audit-logs", "")
	_ = audTokResp.Body.Close()
	if audTokResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for admin-only GET /api/v1/audit-logs with Bearer token, got %d", audTokResp.StatusCode)
	}

	// Rejected (403): missing scope probes:read
	pResp := callWithToken(http.MethodGet, "/api/v1/probes", "")
	_ = pResp.Body.Close()
	if pResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for missing probes:read scope, got %d", pResp.StatusCode)
	}

	// Rejected (403): mutating method with Bearer token
	mResp := callWithToken(http.MethodPatch, "/api/v1/settings", `{"site_name":"Hacked"}`)
	_ = mResp.Body.Close()
	if mResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for mutating PATCH with Bearer token, got %d", mResp.StatusCode)
	}

	// Rejected (403): admin-only GET endpoint with Bearer token
	admTokResp := callWithToken(http.MethodGet, "/api/v1/tokens", "")
	_ = admTokResp.Body.Close()
	if admTokResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for admin-only GET /api/v1/tokens with Bearer token, got %d", admTokResp.StatusCode)
	}

	// Revoke token -> subsequent GET returns 401
	revResp := doAuthedJSON(t, http.MethodDelete, httpSrv.URL+"/api/v1/tokens/"+tokEnv.Data.Token.ID, cookies, httpSrv.URL, nil)
	_ = revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke failed: %d", revResp.StatusCode)
	}
	afterRev := callWithToken(http.MethodGet, "/api/v1/nodes", "")
	_ = afterRev.Body.Close()
	if afterRev.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after token revoke, got %d", afterRev.StatusCode)
	}

	// Verify token.create and token.revoke are in audit logs
	time.Sleep(20 * time.Millisecond)
	audResp := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/audit-logs?limit=20", cookies, "", nil)
	var audEnv protocol.ApiResponse[protocol.AuditLogPage]
	_ = json.NewDecoder(audResp.Body).Decode(&audEnv)
	_ = audResp.Body.Close()
	var sawCreate, sawRevoke bool
	for _, it := range audEnv.Data.Items {
		if it.Action == "token.create" {
			sawCreate = true
		}
		if it.Action == "token.revoke" {
			sawRevoke = true
		}
	}
	if !sawCreate || !sawRevoke {
		t.Fatalf("expected token.create and token.revoke audit logs, got %+v", audEnv.Data.Items)
	}
}

func TestBearerTokenContextCacheAndSingleValidation(t *testing.T) {
	apiSrv, httpSrv, _, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	// Seed a node with a sensitive IPv4 and an alert event with a detailed message.
	node, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "cache-node",
		Group:  "prod",
		Region: "us-east",
		IPv4:   "198.51.100.77",
	}, "198.51.100.77")
	if err != nil {
		t.Fatal(err)
	}
	apiSrv.hub.InvalidateNodesCache()

	const alertMsg = "CPU usage 98.4% exceeded threshold on cache-node"
	if err := apiSrv.core.CreateAlertEvent(protocol.AlertEvent{
		ID:        "evt-cache-1",
		RuleID:    "rule-1",
		RuleName:  "High CPU",
		NodeID:    node.ID,
		NodeName:  node.Name,
		Status:    "firing",
		Value:     98.4,
		Message:   alertMsg,
		StartedAt: time.Now().Unix(),
	}); err != nil {
		t.Fatal(err)
	}

	_, rawTok, err := apiSrv.core.CreateAPIToken("cache-bot", []string{scopeNodesRead, scopeEventsRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}

	var validations atomic.Int64
	apiSrv.validateAPITokenFn = func(raw string) (*protocol.APIToken, error) {
		validations.Add(1)
		return apiSrv.core.ValidateAPIToken(raw)
	}

	doGET := func(path string, bearer string) *http.Response {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, httpSrv.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// 1. GET /api/v1/nodes: unmasked IPv4 + exactly 1 ValidateAPIToken call.
	validations.Store(0)
	resp := doGET("/api/v1/nodes", rawTok)
	var nodesEnv protocol.ApiResponse[[]protocol.NodeItem]
	_ = json.NewDecoder(resp.Body).Decode(&nodesEnv)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(nodesEnv.Data) != 1 || nodesEnv.Data[0].IPv4 != "198.51.100.77" {
		t.Fatalf("GET /api/v1/nodes expected unmasked IPv4, status=%d data=%+v", resp.StatusCode, nodesEnv.Data)
	}
	if got := validations.Load(); got != 1 {
		t.Fatalf("GET /api/v1/nodes expected 1 token validation, got %d", got)
	}

	// 2. GET /api/v1/nodes/{id}: unmasked IPv4 + exactly 1 ValidateAPIToken call.
	validations.Store(0)
	resp = doGET("/api/v1/nodes/"+node.ID, rawTok)
	var nodeDetailEnv protocol.ApiResponse[struct {
		Node protocol.NodeItem `json:"node"`
	}]
	_ = json.NewDecoder(resp.Body).Decode(&nodeDetailEnv)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || nodeDetailEnv.Data.Node.IPv4 != "198.51.100.77" {
		t.Fatalf("GET /api/v1/nodes/{id} expected unmasked IPv4, status=%d data=%+v", resp.StatusCode, nodeDetailEnv.Data)
	}
	if got := validations.Load(); got != 1 {
		t.Fatalf("GET /api/v1/nodes/{id} expected 1 token validation, got %d", got)
	}

	// 3. GET /api/v1/alerts/events: unmasked alert message + exactly 1 ValidateAPIToken call.
	validations.Store(0)
	resp = doGET("/api/v1/alerts/events", rawTok)
	var eventsEnv protocol.ApiResponse[[]protocol.AlertEvent]
	_ = json.NewDecoder(resp.Body).Decode(&eventsEnv)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(eventsEnv.Data) != 1 || eventsEnv.Data[0].Message != alertMsg {
		t.Fatalf("GET /api/v1/alerts/events expected unmasked message %q, status=%d data=%+v", alertMsg, resp.StatusCode, eventsEnv.Data)
	}
	if got := validations.Load(); got != 1 {
		t.Fatalf("GET /api/v1/alerts/events expected 1 token validation, got %d", got)
	}

	// 4. Unauthenticated GET /api/v1/alerts/events: masked message + 0 ValidateAPIToken calls.
	validations.Store(0)
	resp = doGET("/api/v1/alerts/events", "")
	var anonEventsEnv protocol.ApiResponse[[]protocol.AlertEvent]
	_ = json.NewDecoder(resp.Body).Decode(&anonEventsEnv)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(anonEventsEnv.Data) != 1 || anonEventsEnv.Data[0].Message == alertMsg {
		t.Fatalf("anonymous GET /api/v1/alerts/events expected masked message, status=%d data=%+v", resp.StatusCode, anonEventsEnv.Data)
	}
	if got := validations.Load(); got != 0 {
		t.Fatalf("anonymous GET /api/v1/alerts/events expected 0 token validations, got %d", got)
	}

	// 5. Fallback path (e.g. GET /api/v1/stream without requireReadScope): validates via store.
	validations.Store(0)
	streamReq := httptest.NewRequest(http.MethodGet, "/api/v1/stream", nil)
	streamReq.Header.Set("Authorization", "Bearer "+rawTok)
	if !apiSrv.hasValidBearerScope(streamReq, scopeNodesRead) {
		t.Fatalf("expected fallback hasValidBearerScope to allow %s", scopeNodesRead)
	}
	if got := validations.Load(); got != 1 {
		t.Fatalf("expected 1 fallback validation call, got %d", got)
	}
	if apiSrv.hasValidBearerScope(streamReq, scopeProbesRead) {
		t.Fatalf("expected fallback hasValidBearerScope to reject missing scope %s", scopeProbesRead)
	}
}

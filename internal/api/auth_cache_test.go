package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

func TestAuthCacheCookieQueryCounts(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	var sessTok string
	for _, ck := range cookies {
		if ck.Name == sessionCookieName {
			sessTok = ck.Value
		}
	}
	if sessTok == "" {
		t.Fatal("missing session cookie from setup")
	}
	sessHash := core.HashToken(sessTok)
	csrfTok, err := apiSrv.csrf.getOrCreate(sessHash, sessionTTL)
	if err != nil {
		t.Fatalf("csrf.getOrCreate: %v", err)
	}
	apiSrv.stepUp.grant(sessHash, time.Hour)

	node, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "cookie-cache-node",
		Group:  "prod",
		Region: "us-east",
		IPv4:   "198.51.100.88",
	}, "198.51.100.88")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	apiSrv.hub.InvalidateNodesCache()

	// 1. Cookie-authenticated GET /api/v1/nodes -> at most 1 SELECT on sessions.
	r0, _ := apiSrv.core.SessionQueryCounts()
	req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var nodesEnv protocol.ApiResponse[[]protocol.NodeItem]
	_ = json.NewDecoder(resp.Body).Decode(&nodesEnv)
	_ = resp.Body.Close()
	r1, _ := apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusOK || len(nodesEnv.Data) != 1 || nodesEnv.Data[0].IPv4 != "198.51.100.88" {
		t.Fatalf("GET /api/v1/nodes unexpected response: status=%d data=%+v", resp.StatusCode, nodesEnv.Data)
	}
	if r1-r0 != 1 {
		t.Fatalf("GET /api/v1/nodes expected 1 session SELECT, got %d", r1-r0)
	}

	// 2. Cookie-authenticated PATCH /api/v1/nodes/{id} -> 0 extra SELECTs (warm session cache hit).
	r0, _ = apiSrv.core.SessionQueryCounts()
	patchBody := []byte(`{"name":"cookie-cache-node-updated","group":"prod","region":"us-east"}`)
	req, _ = http.NewRequest(http.MethodPatch, httpSrv.URL+"/api/v1/nodes/"+node.ID, bytes.NewReader(patchBody))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfTok)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/v1/nodes/{id} expected 200, got %d", resp.StatusCode)
	}
	if r1-r0 != 0 {
		t.Fatalf("PATCH /api/v1/nodes/{id} expected 0 session SELECTs on warm cache, got %d", r1-r0)
	}

	// 3. Cookie-authenticated step-up POST /api/v1/auth/totp/setup -> 0 extra SELECTs (warm session cache hit).
	r0, _ = apiSrv.core.SessionQueryCounts()
	req, _ = http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/totp/setup", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfTok)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/v1/auth/totp/setup expected 200, got %d", resp.StatusCode)
	}
	if r1-r0 != 0 {
		t.Fatalf("POST /api/v1/auth/totp/setup expected 0 session SELECTs on warm cache, got %d", r1-r0)
	}

	// 4. Unauthenticated GET /api/v1/nodes -> 0 session SELECTs.
	r0, _ = apiSrv.core.SessionQueryCounts()
	resp, err = http.Get(httpSrv.URL + "/api/v1/nodes")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("unauthenticated GET /api/v1/nodes expected 200, got %d", resp.StatusCode)
	}
	if r1-r0 != 0 {
		t.Fatalf("unauthenticated GET /api/v1/nodes expected 0 session SELECTs, got %d", r1-r0)
	}

	// 5. Demo mode GET /api/v1/nodes -> 0 session SELECTs even with a cookie present.
	apiSrv.SetDemoMode(true)
	defer apiSrv.SetDemoMode(false)
	r0, _ = apiSrv.core.SessionQueryCounts()
	req, _ = http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("demo mode GET /api/v1/nodes expected 200, got %d", resp.StatusCode)
	}
	if r1-r0 != 0 {
		t.Fatalf("demo mode GET /api/v1/nodes expected 0 session SELECTs, got %d", r1-r0)
	}
}

func TestAuthCacheBearerAndErrorStatusCodes(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	var sessTok string
	for _, ck := range cookies {
		if ck.Name == sessionCookieName {
			sessTok = ck.Value
		}
	}
	sessHash := core.HashToken(sessTok)
	csrfTok, _ := apiSrv.csrf.getOrCreate(sessHash, sessionTTL)

	_, eventsOnlyTok, err := apiSrv.core.CreateAPIToken("events-only", []string{scopeEventsRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}
	_, nodesTok, err := apiSrv.core.CreateAPIToken("nodes-reader", []string{scopeNodesRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}

	var tokenCalls atomic.Int64
	var injectErr atomic.Bool
	apiSrv.validateAPITokenFn = func(raw string) (*protocol.APIToken, error) {
		tokenCalls.Add(1)
		if injectErr.Load() {
			return nil, errors.New("simulated core.db failure")
		}
		return apiSrv.core.ValidateAPIToken(raw)
	}

	doGET := func(path, bearer string) int {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+path, nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}

	// 1. Valid Bearer token: 200 + 1 ValidateAPIToken call + 1 SQLite read on cold miss, 0 SQLite reads on warm repeat.
	tokenCalls.Store(0)
	tokReads0 := apiSrv.core.APITokenQueryCount()
	r0, _ := apiSrv.core.SessionQueryCounts()
	if code := doGET("/api/v1/nodes", nodesTok); code != http.StatusOK {
		t.Fatalf("expected 200 for valid Bearer token, got %d", code)
	}
	r1, _ := apiSrv.core.SessionQueryCounts()
	tokReads1 := apiSrv.core.APITokenQueryCount()
	if tokenCalls.Load() != 1 || r1-r0 != 0 || tokReads1-tokReads0 != 1 {
		t.Fatalf("expected 1 token validation, 1 SQLite token read, and 0 session reads, got calls=%d dbReads=%d sessions=%d", tokenCalls.Load(), tokReads1-tokReads0, r1-r0)
	}
	tokenCalls.Store(0)
	if code := doGET("/api/v1/nodes", nodesTok); code != http.StatusOK {
		t.Fatalf("expected 200 for repeat valid Bearer token, got %d", code)
	}
	if apiSrv.core.APITokenQueryCount() != tokReads1 {
		t.Fatalf("expected 0 extra SQLite token reads on warm cache hit, got %d", apiSrv.core.APITokenQueryCount()-tokReads1)
	}

	// 2. Invalid Bearer token: 401 + 1 ValidateAPIToken call (shared by rate-limit middleware and requireReadScope).
	tokenCalls.Store(0)
	if code := doGET("/api/v1/nodes", "bcn_api_invalid_token_value"); code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid Bearer token, got %d", code)
	}
	if tokenCalls.Load() != 1 {
		t.Fatalf("expected 1 token validation for invalid Bearer token, got %d", tokenCalls.Load())
	}

	// 3. Valid Bearer token missing required scope: 403 + 1 ValidateAPIToken call.
	tokenCalls.Store(0)
	if code := doGET("/api/v1/nodes", eventsOnlyTok); code != http.StatusForbidden {
		t.Fatalf("expected 403 for missing scope, got %d", code)
	}
	if tokenCalls.Load() != 1 {
		t.Fatalf("expected 1 token validation for missing scope, got %d", tokenCalls.Load())
	}

	// 4. ValidateAPIToken DB error: 500 + 1 ValidateAPIToken call (cached error from rate-limit middleware surfaced by requireReadScope).
	tokenCalls.Store(0)
	injectErr.Store(true)
	if code := doGET("/api/v1/nodes", nodesTok); code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on ValidateAPIToken error, got %d", code)
	}
	injectErr.Store(false)
	if tokenCalls.Load() != 1 {
		t.Fatalf("expected 1 token validation on DB error, got %d", tokenCalls.Load())
	}

	// 5. Invalid session cookie on protected write: 401 + 1 session SELECT.
	r0, _ = apiSrv.core.SessionQueryCounts()
	req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/totp/setup", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "bcn_sess_invalid_cookie"})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid session cookie, got %d", resp.StatusCode)
	}
	if r1-r0 != 1 {
		t.Fatalf("expected 1 session SELECT for invalid cookie, got %d", r1-r0)
	}

	// 6. Valid session cookie missing CSRF token: 403 + 1 session SELECT.
	r0, _ = apiSrv.core.SessionQueryCounts()
	req, _ = http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/totp/setup", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for missing CSRF token, got %d", resp.StatusCode)
	}
	if r1-r0 != 1 {
		t.Fatalf("expected 1 session SELECT for CSRF failure, got %d", r1-r0)
	}

	// 7. Valid session cookie + CSRF token but missing step-up: 403 + 0 extra session SELECTs (warm cache hit).
	r0, _ = apiSrv.core.SessionQueryCounts()
	req, _ = http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/totp/setup", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrfTok)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	r1, _ = apiSrv.core.SessionQueryCounts()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for missing step-up, got %d", resp.StatusCode)
	}
	if r1-r0 != 0 {
		t.Fatalf("expected 0 session SELECTs on warm cache for step-up failure, got %d", r1-r0)
	}
}

func TestAuthCacheImmediateRevocation(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	var sess1 string
	for _, ck := range cookies {
		if ck.Name == sessionCookieName {
			sess1 = ck.Value
		}
	}
	sess1Hash := core.HashToken(sess1)
	csrf1, _ := apiSrv.csrf.getOrCreate(sess1Hash, sessionTTL)

	// Create two additional sessions to test session revocation and password-change invalidation.
	sess2, err := apiSrv.core.CreateSessionWithMeta("admin", "127.0.0.1", "Test/2", sessionTTL)
	if err != nil {
		t.Fatal(err)
	}
	sess3, err := apiSrv.core.CreateSessionWithMeta("admin", "127.0.0.1", "Test/3", sessionTTL)
	if err != nil {
		t.Fatal(err)
	}
	sess2Prefix := core.HashToken(sess2)[:16]

	checkSessionStatus := func(tok string) int {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/auth/sessions", nil)
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: tok})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}

	// 1. Revoke sess2 via DELETE /api/v1/auth/sessions/{id} -> immediate next request returns 401.
	if code := checkSessionStatus(sess2); code != http.StatusOK {
		t.Fatalf("sess2 should be valid before revoke, got %d", code)
	}
	req, _ := http.NewRequest(http.MethodDelete, httpSrv.URL+"/api/v1/auth/sessions/"+sess2Prefix, nil)
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrf1)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sess1})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/v1/auth/sessions/{id} expected 200, got %d", resp.StatusCode)
	}
	if code := checkSessionStatus(sess2); code != http.StatusUnauthorized {
		t.Fatalf("sess2 should be rejected immediately after revoke, got %d", code)
	}

	// 2. Password change invalidates sess3 on immediate next request while keeping sess1 valid.
	if code := checkSessionStatus(sess3); code != http.StatusOK {
		t.Fatalf("sess3 should be valid before password change, got %d", code)
	}
	req, _ = http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/password", bytes.NewReader([]byte(`{"old_password":"StrongPass2026!","new_password":"NewStrongPass2026!"}`)))
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrf1)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sess1})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/v1/auth/password expected 200, got %d", resp.StatusCode)
	}
	if code := checkSessionStatus(sess3); code != http.StatusUnauthorized {
		t.Fatalf("sess3 should be rejected immediately after password change, got %d", code)
	}
	if code := checkSessionStatus(sess1); code != http.StatusOK {
		t.Fatalf("sess1 should remain valid after password change, got %d", code)
	}

	// 3. API token revocation via DELETE /api/v1/tokens/{id} -> immediate next request returns 401.
	tokItem, rawBearer, err := apiSrv.core.CreateAPIToken("revoke-me", []string{scopeNodesRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}
	req, _ = http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
	req.Header.Set("Authorization", "Bearer "+rawBearer)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("Bearer token should be valid before revoke, got %d", resp.StatusCode)
	}
	req, _ = http.NewRequest(http.MethodDelete, httpSrv.URL+"/api/v1/tokens/"+tokItem.ID, nil)
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrf1)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sess1})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/v1/tokens/{id} expected 200, got %d", resp.StatusCode)
	}
	req, _ = http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
	req.Header.Set("Authorization", "Bearer "+rawBearer)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("Bearer token should be rejected immediately after revoke, got %d", resp.StatusCode)
	}

	// 4. Logout via POST /api/v1/auth/logout -> immediate next request returns 401.
	req, _ = http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/logout", nil)
	req.Header.Set("Origin", httpSrv.URL)
	req.Header.Set("X-Beacon-Request", "1")
	req.Header.Set(csrfHeaderName, csrf1)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sess1})
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/v1/auth/logout expected 200, got %d", resp.StatusCode)
	}
	if code := checkSessionStatus(sess1); code != http.StatusUnauthorized {
		t.Fatalf("sess1 should be rejected immediately after logout, got %d", code)
	}

	// 5. Direct handler call without Server.Handler() (no cache in context) still works safely.
	rec := httptest.NewRecorder()
	directReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	directReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sess1})
	if _, ok := apiSrv.currentActor(directReq); ok {
		t.Fatal("expected logged-out session to fail even without requestAuthCache in context")
	}
	_ = rec
}

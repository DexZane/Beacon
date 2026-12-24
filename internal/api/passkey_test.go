package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"beacon/internal/webauthn"
)

func testEncodeCBORBytes(b []byte) []byte {
	var out []byte
	if len(b) < 24 {
		out = append(out, byte(0x40|len(b)))
	} else {
		out = append(out, 0x58, byte(len(b)))
	}
	return append(out, b...)
}

func testEncodeCBORText(s string) []byte {
	b := []byte(s)
	var out []byte
	if len(b) < 24 {
		out = append(out, byte(0x60|len(b)))
	} else {
		out = append(out, 0x78, byte(len(b)))
	}
	return append(out, b...)
}

func testBuildEC2COSE(pub *ecdsa.PublicKey) []byte {
	x := make([]byte, 32)
	y := make([]byte, 32)
	pub.X.FillBytes(x)
	pub.Y.FillBytes(y)
	var out []byte
	out = append(out, 0xa5)
	out = append(out, 0x01, 0x02) // kty: EC2
	out = append(out, 0x03, 0x26) // alg: -7 (ES256)
	out = append(out, 0x20, 0x01) // crv: 1 (P-256)
	out = append(out, 0x21)
	out = append(out, testEncodeCBORBytes(x)...)
	out = append(out, 0x22)
	out = append(out, testEncodeCBORBytes(y)...)
	return out
}

func testBuildRegistrationPayload(t *testing.T, priv *ecdsa.PrivateKey, credID []byte, challenge, origin, rpID string) (string, string) {
	t.Helper()
	rpHash := sha256.Sum256([]byte(rpID))
	coseKey := testBuildEC2COSE(&priv.PublicKey)

	var authData []byte
	authData = append(authData, rpHash[:]...)
	authData = append(authData, 0x41)                // UP + AT flags
	authData = append(authData, 0, 0, 0, 1)          // signCount = 1
	authData = append(authData, make([]byte, 16)...) // AAGUID
	lenBuf := make([]byte, 2)
	binary.BigEndian.PutUint16(lenBuf, uint16(len(credID)))
	authData = append(authData, lenBuf...)
	authData = append(authData, credID...)
	authData = append(authData, coseKey...)

	var attObj []byte
	attObj = append(attObj, 0xa2)
	attObj = append(attObj, testEncodeCBORText("fmt")...)
	attObj = append(attObj, testEncodeCBORText("none")...)
	attObj = append(attObj, testEncodeCBORText("authData")...)
	attObj = append(attObj, testEncodeCBORBytes(authData)...)

	clientData, err := json.Marshal(webauthn.ClientData{
		Type:      "webauthn.create",
		Challenge: challenge,
		Origin:    origin,
	})
	if err != nil {
		t.Fatalf("marshal registration clientData: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(clientData), base64.RawURLEncoding.EncodeToString(attObj)
}

func testBuildAssertionPayload(t *testing.T, priv *ecdsa.PrivateKey, challenge, origin, rpID string, signCount uint32) (string, string, string) {
	t.Helper()
	rpHash := sha256.Sum256([]byte(rpID))
	clientData, err := json.Marshal(webauthn.ClientData{
		Type:      "webauthn.get",
		Challenge: challenge,
		Origin:    origin,
	})
	if err != nil {
		t.Fatalf("marshal assertion clientData: %v", err)
	}

	var authData []byte
	authData = append(authData, rpHash[:]...)
	authData = append(authData, 0x01) // UP
	sc := make([]byte, 4)
	binary.BigEndian.PutUint32(sc, signCount)
	authData = append(authData, sc...)

	cdHash := sha256.Sum256(clientData)
	signed := append(append([]byte(nil), authData...), cdHash[:]...)
	digest := sha256.Sum256(signed)
	sig, err := ecdsa.SignASN1(rand.Reader, priv, digest[:])
	if err != nil {
		t.Fatalf("SignASN1: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(clientData),
		base64.RawURLEncoding.EncodeToString(authData),
		base64.RawURLEncoding.EncodeToString(sig)
}

func TestPasskeyChallengeStore_BoundedCapacityAndEviction(t *testing.T) {
	store := newPasskeyChallengeStoreWithMax(4)
	for i := 1; i <= 6; i++ {
		store.put(fmt.Sprintf("ch-%d", i), "", "login")
	}
	if got := store.size(); got != 4 {
		t.Fatalf("expected bounded size=4, got %d", got)
	}
	if _, ok := store.take("ch-1", "login"); ok {
		t.Fatalf("expected oldest challenge ch-1 to be evicted")
	}
	if _, ok := store.take("ch-2", "login"); ok {
		t.Fatalf("expected second-oldest challenge ch-2 to be evicted")
	}
	if _, ok := store.take("ch-3", "login"); !ok {
		t.Fatalf("expected ch-3 to remain valid")
	}

	// Expired entries should be reclaimed first when reaching capacity.
	store2 := newPasskeyChallengeStoreWithMax(2)
	store2.put("expired-1", "", "login")
	store2.mu.Lock()
	ent := store2.entries["expired-1"]
	ent.ExpiresAt = time.Now().Add(-time.Second)
	store2.entries["expired-1"] = ent
	store2.mu.Unlock()

	store2.put("live-1", "", "login")
	store2.put("live-2", "", "login")
	if got := store2.size(); got != 2 {
		t.Fatalf("expected size=2 after expired eviction, got %d", got)
	}
	if _, ok := store2.take("live-1", "login"); !ok {
		t.Fatalf("expected live-1 to remain valid after expired entry eviction")
	}
	if _, ok := store2.take("live-2", "login"); !ok {
		t.Fatalf("expected live-2 to remain valid")
	}
}

func TestPasskeyLoginBegin_RateLimitAndStoreCap(t *testing.T) {
	srv, coreStore, _ := newTestHardeningServer(t)
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	credID := base64.RawURLEncoding.EncodeToString([]byte("passkey-rate-limit-cred"))
	if _, err := coreStore.CreatePasskey("admin", "Test Key", credID, testBuildEC2COSE(&priv.PublicKey), 1, "internal"); err != nil {
		t.Fatalf("CreatePasskey: %v", err)
	}

	srv.publicLimiter = newPublicRateLimiter(60, 3, 1000)
	srv.passkeyChallenges = newPasskeyChallengeStoreWithMax(5)
	handler := srv.Handler()

	// 1. Single IP should hit HTTP 429 with Retry-After once burst (3) is exhausted.
	for i := 1; i <= 4; i++ {
		req := httptest.NewRequest(http.MethodPost, "http://beacon.local/api/v1/auth/passkeys/login/begin", nil)
		req.Host = "beacon.local"
		req.RemoteAddr = "198.51.100.10:12345"
		req.Header.Set("Origin", "http://beacon.local")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if i <= 3 && rec.Code != http.StatusOK {
			t.Fatalf("req %d expected 200, got %d body=%s", i, rec.Code, rec.Body.String())
		}
		if i == 4 {
			if rec.Code != http.StatusTooManyRequests {
				t.Fatalf("req 4 expected 429, got %d body=%s", rec.Code, rec.Body.String())
			}
			if rec.Header().Get("Retry-After") == "" {
				t.Fatalf("expected Retry-After header on 429")
			}
		}
	}

	// 2. Distributed IPs filling beyond store cap (5) must evict the earliest challenge.
	srv.passkeyChallenges = newPasskeyChallengeStoreWithMax(5)
	var firstChallenge string
	for i := 1; i <= 7; i++ {
		req := httptest.NewRequest(http.MethodPost, "http://beacon.local/api/v1/auth/passkeys/login/begin", nil)
		req.Host = "beacon.local"
		req.RemoteAddr = fmt.Sprintf("198.51.100.%d:12345", 20+i)
		req.Header.Set("Origin", "http://beacon.local")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("distributed req %d expected 200, got %d body=%s", i, rec.Code, rec.Body.String())
		}
		if i == 1 {
			var env struct {
				Data struct {
					Challenge string `json:"challenge"`
				} `json:"data"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || env.Data.Challenge == "" {
				t.Fatalf("decode challenge #1: %v body=%s", err, rec.Body.String())
			}
			firstChallenge = env.Data.Challenge
		}
	}
	if got := srv.passkeyChallenges.size(); got != 5 {
		t.Fatalf("expected passkeyChallenges size capped at 5, got %d", got)
	}
	if _, ok := srv.passkeyChallenges.take(firstChallenge, "login"); ok {
		t.Fatalf("expected challenge #1 to be evicted once store cap was exceeded")
	}
}

func TestIsSameOriginRequest_SchemeEnforcement(t *testing.T) {
	srv, _, _ := newTestHardeningServer(t)
	if err := srv.SetTrustedProxies([]string{"127.0.0.1"}); err != nil {
		t.Fatalf("SetTrustedProxies: %v", err)
	}

	// HTTPS via trusted proxy + http Origin -> rejected
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8443/api/v1/settings", nil)
	req.Host = "127.0.0.1:8443"
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("Origin", "http://127.0.0.1:8443")
	if srv.isSameOriginRequest(req) {
		t.Fatalf("expected http Origin on HTTPS request to be rejected")
	}

	// HTTPS via TLS + http Referer -> rejected
	tlsReq := httptest.NewRequest(http.MethodPost, "https://beacon.example.com/api/v1/settings", nil)
	tlsReq.Host = "beacon.example.com"
	tlsReq.TLS = &tls.ConnectionState{}
	tlsReq.Header.Set("Referer", "http://beacon.example.com/admin")
	if srv.isSameOriginRequest(tlsReq) {
		t.Fatalf("expected http Referer on TLS request to be rejected")
	}

	// HTTPS via trusted proxy + https Origin -> allowed
	req.Header.Set("Origin", "https://127.0.0.1:8443")
	if !srv.isSameOriginRequest(req) {
		t.Fatalf("expected https Origin on HTTPS request to be allowed")
	}

	// Plain HTTP + https Origin -> rejected
	httpReq := httptest.NewRequest(http.MethodPost, "http://beacon.local/api/v1/settings", nil)
	httpReq.Host = "beacon.local"
	httpReq.Header.Set("Origin", "https://beacon.local")
	if srv.isSameOriginRequest(httpReq) {
		t.Fatalf("expected https Origin on plain HTTP request to be rejected")
	}

	// Origin: null -> rejected
	httpReq.Header.Set("Origin", "null")
	if srv.isSameOriginRequest(httpReq) {
		t.Fatalf("expected Origin: null to be rejected")
	}

	// -allow-dev-cors allows loopback http Origin even against local HTTPS, but NOT non-loopback HTTPS.
	srv.SetAllowDevCORS(true)
	devReq := httptest.NewRequest(http.MethodPost, "http://localhost:8443/api/v1/settings", nil)
	devReq.Host = "localhost:8443"
	devReq.RemoteAddr = "127.0.0.1:54321"
	devReq.Header.Set("X-Forwarded-Proto", "https")
	devReq.Header.Set("Origin", "http://localhost:5173")
	if !srv.isSameOriginRequest(devReq) {
		t.Fatalf("expected loopback http Origin to be allowed when allowDevCORS=true")
	}

	prodReq := httptest.NewRequest(http.MethodPost, "http://beacon.example.com/api/v1/settings", nil)
	prodReq.Host = "beacon.example.com"
	prodReq.RemoteAddr = "127.0.0.1:54321"
	prodReq.Header.Set("X-Forwarded-Proto", "https")
	prodReq.Header.Set("Origin", "http://beacon.example.com")
	if srv.isSameOriginRequest(prodReq) {
		t.Fatalf("expected non-loopback http Origin on HTTPS request to stay rejected even when allowDevCORS=true")
	}
}

func TestPasskeyOriginSchemeEnforcement_EndToEnd(t *testing.T) {
	srv, _, sessTok := newTestHardeningServer(t)
	if err := srv.SetTrustedProxies([]string{"127.0.0.1"}); err != nil {
		t.Fatalf("SetTrustedProxies: %v", err)
	}
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	host := "127.0.0.1:8443"
	rpID := "127.0.0.1"
	httpsOrigin := "https://" + host
	httpOrigin := "http://" + host

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	credIDRaw := []byte("e2e-scheme-passkey-cred-01")
	credID := base64.RawURLEncoding.EncodeToString(credIDRaw)

	newHTTPSReq := func(method, path string, body any, origin string, withAuth bool) *http.Request {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, "http://"+host+path, rdr)
		req.Host = host
		req.RemoteAddr = "127.0.0.1:55555"
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("Content-Type", "application/json")
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if withAuth {
			req.Header.Set("X-Beacon-Request", "1")
			req.Header.Set(csrfHeaderName, csrfTok)
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		}
		return req
	}

	beginChallenge := func(path string, withAuth bool) string {
		req := newHTTPSReq(http.MethodPost, path, nil, httpsOrigin, withAuth)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST %s status=%d body=%s", path, rec.Code, rec.Body.String())
		}
		var env struct {
			Data struct {
				Challenge string `json:"challenge"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || env.Data.Challenge == "" {
			t.Fatalf("decode challenge from %s: %v body=%s", path, err, rec.Body.String())
		}
		return env.Data.Challenge
	}

	// Grant Step-Up via POST /api/v1/auth/step-up before testing Passkey registration origin enforcement.
	suRec := httptest.NewRecorder()
	handler.ServeHTTP(suRec, newHTTPSReq(http.MethodPost, "/api/v1/auth/step-up", map[string]any{
		"password": "test-admin-pass-2026",
	}, httpsOrigin, true))
	if suRec.Code != http.StatusOK {
		t.Fatalf("step-up failed: status=%d body=%s", suRec.Code, suRec.Body.String())
	}

	// --- 1. register/finish ---
	regCh1 := beginChallenge("/api/v1/auth/passkeys/register/begin", true)
	cdHTTP, attObj := testBuildRegistrationPayload(t, priv, credIDRaw, regCh1, httpOrigin, rpID)

	// 1a. http:// Origin header on HTTPS -> 403
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/register/finish", map[string]any{
		"challenge":          regCh1,
		"name":               "Downgraded Key",
		"client_data_json":   cdHTTP,
		"attestation_object": attObj,
	}, httpOrigin, true))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("register/finish with http Origin on HTTPS expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 1b. No Origin header, but clientDataJSON.origin is http:// on HTTPS -> 400 (origin mismatch)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/register/finish", map[string]any{
		"challenge":          regCh1,
		"name":               "Downgraded Key",
		"client_data_json":   cdHTTP,
		"attestation_object": attObj,
	}, "", true))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "origin mismatch") {
		t.Fatalf("register/finish with http clientDataJSON on HTTPS expected 400 origin mismatch, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 1c. Matching https:// Origin and clientDataJSON.origin -> 201
	regCh2 := beginChallenge("/api/v1/auth/passkeys/register/begin", true)
	cdHTTPS, attObjHTTPS := testBuildRegistrationPayload(t, priv, credIDRaw, regCh2, httpsOrigin, rpID)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/register/finish", map[string]any{
		"challenge":          regCh2,
		"name":               "Valid HTTPS Key",
		"client_data_json":   cdHTTPS,
		"attestation_object": attObjHTTPS,
	}, httpsOrigin, true))
	if rec.Code != http.StatusCreated {
		t.Fatalf("register/finish with https Origin expected 201, got %d body=%s", rec.Code, rec.Body.String())
	}

	// --- 2. login/finish ---
	loginCh1 := beginChallenge("/api/v1/auth/passkeys/login/begin", false)
	cdLoginHTTP, authLoginHTTP, sigLoginHTTP := testBuildAssertionPayload(t, priv, loginCh1, httpOrigin, rpID, 2)

	// 2a. http:// Origin header on HTTPS -> 403
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/login/finish", map[string]any{
		"challenge":          loginCh1,
		"credential_id":      credID,
		"client_data_json":   cdLoginHTTP,
		"authenticator_data": authLoginHTTP,
		"signature":          sigLoginHTTP,
	}, httpOrigin, false))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("login/finish with http Origin on HTTPS expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 2b. No Origin header, but clientDataJSON.origin is http:// on HTTPS -> 401 (origin mismatch)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/login/finish", map[string]any{
		"challenge":          loginCh1,
		"credential_id":      credID,
		"client_data_json":   cdLoginHTTP,
		"authenticator_data": authLoginHTTP,
		"signature":          sigLoginHTTP,
	}, "", false))
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "origin mismatch") {
		t.Fatalf("login/finish with http clientDataJSON on HTTPS expected 401 origin mismatch, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 2c. Matching https:// Origin and clientDataJSON.origin -> 200
	loginCh2 := beginChallenge("/api/v1/auth/passkeys/login/begin", false)
	cdLoginHTTPS, authLoginHTTPS, sigLoginHTTPS := testBuildAssertionPayload(t, priv, loginCh2, httpsOrigin, rpID, 2)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/passkeys/login/finish", map[string]any{
		"challenge":          loginCh2,
		"credential_id":      credID,
		"client_data_json":   cdLoginHTTPS,
		"authenticator_data": authLoginHTTPS,
		"signature":          sigLoginHTTPS,
	}, httpsOrigin, false))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"authenticated":true`) {
		t.Fatalf("login/finish with https Origin expected 200 authenticated, got %d body=%s", rec.Code, rec.Body.String())
	}

	// --- 3. step-up/passkey/finish ---
	stepCh1 := beginChallenge("/api/v1/auth/step-up/passkey/begin", true)
	cdStepHTTP, authStepHTTP, sigStepHTTP := testBuildAssertionPayload(t, priv, stepCh1, httpOrigin, rpID, 3)

	// 3a. http:// Origin header on HTTPS -> 403
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/step-up/passkey/finish", map[string]any{
		"challenge":          stepCh1,
		"credential_id":      credID,
		"client_data_json":   cdStepHTTP,
		"authenticator_data": authStepHTTP,
		"signature":          sigStepHTTP,
	}, httpOrigin, true))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("step-up/passkey/finish with http Origin on HTTPS expected 403, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 3b. No Origin header, but clientDataJSON.origin is http:// on HTTPS -> 401 (origin mismatch)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/step-up/passkey/finish", map[string]any{
		"challenge":          stepCh1,
		"credential_id":      credID,
		"client_data_json":   cdStepHTTP,
		"authenticator_data": authStepHTTP,
		"signature":          sigStepHTTP,
	}, "", true))
	if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), "origin mismatch") {
		t.Fatalf("step-up/passkey/finish with http clientDataJSON on HTTPS expected 401 origin mismatch, got %d body=%s", rec.Code, rec.Body.String())
	}

	// 3c. Matching https:// Origin and clientDataJSON.origin -> 200
	stepCh2 := beginChallenge("/api/v1/auth/step-up/passkey/begin", true)
	cdStepHTTPS, authStepHTTPS, sigStepHTTPS := testBuildAssertionPayload(t, priv, stepCh2, httpsOrigin, rpID, 3)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, newHTTPSReq(http.MethodPost, "/api/v1/auth/step-up/passkey/finish", map[string]any{
		"challenge":          stepCh2,
		"credential_id":      credID,
		"client_data_json":   cdStepHTTPS,
		"authenticator_data": authStepHTTPS,
		"signature":          sigStepHTTPS,
	}, httpsOrigin, true))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"verified":true`) {
		t.Fatalf("step-up/passkey/finish with https Origin expected 200 verified, got %d body=%s", rec.Code, rec.Body.String())
	}
}

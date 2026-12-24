package api

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/totp"
)

func TestCSPHeaderAndTOTPLifecycle(t *testing.T) {
	_, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	client := &http.Client{Timeout: 5 * time.Second}

	// 1. Setup system and verify CSP response header
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon Security Test",
	})
	setupResp, err := client.Post(httpSrv.URL+"/api/v1/setup", "application/json", bytes.NewReader(setupBody))
	if err != nil || setupResp.StatusCode != http.StatusCreated {
		t.Fatalf("setup failed: resp=%v err=%v", setupResp, err)
	}
	csp := setupResp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self'") || !strings.Contains(csp, "object-src 'none'") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatalf("missing expected CSP directives: %q", csp)
	}
	var setupEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	_ = json.NewDecoder(setupResp.Body).Decode(&setupEnv)
	csrfToken := setupEnv.Data.CSRFToken
	cookies := setupResp.Cookies()
	_ = setupResp.Body.Close()

	doAuthJSON := func(method, path string, body any) *http.Response {
		var r *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		} else {
			r = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, httpSrv.URL+path, r)
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("X-Beacon-Request", "1")
		if isMutatingMethod(method) {
			req.Header.Set(csrfHeaderName, csrfToken)
		}
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(cookies[0])
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// 2. Initial TOTP status is disabled
	statusResp := doAuthJSON(http.MethodGet, "/api/v1/auth/totp", nil)
	var statusEnv protocol.ApiResponse[struct {
		Enabled           bool `json:"enabled"`
		RecoveryRemaining int  `json:"recovery_remaining"`
	}]
	_ = json.NewDecoder(statusResp.Body).Decode(&statusEnv)
	_ = statusResp.Body.Close()
	if statusEnv.Data.Enabled || statusEnv.Data.RecoveryRemaining != 0 {
		t.Fatalf("expected TOTP disabled initially, got %+v", statusEnv.Data)
	}

	// 2b. Complete Step-Up before enrolling TOTP
	stepUpResp := doAuthJSON(http.MethodPost, "/api/v1/auth/step-up", map[string]any{
		"password": "StrongPass2026!",
	})
	_ = stepUpResp.Body.Close()
	if stepUpResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on step-up, got %d", stepUpResp.StatusCode)
	}

	// 3. Begin TOTP setup
	beginResp := doAuthJSON(http.MethodPost, "/api/v1/auth/totp/setup", map[string]any{})
	var beginEnv protocol.ApiResponse[struct {
		Secret     string `json:"secret"`
		OTPAuthURI string `json:"otpauth_uri"`
	}]
	_ = json.NewDecoder(beginResp.Body).Decode(&beginEnv)
	_ = beginResp.Body.Close()
	if beginResp.StatusCode != http.StatusOK || beginEnv.Data.Secret == "" || !strings.HasPrefix(beginEnv.Data.OTPAuthURI, "otpauth://totp/") {
		t.Fatalf("unexpected begin setup response: status=%d data=%+v", beginResp.StatusCode, beginEnv.Data)
	}

	// 4. Confirm with wrong code fails
	badConfirm := doAuthJSON(http.MethodPost, "/api/v1/auth/totp/confirm", map[string]any{"code": "000000"})
	_ = badConfirm.Body.Close()
	if badConfirm.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for wrong confirm code, got %d", badConfirm.StatusCode)
	}

	// 5. Confirm with valid TOTP code activates 2FA and returns 8 recovery codes
	validCode, err := totp.GenerateCode(beginEnv.Data.Secret, time.Now())
	if err != nil {
		t.Fatalf("GenerateCode: %v", err)
	}
	confirmResp := doAuthJSON(http.MethodPost, "/api/v1/auth/totp/confirm", map[string]any{"code": validCode})
	var confirmEnv protocol.ApiResponse[struct {
		Enabled       bool     `json:"enabled"`
		RecoveryCodes []string `json:"recovery_codes"`
	}]
	_ = json.NewDecoder(confirmResp.Body).Decode(&confirmEnv)
	_ = confirmResp.Body.Close()
	if confirmResp.StatusCode != http.StatusOK || !confirmEnv.Data.Enabled || len(confirmEnv.Data.RecoveryCodes) != 8 {
		t.Fatalf("unexpected confirm response: status=%d data=%+v", confirmResp.StatusCode, confirmEnv.Data)
	}

	doLogin := func(payload map[string]any) *http.Response {
		b, _ := json.Marshal(payload)
		req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/auth/login", bytes.NewReader(b))
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("login: %v", err)
		}
		return resp
	}

	// 6. Login without totp_code returns requires_totp=true without session cookie
	step1Resp := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!"})
	var step1Env protocol.ApiResponse[struct {
		Authenticated bool `json:"authenticated"`
		RequiresTOTP  bool `json:"requires_totp"`
	}]
	_ = json.NewDecoder(step1Resp.Body).Decode(&step1Env)
	step1Cookies := step1Resp.Cookies()
	_ = step1Resp.Body.Close()
	if step1Resp.StatusCode != http.StatusOK || step1Env.Data.Authenticated || !step1Env.Data.RequiresTOTP || len(step1Cookies) != 0 {
		t.Fatalf("expected requires_totp=true without cookie, got status=%d data=%+v cookies=%d", step1Resp.StatusCode, step1Env.Data, len(step1Cookies))
	}

	// 7. Login with invalid totp_code returns 401
	badStep2 := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!", "totp_code": "111222"})
	_ = badStep2.Body.Close()
	if badStep2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong totp_code, got %d", badStep2.StatusCode)
	}

	// 8. Login with valid TOTP code succeeds and sets session cookie
	step2Code, _ := totp.GenerateCode(beginEnv.Data.Secret, time.Now())
	okStep2 := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!", "totp_code": step2Code})
	okCookies := okStep2.Cookies()
	_ = okStep2.Body.Close()
	if okStep2.StatusCode != http.StatusOK || len(okCookies) == 0 {
		t.Fatalf("expected 200 + session cookie on valid TOTP login, got status=%d cookies=%d", okStep2.StatusCode, len(okCookies))
	}

	// 9. Login with one-time recovery code succeeds once and fails on reuse
	recCode := confirmEnv.Data.RecoveryCodes[0]
	recLogin1 := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!", "totp_code": recCode})
	_ = recLogin1.Body.Close()
	if recLogin1.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on recovery code login, got %d", recLogin1.StatusCode)
	}
	recLogin2 := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!", "totp_code": recCode})
	_ = recLogin2.Body.Close()
	if recLogin2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on reused recovery code, got %d", recLogin2.StatusCode)
	}

	// 10. Disable TOTP requires valid password + valid code
	disableCode, _ := totp.GenerateCode(beginEnv.Data.Secret, time.Now())
	disResp := doAuthJSON(http.MethodPost, "/api/v1/auth/totp/disable", map[string]any{
		"password": "StrongPass2026!",
		"code":     disableCode,
	})
	_ = disResp.Body.Close()
	if disResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on disable TOTP, got %d", disResp.StatusCode)
	}

	// After disabling, normal password login works directly
	directLogin := doLogin(map[string]any{"username": "admin", "password": "StrongPass2026!"})
	directCookies := directLogin.Cookies()
	_ = directLogin.Body.Close()
	if directLogin.StatusCode != http.StatusOK || len(directCookies) == 0 {
		t.Fatalf("expected direct login to succeed after disabling TOTP, got status=%d", directLogin.StatusCode)
	}

	// 11. Active sessions list & single session revoke
	sessResp := doAuthJSON(http.MethodGet, "/api/v1/auth/sessions", nil)
	var sessEnv protocol.ApiResponse[[]struct {
		ID        string `json:"id"`
		Username  string `json:"username"`
		IsCurrent bool   `json:"is_current"`
	}]
	_ = json.NewDecoder(sessResp.Body).Decode(&sessEnv)
	_ = sessResp.Body.Close()
	if sessResp.StatusCode != http.StatusOK || len(sessEnv.Data) < 2 {
		t.Fatalf("expected >= 2 active sessions, got status=%d count=%d", sessResp.StatusCode, len(sessEnv.Data))
	}
	var otherID string
	for _, s := range sessEnv.Data {
		if !s.IsCurrent {
			otherID = s.ID
			break
		}
	}
	if otherID == "" {
		t.Fatalf("expected at least one non-current session")
	}
	revResp := doAuthJSON(http.MethodDelete, "/api/v1/auth/sessions/"+otherID, nil)
	_ = revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 revoking session %s, got %d", otherID, revResp.StatusCode)
	}
}

func TestCredentialRoutes_UnconditionalStepUpAndActiveTOTPGuard(t *testing.T) {
	for _, requireStepUpFlag := range []bool{false, true} {
		t.Run(fmt.Sprintf("requireStepUp=%v", requireStepUpFlag), func(t *testing.T) {
			srv, coreStore, sessTok := newTestHardeningServer(t)
			srv.SetRequireStepUp(requireStepUpFlag)
			handler := srv.Handler()
			csrfTok := fetchTestCSRFToken(t, handler, sessTok)

			doReq := func(method, path string, body any) *httptest.ResponseRecorder {
				var rdr *bytes.Reader
				if body != nil {
					b, _ := json.Marshal(body)
					rdr = bytes.NewReader(b)
				} else {
					rdr = bytes.NewReader(nil)
				}
				req := httptest.NewRequest(method, "http://beacon.local"+path, rdr)
				req.Host = "beacon.local"
				req.Header.Set("Origin", "http://beacon.local")
				req.Header.Set("X-Beacon-Request", "1")
				req.Header.Set(csrfHeaderName, csrfTok)
				req.Header.Set("Content-Type", "application/json")
				req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				return rec
			}

			// 1. All 5 credential-management routes must reject unverified sessions with 403 STEP_UP_REQUIRED.
			routes := []struct {
				method string
				path   string
				body   any
			}{
				{http.MethodPost, "/api/v1/auth/passkeys/register/begin", map[string]any{}},
				{http.MethodPost, "/api/v1/auth/passkeys/register/finish", map[string]any{}},
				{http.MethodDelete, "/api/v1/auth/passkeys/pk-missing", nil},
				{http.MethodPost, "/api/v1/auth/totp/setup", map[string]any{}},
				{http.MethodPost, "/api/v1/auth/totp/confirm", map[string]any{"code": "123456"}},
			}
			for _, rt := range routes {
				rec := doReq(rt.method, rt.path, rt.body)
				if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), errCodeStepUp) {
					t.Fatalf("%s %s without Step-Up: expected 403 %s, got %d body=%s",
						rt.method, rt.path, errCodeStepUp, rec.Code, rec.Body.String())
				}
			}

			// 2. Complete Step-Up with password.
			suRec := doReq(http.MethodPost, "/api/v1/auth/step-up", map[string]any{
				"password": "test-admin-pass-2026",
			})
			if suRec.Code != http.StatusOK {
				t.Fatalf("step-up failed: %d body=%s", suRec.Code, suRec.Body.String())
			}

			// 3. Passkey register begin -> finish -> delete succeeds after Step-Up.
			pkBegin := doReq(http.MethodPost, "/api/v1/auth/passkeys/register/begin", map[string]any{})
			if pkBegin.Code != http.StatusOK {
				t.Fatalf("passkey register/begin after Step-Up: expected 200, got %d body=%s", pkBegin.Code, pkBegin.Body.String())
			}
			var pkBeginEnv protocol.ApiResponse[struct {
				Challenge string `json:"challenge"`
			}]
			if err := json.Unmarshal(pkBegin.Body.Bytes(), &pkBeginEnv); err != nil || pkBeginEnv.Data.Challenge == "" {
				t.Fatalf("decode passkey register challenge: %v body=%s", err, pkBegin.Body.String())
			}

			priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
			if err != nil {
				t.Fatalf("GenerateKey: %v", err)
			}
			cdJSON, attObj := testBuildRegistrationPayload(t, priv, []byte("stepup-guard-cred-01"), pkBeginEnv.Data.Challenge, "http://beacon.local", "beacon.local")
			pkFinish := doReq(http.MethodPost, "/api/v1/auth/passkeys/register/finish", map[string]any{
				"challenge":          pkBeginEnv.Data.Challenge,
				"name":               "Guard Key",
				"client_data_json":   cdJSON,
				"attestation_object": attObj,
			})
			if pkFinish.Code != http.StatusCreated {
				t.Fatalf("passkey register/finish after Step-Up: expected 201, got %d body=%s", pkFinish.Code, pkFinish.Body.String())
			}
			var pkSavedEnv protocol.ApiResponse[struct {
				ID string `json:"id"`
			}]
			if err := json.Unmarshal(pkFinish.Body.Bytes(), &pkSavedEnv); err != nil || pkSavedEnv.Data.ID == "" {
				t.Fatalf("decode saved passkey: %v body=%s", err, pkFinish.Body.String())
			}
			pkDel := doReq(http.MethodDelete, "/api/v1/auth/passkeys/"+pkSavedEnv.Data.ID, nil)
			if pkDel.Code != http.StatusOK {
				t.Fatalf("passkey delete after Step-Up: expected 200, got %d body=%s", pkDel.Code, pkDel.Body.String())
			}

			// 4. First-time TOTP setup & confirm succeeds after Step-Up.
			totpBegin := doReq(http.MethodPost, "/api/v1/auth/totp/setup", map[string]any{})
			if totpBegin.Code != http.StatusOK {
				t.Fatalf("totp/setup after Step-Up: expected 200, got %d body=%s", totpBegin.Code, totpBegin.Body.String())
			}
			var totpBeginEnv protocol.ApiResponse[struct {
				Secret string `json:"secret"`
			}]
			if err := json.Unmarshal(totpBegin.Body.Bytes(), &totpBeginEnv); err != nil || totpBeginEnv.Data.Secret == "" {
				t.Fatalf("decode totp secret: %v body=%s", err, totpBegin.Body.String())
			}
			code1, err := totp.GenerateCode(totpBeginEnv.Data.Secret, time.Now())
			if err != nil {
				t.Fatalf("GenerateCode: %v", err)
			}
			totpConfirm := doReq(http.MethodPost, "/api/v1/auth/totp/confirm", map[string]any{"code": code1})
			if totpConfirm.Code != http.StatusOK {
				t.Fatalf("totp/confirm after Step-Up: expected 200, got %d body=%s", totpConfirm.Code, totpConfirm.Body.String())
			}
			var totpConfirmEnv protocol.ApiResponse[struct {
				RecoveryCodes []string `json:"recovery_codes"`
			}]
			if err := json.Unmarshal(totpConfirm.Body.Bytes(), &totpConfirmEnv); err != nil || len(totpConfirmEnv.Data.RecoveryCodes) != 8 {
				t.Fatalf("decode totp confirm: %v body=%s", err, totpConfirm.Body.String())
			}

			// 5. While TOTP is enabled, calling /totp/setup or /totp/confirm again (even with valid Step-Up) returns 409 Conflict.
			totpBegin2 := doReq(http.MethodPost, "/api/v1/auth/totp/setup", map[string]any{})
			if totpBegin2.Code != http.StatusConflict || !strings.Contains(totpBegin2.Body.String(), string(protocol.ErrConflict)) {
				t.Fatalf("second totp/setup while active: expected 409 CONFLICT, got %d body=%s", totpBegin2.Code, totpBegin2.Body.String())
			}
			totpConfirm2 := doReq(http.MethodPost, "/api/v1/auth/totp/confirm", map[string]any{"code": code1})
			if totpConfirm2.Code != http.StatusConflict || !strings.Contains(totpConfirm2.Body.String(), string(protocol.ErrConflict)) {
				t.Fatalf("second totp/confirm while active: expected 409 CONFLICT, got %d body=%s", totpConfirm2.Code, totpConfirm2.Body.String())
			}

			// Active TOTP secret and recovery codes remain intact.
			if _, ok, err := coreStore.VerifyTOTPOrRecovery("admin", code1, time.Now()); err != nil || !ok {
				t.Fatalf("expected original TOTP secret to remain valid after rejected overwrite: ok=%v err=%v", ok, err)
			}
			if enabled, rem, err := coreStore.GetTOTPStatus("admin"); err != nil || !enabled || rem != 8 {
				t.Fatalf("expected TOTP enabled with 8 recovery codes remaining, got enabled=%v rem=%d err=%v", enabled, rem, err)
			}

			// 6. Disabling TOTP via /api/v1/auth/totp/disable still works and permits re-enrollment.
			disRec := doReq(http.MethodPost, "/api/v1/auth/totp/disable", map[string]any{
				"password": "test-admin-pass-2026",
				"code":     code1,
			})
			if disRec.Code != http.StatusOK {
				t.Fatalf("totp/disable failed: expected 200, got %d body=%s", disRec.Code, disRec.Body.String())
			}
			totpBegin3 := doReq(http.MethodPost, "/api/v1/auth/totp/setup", map[string]any{})
			if totpBegin3.Code != http.StatusOK {
				t.Fatalf("totp/setup after disable: expected 200, got %d body=%s", totpBegin3.Code, totpBegin3.Body.String())
			}
		})
	}
}

func TestDisableTOTPRateLimitAndUnauthorizedStatus(t *testing.T) {
	setupWithTOTP := func(t *testing.T) (*Server, http.Handler, string, string, string) {
		t.Helper()
		srv, _, sessTok := newTestHardeningServer(t)
		handler := srv.Handler()
		csrfTok := fetchTestCSRFToken(t, handler, sessTok)

		doJSON := func(path string, body any) *httptest.ResponseRecorder {
			b, _ := json.Marshal(body)
			req := httptest.NewRequest(http.MethodPost, "http://beacon.local"+path, bytes.NewReader(b))
			req.RemoteAddr = "198.51.100.20:12345"
			req.Host = "beacon.local"
			req.Header.Set("Origin", "http://beacon.local")
			req.Header.Set("X-Beacon-Request", "1")
			req.Header.Set(csrfHeaderName, csrfTok)
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			return rec
		}

		if rec := doJSON("/api/v1/auth/step-up", map[string]any{"password": "test-admin-pass-2026"}); rec.Code != http.StatusOK {
			t.Fatalf("step-up failed: %d body=%s", rec.Code, rec.Body.String())
		}
		beginRec := doJSON("/api/v1/auth/totp/setup", map[string]any{})
		if beginRec.Code != http.StatusOK {
			t.Fatalf("totp/setup failed: %d body=%s", beginRec.Code, beginRec.Body.String())
		}
		var beginEnv protocol.ApiResponse[struct {
			Secret string `json:"secret"`
		}]
		if err := json.Unmarshal(beginRec.Body.Bytes(), &beginEnv); err != nil || beginEnv.Data.Secret == "" {
			t.Fatalf("decode totp secret: %v body=%s", err, beginRec.Body.String())
		}
		code, err := totp.GenerateCode(beginEnv.Data.Secret, time.Now())
		if err != nil {
			t.Fatalf("GenerateCode: %v", err)
		}
		if rec := doJSON("/api/v1/auth/totp/confirm", map[string]any{"code": code}); rec.Code != http.StatusOK {
			t.Fatalf("totp/confirm failed: %d body=%s", rec.Code, rec.Body.String())
		}
		return srv, handler, sessTok, csrfTok, beginEnv.Data.Secret
	}

	doDisableRaw := func(handler http.Handler, sessTok, csrfTok, payload string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://beacon.local/api/v1/auth/totp/disable", strings.NewReader(payload))
		req.RemoteAddr = "198.51.100.20:12345"
		req.Host = "beacon.local"
		req.Header.Set("Origin", "http://beacon.local")
		req.Header.Set("X-Beacon-Request", "1")
		req.Header.Set(csrfHeaderName, csrfTok)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	invalidCodeFor := func(t *testing.T, secret string) string {
		t.Helper()
		valid, err := totp.GenerateCode(secret, time.Now())
		if err != nil {
			t.Fatalf("GenerateCode: %v", err)
		}
		if valid == "000000" {
			return "111111"
		}
		return "000000"
	}

	t.Run("invalid_code_returns_401_and_success_resets_counter", func(t *testing.T) {
		srv, handler, sessTok, csrfTok, secret := setupWithTOTP(t)

		// Malformed JSON returns 400 and does not record a credential failure.
		if rec := doDisableRaw(handler, sessTok, csrfTok, "{bad-json"); rec.Code != http.StatusBadRequest {
			t.Fatalf("malformed json: expected 400, got %d body=%s", rec.Code, rec.Body.String())
		}
		if srv.loginLimiter.size() != 0 {
			t.Fatalf("expected malformed json not to record failure, got size=%d", srv.loginLimiter.size())
		}

		// Invalid TOTP code must return 401 UNAUTHORIZED (uniform with invalid password).
		badCode := invalidCodeFor(t, secret)
		for i := 0; i < 2; i++ {
			payload := fmt.Sprintf(`{"password":"test-admin-pass-2026","code":%q}`, badCode)
			rec := doDisableRaw(handler, sessTok, csrfTok, payload)
			if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
				t.Fatalf("invalid TOTP code attempt %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
			}
		}

		// Invalid password also returns 401 UNAUTHORIZED.
		for i := 0; i < 2; i++ {
			rec := doDisableRaw(handler, sessTok, csrfTok, `{"password":"wrong-password","code":"000000"}`)
			if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
				t.Fatalf("invalid password attempt %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
			}
		}

		// Valid credentials on the 5th attempt succeed and reset the rate limiter counter.
		validCode, err := totp.GenerateCode(secret, time.Now())
		if err != nil {
			t.Fatalf("GenerateCode: %v", err)
		}
		okRec := doDisableRaw(handler, sessTok, csrfTok, fmt.Sprintf(`{"password":"test-admin-pass-2026","code":%q}`, validCode))
		if okRec.Code != http.StatusOK {
			t.Fatalf("valid disable after 4 failures: expected 200, got %d body=%s", okRec.Code, okRec.Body.String())
		}
		if srv.loginLimiter.size() != 0 {
			t.Fatalf("expected valid disable to reset rate limiter, got size=%d", srv.loginLimiter.size())
		}
	})

	t.Run("lockout_after_five_failures", func(t *testing.T) {
		_, handler, sessTok, csrfTok, secret := setupWithTOTP(t)
		badCode := invalidCodeFor(t, secret)

		// 3 invalid TOTP code failures + 2 invalid password failures = 5 failures total.
		for i := 0; i < 3; i++ {
			payload := fmt.Sprintf(`{"password":"test-admin-pass-2026","code":%q}`, badCode)
			rec := doDisableRaw(handler, sessTok, csrfTok, payload)
			if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
				t.Fatalf("bad code failure %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
			}
		}
		for i := 0; i < 2; i++ {
			rec := doDisableRaw(handler, sessTok, csrfTok, `{"password":"wrong-password","code":"000000"}`)
			if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), string(protocol.ErrUnauthorized)) {
				t.Fatalf("bad password failure %d: expected 401 UNAUTHORIZED, got %d body=%s", i+1, rec.Code, rec.Body.String())
			}
		}

		// 6th attempt must be rejected with 429 TOO_MANY_REQUESTS even with valid credentials.
		validCode, err := totp.GenerateCode(secret, time.Now())
		if err != nil {
			t.Fatalf("GenerateCode: %v", err)
		}
		lockedRec := doDisableRaw(handler, sessTok, csrfTok, fmt.Sprintf(`{"password":"test-admin-pass-2026","code":%q}`, validCode))
		if lockedRec.Code != http.StatusTooManyRequests || !strings.Contains(lockedRec.Body.String(), string(protocol.ErrTooManyRequests)) {
			t.Fatalf("6th attempt after 5 failures: expected 429 TOO_MANY_REQUESTS, got %d body=%s", lockedRec.Code, lockedRec.Body.String())
		}
	})
}


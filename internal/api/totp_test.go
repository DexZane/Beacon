package api

import (
	"bytes"
	"encoding/json"
	"net/http"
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

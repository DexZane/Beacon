package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/webauthn"
)

const (
	defaultStepUpTTL = 10 * time.Minute
	errCodeStepUp    = "STEP_UP_REQUIRED"
)

type stepUpStore struct {
	mu      sync.Mutex
	windows map[string]time.Time
}

func newStepUpStore() *stepUpStore {
	return &stepUpStore{
		windows: make(map[string]time.Time),
	}
}

func (st *stepUpStore) grant(sessionHash string, ttl time.Duration) time.Time {
	if ttl <= 0 {
		ttl = defaultStepUpTTL
	}
	exp := time.Now().Add(ttl)
	st.mu.Lock()
	st.windows[sessionHash] = exp
	st.mu.Unlock()
	return exp
}

func (st *stepUpStore) isValid(sessionHash string, now time.Time) (bool, int64) {
	if sessionHash == "" {
		return false, 0
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	exp, ok := st.windows[sessionHash]
	if !ok {
		return false, 0
	}
	if !now.Before(exp) {
		delete(st.windows, sessionHash)
		return false, 0
	}
	return true, exp.Unix()
}

func (st *stepUpStore) revoke(sessionHash string) {
	if sessionHash == "" {
		return
	}
	st.mu.Lock()
	delete(st.windows, sessionHash)
	st.mu.Unlock()
}

func (st *stepUpStore) evictExpired(now time.Time) {
	st.mu.Lock()
	for k, exp := range st.windows {
		if !now.Before(exp) {
			delete(st.windows, k)
		}
	}
	st.mu.Unlock()
}

// SetRequireStepUp enables or disables mandatory Step-Up re-authentication for high-risk control-plane operations.
func (s *Server) SetRequireStepUp(enabled bool) {
	s.requireStepUpEnabled = enabled
}

func (s *Server) checkStepUpRequired(w http.ResponseWriter, r *http.Request) bool {
	if s.demoMode {
		return true
	}
	_, sessionHash, ok := s.currentActorSession(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return false
	}
	if valid, _ := s.stepUp.isValid(sessionHash, time.Now()); !valid {
		writeErr(w, http.StatusForbidden, errCodeStepUp, "高危操作需要二次身份验证，请先调用 POST /api/v1/auth/step-up 完成校验")
		return false
	}
	return true
}

func (s *Server) checkStepUp(w http.ResponseWriter, r *http.Request) bool {
	if !s.requireStepUpEnabled {
		return true
	}
	return s.checkStepUpRequired(w, r)
}

func (s *Server) requireStepUp(next http.HandlerFunc) http.HandlerFunc {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		if !s.checkStepUp(w, r) {
			return
		}
		next(w, r)
	})
}

func (s *Server) requireMandatoryStepUp(next http.HandlerFunc) http.HandlerFunc {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		if !s.checkStepUpRequired(w, r) {
			return
		}
		next(w, r)
	})
}

func (s *Server) handleGetStepUpStatus(w http.ResponseWriter, r *http.Request) {
	actor, sessionHash, _ := s.currentActorSession(r)
	verified, expiresAt := s.stepUp.isValid(sessionHash, time.Now())
	pks, _ := s.core.ListPasskeys(actor)
	writeOK(w, http.StatusOK, map[string]any{
		"required":        s.requireStepUpEnabled,
		"verified":        verified,
		"expires_at":      expiresAt,
		"passkey_enabled": len(pks) > 0,
	})
}

func (s *Server) handleStepUp(w http.ResponseWriter, r *http.Request) {
	actor, sessionHash, ok := s.currentActorSession(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return
	}
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", retrySec))
		return
	}

	var body struct {
		Password string `json:"password"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	validPwd, err := s.core.VerifyLogin(actor, body.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !validPwd {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "管理员密码校验失败", "password")
		return
	}

	totpEnabled, _, err := s.core.GetTOTPStatus(actor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if totpEnabled {
		if strings.TrimSpace(body.TOTPCode) == "" {
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "已启用两步验证，请同时提供 TOTP 验证码", "totp_code")
			return
		}
		_, totpOK, err := s.core.VerifyTOTPOrRecovery(actor, body.TOTPCode, now)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		if !totpOK {
			s.loginLimiter.recordFailure(ip, now)
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "两步验证码错误", "totp_code")
			return
		}
	}

	s.loginLimiter.reset(ip)
	exp := s.stepUp.grant(sessionHash, defaultStepUpTTL)
	s.recordAudit(actor, "auth.step_up", "auth", actor, "完成高危操作二次身份验证（有效期 10 分钟）")
	writeOK(w, http.StatusOK, map[string]any{
		"verified":   true,
		"expires_at": exp.Unix(),
	})
}

func (s *Server) handleStepUpPasskeyBegin(w http.ResponseWriter, r *http.Request) {
	actor, _, ok := s.currentActorSession(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return
	}
	pks, err := s.core.ListPasskeys(actor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if len(pks) == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "当前账号尚未绑定 Passkey")
		return
	}
	challenge, err := webauthn.GenerateChallenge()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "生成挑战码失败")
		return
	}
	_, rpID := s.requestOriginAndRPID(r)
	allow := make([]map[string]any, 0, len(pks))
	for _, pk := range pks {
		allow = append(allow, map[string]any{
			"type": "public-key",
			"id":   pk.CredentialID,
		})
	}
	s.passkeyChallenges.put(challenge, actor, "stepup")
	writeOK(w, http.StatusOK, map[string]any{
		"challenge":        challenge,
		"rpId":             rpID,
		"allowCredentials": allow,
		"userVerification": "preferred",
		"timeout":          60000,
	})
}

func (s *Server) handleStepUpPasskeyFinish(w http.ResponseWriter, r *http.Request) {
	actor, sessionHash, ok := s.currentActorSession(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return
	}
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", retrySec))
		return
	}
	var body struct {
		Challenge         string `json:"challenge"`
		CredentialID      string `json:"credential_id"`
		ClientDataJSON    string `json:"client_data_json"`
		AuthenticatorData string `json:"authenticator_data"`
		Signature         string `json:"signature"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	ent, valid := s.passkeyChallenges.take(body.Challenge, "stepup")
	if !valid || ent.Username != actor {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "二次验证挑战已过期，请重试")
		return
	}
	pk, err := s.core.GetPasskeyByCredentialID(strings.TrimRight(strings.TrimSpace(body.CredentialID), "="))
	if err != nil || pk == nil || pk.Username != actor {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "未找到当前账号对应的 Passkey 凭证")
		return
	}
	clientData, err := webauthn.DecodeBase64URL(body.ClientDataJSON)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无效的 clientDataJSON")
		return
	}
	authData, err := webauthn.DecodeBase64URL(body.AuthenticatorData)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无效的 authenticatorData")
		return
	}
	sig, err := webauthn.DecodeBase64URL(body.Signature)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无效的签名数据")
		return
	}
	origin, rpID := s.requestOriginAndRPID(r)
	newCount, err := webauthn.VerifyAssertion(ent.Challenge, origin, rpID, pk.PublicKeyCOSE, pk.SignCount, clientData, authData, sig)
	if err != nil {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, fmt.Sprintf("Passkey 二次验证失败: %v", err))
		return
	}
	_ = s.core.UpdatePasskeyUsage(pk.ID, newCount)
	s.loginLimiter.reset(ip)
	exp := s.stepUp.grant(sessionHash, defaultStepUpTTL)
	s.recordAudit(actor, "auth.step_up", "auth", pk.ID, fmt.Sprintf("通过 Passkey (%s) 完成高危操作二次身份验证（有效期 10 分钟）", pk.Name))
	writeOK(w, http.StatusOK, map[string]any{
		"verified":   true,
		"expires_at": exp.Unix(),
	})
}

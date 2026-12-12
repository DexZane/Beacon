package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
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

func (s *Server) checkStepUp(w http.ResponseWriter, r *http.Request) bool {
	if !s.requireStepUpEnabled || s.demoMode {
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

func (s *Server) requireStepUp(next http.HandlerFunc) http.HandlerFunc {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		if !s.checkStepUp(w, r) {
			return
		}
		next(w, r)
	})
}

func (s *Server) handleGetStepUpStatus(w http.ResponseWriter, r *http.Request) {
	_, sessionHash, _ := s.currentActorSession(r)
	verified, expiresAt := s.stepUp.isValid(sessionHash, time.Now())
	writeOK(w, http.StatusOK, map[string]any{
		"required":   s.requireStepUpEnabled,
		"verified":   verified,
		"expires_at": expiresAt,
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

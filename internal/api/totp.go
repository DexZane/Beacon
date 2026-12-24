package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/totp"
)

func (s *Server) handleGetTOTPStatus(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	enabled, remaining, err := s.core.GetTOTPStatus(actor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, map[string]any{
		"enabled":            enabled,
		"recovery_remaining": remaining,
	})
}

func (s *Server) handleBeginTOTPSetup(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	secret, err := totp.GenerateSecret()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "生成 TOTP 密钥失败")
		return
	}
	if err := s.core.BeginTOTPSetup(actor, secret); err != nil {
		if errors.Is(err, core.ErrTOTPAlreadyEnabled) {
			writeErr(w, http.StatusConflict, protocol.ErrConflict, "两步验证已启用，请先关闭当前两步验证后再重新绑定")
			return
		}
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	issuer := "Beacon"
	if site, err := s.core.GetSettings(); err == nil && strings.TrimSpace(site.SiteName) != "" {
		issuer = strings.TrimSpace(site.SiteName)
	}
	uri := totp.BuildOTPAuthURI(issuer, actor, secret)
	writeOK(w, http.StatusOK, map[string]any{
		"secret":      secret,
		"otpauth_uri": uri,
		"issuer":      issuer,
		"account":     actor,
	})
}

func (s *Server) handleConfirmTOTPSetup(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	codes, err := s.core.ConfirmTOTPSetup(actor, body.Code, time.Now())
	if errors.Is(err, core.ErrTOTPAlreadyEnabled) {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "两步验证已启用，请先关闭当前两步验证后再重新绑定")
		return
	}
	if errors.Is(err, core.ErrTOTPNotPending) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请先生成两步验证密钥再进行确认")
		return
	}
	if errors.Is(err, core.ErrInvalidTOTPCode) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "6 位动态验证码不正确，请确认设备时间准确后重试", "code")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "auth.totp_enable", "auth", actor, "启用管理员 TOTP 两步验证并生成 8 组恢复码")
	writeOK(w, http.StatusOK, map[string]any{
		"enabled":            true,
		"recovery_codes":     codes,
		"recovery_remaining": len(codes),
	})
}

func (s *Server) handleDisableTOTP(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("验证尝试过于频繁，请 %d 秒后再试", retrySec))
		return
	}
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "请求体 JSON 格式无效")
		return
	}
	err := s.core.DisableTOTP(actor, body.Password, body.Code, now)
	if errors.Is(err, core.ErrInvalidCredentials) {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "管理员密码不正确", "password")
		return
	}
	if errors.Is(err, core.ErrInvalidTOTPCode) {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "动态验证码或恢复码不正确", "code")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.loginLimiter.reset(ip)
	s.recordAudit(actor, "auth.totp_disable", "auth", actor, "关闭管理员 TOTP 两步验证")
	writeOK(w, http.StatusOK, map[string]any{
		"enabled":            false,
		"recovery_remaining": 0,
	})
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	actor, curHash, _ := s.currentActorSession(r)
	items, err := s.core.ListSessions(actor, curHash)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, items)
}

func (s *Server) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
	actor, curHash, _ := s.currentActorSession(r)
	prefix := strings.TrimSpace(r.PathValue("id"))
	if prefix == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "缺少会话 ID", "id")
		return
	}
	if curHash != "" && strings.HasPrefix(curHash, prefix) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无法在此吊销当前正在使用的会话，请使用退出登录")
		return
	}
	fullHash, found, err := s.core.RevokeSessionByPrefix(actor, prefix)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !found {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "会话不存在或已过期")
		return
	}
	s.stepUp.revoke(fullHash)
	s.csrf.revoke(fullHash)
	s.terminalTickets.revokeSession(fullHash)
	s.hub.DisconnectStreamBySession(fullHash)
	s.sseStreams.disconnectBySession(fullHash)
	s.recordAudit(actor, "auth.session_revoke", "auth", prefix, "手动吊销管理员历史登录会话")
	writeOK(w, http.StatusOK, map[string]string{"revoked": prefix})
}

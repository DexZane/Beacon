package api

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/webauthn"
)

const (
	passkeyChallengeTTL        = 5 * time.Minute
	maxPasskeyChallengeEntries = 1024
)

type passkeyChallengeEntry struct {
	Challenge string
	Username  string
	Kind      string // register | login | stepup
	ExpiresAt time.Time
	seq       uint64
}

type passkeyChallengeStore struct {
	mu         sync.Mutex
	entries    map[string]passkeyChallengeEntry
	maxEntries int
	nextSeq    uint64
}

func newPasskeyChallengeStore() *passkeyChallengeStore {
	return newPasskeyChallengeStoreWithMax(maxPasskeyChallengeEntries)
}

func newPasskeyChallengeStoreWithMax(maxEntries int) *passkeyChallengeStore {
	if maxEntries <= 0 {
		maxEntries = maxPasskeyChallengeEntries
	}
	return &passkeyChallengeStore{
		entries:    make(map[string]passkeyChallengeEntry),
		maxEntries: maxEntries,
	}
}

func (c *passkeyChallengeStore) evictExpired(now time.Time) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.evictExpiredLocked(now)
}

func (c *passkeyChallengeStore) evictExpiredLocked(now time.Time) int {
	removed := 0
	for k, v := range c.entries {
		if now.After(v.ExpiresAt) {
			delete(c.entries, k)
			removed++
		}
	}
	return removed
}

func (c *passkeyChallengeStore) size() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.entries)
}

func (c *passkeyChallengeStore) put(challenge, username, kind string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	maxEntries := c.maxEntries
	if maxEntries <= 0 {
		maxEntries = maxPasskeyChallengeEntries
	}
	if _, exists := c.entries[challenge]; !exists && len(c.entries) >= maxEntries {
		c.evictExpiredLocked(now)
		if len(c.entries) >= maxEntries {
			var oldestKey string
			var oldestSeq uint64
			for k, v := range c.entries {
				if oldestKey == "" || v.seq < oldestSeq {
					oldestKey = k
					oldestSeq = v.seq
				}
			}
			if oldestKey != "" {
				delete(c.entries, oldestKey)
			}
		}
	}
	c.nextSeq++
	c.entries[challenge] = passkeyChallengeEntry{
		Challenge: challenge,
		Username:  username,
		Kind:      kind,
		ExpiresAt: now.Add(passkeyChallengeTTL),
		seq:       c.nextSeq,
	}
}

func (c *passkeyChallengeStore) take(challenge, kind string) (passkeyChallengeEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ent, ok := c.entries[challenge]
	if !ok {
		return passkeyChallengeEntry{}, false
	}
	delete(c.entries, challenge)
	if ent.Kind != kind || time.Now().After(ent.ExpiresAt) {
		return passkeyChallengeEntry{}, false
	}
	return ent, true
}

func (s *Server) requestOriginAndRPID(r *http.Request) (string, string) {
	scheme := s.requestScheme(r)
	host := strings.TrimSpace(r.Host)
	if s.allowDevCORS {
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			if u, err := url.Parse(origin); err == nil &&
				strings.EqualFold(u.Scheme, "http") &&
				u.Host != "" &&
				isLoopbackHost(u.Host) &&
				isLoopbackHost(host) {
				return fmt.Sprintf("http://%s", u.Host), u.Hostname()
			}
		}
	}
	rpID := host
	if h, _, err := net.SplitHostPort(host); err == nil && h != "" {
		rpID = h
	}
	return fmt.Sprintf("%s://%s", scheme, host), rpID
}

func (s *Server) handleListPasskeys(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	items, err := s.core.ListPasskeys(actor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, items)
}

func (s *Server) handlePasskeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	challenge, err := webauthn.GenerateChallenge()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "生成挑战码失败")
		return
	}
	_, rpID := s.requestOriginAndRPID(r)
	rpName := "Beacon"
	if site, err := s.core.GetSettings(); err == nil && strings.TrimSpace(site.SiteName) != "" {
		rpName = strings.TrimSpace(site.SiteName)
	}
	existing, _ := s.core.ListPasskeys(actor)
	exclude := make([]map[string]any, 0, len(existing))
	for _, pk := range existing {
		exclude = append(exclude, map[string]any{
			"type": "public-key",
			"id":   pk.CredentialID,
		})
	}
	s.passkeyChallenges.put(challenge, actor, "register")
	writeOK(w, http.StatusOK, map[string]any{
		"challenge": challenge,
		"rp": map[string]string{
			"id":   rpID,
			"name": rpName,
		},
		"user": map[string]string{
			"id":          base64.RawURLEncoding.EncodeToString([]byte("beacon-admin:" + actor)),
			"name":        actor,
			"displayName": actor,
		},
		"pubKeyCredParams": []map[string]any{
			{"type": "public-key", "alg": -7},   // ES256
			{"type": "public-key", "alg": -257}, // RS256
		},
		"excludeCredentials": exclude,
		"authenticatorSelection": map[string]any{
			"residentKey":      "preferred",
			"userVerification": "preferred",
		},
		"timeout":     60000,
		"attestation": "none",
	})
}

func (s *Server) handlePasskeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Challenge         string   `json:"challenge"`
		Name              string   `json:"name"`
		ClientDataJSON    string   `json:"client_data_json"`
		AttestationObject string   `json:"attestation_object"`
		Transports        []string `json:"transports"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	ent, ok := s.passkeyChallenges.take(body.Challenge, "register")
	if !ok || ent.Username != actor {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "注册挑战已过期，请重试")
		return
	}
	clientData, err := webauthn.DecodeBase64URL(body.ClientDataJSON)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无效的 clientDataJSON")
		return
	}
	attObj, err := webauthn.DecodeBase64URL(body.AttestationObject)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "无效的 attestationObject")
		return
	}
	origin, rpID := s.requestOriginAndRPID(r)
	reg, err := webauthn.VerifyRegistration(ent.Challenge, origin, rpID, clientData, attObj)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, fmt.Sprintf("Passkey 注册校验失败: %v", err))
		return
	}
	saved, err := s.core.CreatePasskey(actor, body.Name, reg.CredentialID, reg.PublicKeyCOSE, reg.SignCount, strings.Join(body.Transports, ","))
	if err != nil {
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "该 Passkey 凭证已存在或保存失败")
		return
	}
	s.recordAudit(actor, "auth.passkey_register", "auth", saved.ID, fmt.Sprintf("绑定 Passkey 密钥 %s", saved.Name))
	writeOK(w, http.StatusCreated, saved)
}

func (s *Server) handleDeletePasskey(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := strings.TrimSpace(r.PathValue("id"))
	deleted, err := s.core.DeletePasskey(actor, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !deleted {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "Passkey 凭证不存在")
		return
	}
	s.recordAudit(actor, "auth.passkey_delete", "auth", id, fmt.Sprintf("移除 Passkey 密钥 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handlePasskeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	if allowed, retrySec := s.publicLimiter.allow(s.clientIP(r), time.Now()); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(retrySec))
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("Passkey 登录请求过于频繁，请 %d 秒后再试", retrySec))
		return
	}
	credIDs, err := s.core.ListAllPasskeyCredentialIDs()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if len(credIDs) == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "当前尚未绑定任何 Passkey，请先使用密码登录并在安全页绑定")
		return
	}
	challenge, err := webauthn.GenerateChallenge()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "生成挑战码失败")
		return
	}
	_, rpID := s.requestOriginAndRPID(r)
	allow := make([]map[string]any, 0, len(credIDs))
	for _, cid := range credIDs {
		allow = append(allow, map[string]any{
			"type": "public-key",
			"id":   cid,
		})
	}
	s.passkeyChallenges.put(challenge, "", "login")
	writeOK(w, http.StatusOK, map[string]any{
		"challenge":        challenge,
		"rpId":             rpID,
		"allowCredentials": allow,
		"userVerification": "preferred",
		"timeout":          60000,
	})
}

func (s *Server) handlePasskeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	now := time.Now()
	if allowed, retrySec := s.loginLimiter.allow(ip, now); !allowed {
		writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, fmt.Sprintf("登录尝试过于频繁，请 %d 秒后再试", retrySec))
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
	ent, ok := s.passkeyChallenges.take(body.Challenge, "login")
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "登录挑战已过期，请重新触发 Passkey 验证")
		return
	}
	pk, err := s.core.GetPasskeyByCredentialID(strings.TrimRight(strings.TrimSpace(body.CredentialID), "="))
	if err != nil || pk == nil {
		s.loginLimiter.recordFailure(ip, now)
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "未找到对应的 Passkey 凭证")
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
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, fmt.Sprintf("Passkey 验证失败: %v", err))
		return
	}

	_ = s.core.UpdatePasskeyUsage(pk.ID, newCount)
	s.loginLimiter.reset(ip)
	token, err := s.core.CreateSessionWithMeta(pk.Username, ip, r.UserAgent(), sessionTTL)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	csrfToken, _ := s.csrf.getOrCreate(core.HashToken(token), sessionTTL)
	s.setSessionCookie(w, r, token)
	s.recordAudit(pk.Username, "auth.passkey_login", "auth", pk.ID, fmt.Sprintf("管理员 %s 通过 Passkey (%s) 登录控制面", pk.Username, pk.Name))
	writeOK(w, http.StatusOK, map[string]any{"username": pk.Username, "authenticated": true, "csrf_token": csrfToken})
}

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"beacon/internal/hooks"
	"beacon/internal/protocol"
)

const (
	scopeNodesRead   = "nodes:read"
	scopeMetricsRead = "metrics:read"
	scopeProbesRead  = "probes:read"
	scopeEventsRead  = "events:read"

	maxLogoURLLen   = 512
	maxCustomCSSLen = 16384
)

var hexColorRe = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)

func isValidTokenScope(scope string) bool {
	switch scope {
	case scopeNodesRead, scopeMetricsRead, scopeProbesRead, scopeEventsRead:
		return true
	default:
		return false
	}
}

func hasScope(scopes []string, want string) bool {
	for _, s := range scopes {
		if s == want {
			return true
		}
	}
	return false
}

func extractBearerToken(r *http.Request) (string, bool) {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) < 7 || !strings.EqualFold(auth[:7], "Bearer ") {
		return "", false
	}
	return strings.TrimSpace(auth[7:]), true
}

type apiTokenContextKey struct{}

func (s *Server) validateAPIToken(raw string) (*protocol.APIToken, error) {
	if s.validateAPITokenFn != nil {
		return s.validateAPITokenFn(raw)
	}
	return s.core.ValidateAPIToken(raw)
}

func (s *Server) validateAPITokenCached(r *http.Request, raw string) (*protocol.APIToken, error) {
	cache := getRequestAuthCache(r)
	if cache != nil {
		cache.mu.Lock()
		if cache.bearerLoaded && cache.bearerRaw == raw {
			tok, err := cache.bearerToken, cache.bearerErr
			cache.mu.Unlock()
			return tok, err
		}
		cache.mu.Unlock()
	}
	tok, err := s.validateAPIToken(raw)
	if cache != nil {
		cache.mu.Lock()
		cache.bearerLoaded = true
		cache.bearerRaw = raw
		cache.bearerToken = tok
		cache.bearerErr = err
		cache.mu.Unlock()
	}
	return tok, err
}

func (s *Server) requireReadScope(scope string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw, hasBearer := extractBearerToken(r)
		if !hasBearer {
			next(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeErr(w, http.StatusForbidden, protocol.ErrForbidden, "API Token 仅允许只读 GET 请求")
			return
		}
		tok, err := s.validateAPITokenCached(r, raw)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		if tok == nil {
			writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "API Token 无效、已过期或已吊销")
			return
		}
		if !hasScope(tok.Scopes, scope) {
			writeErr(w, http.StatusForbidden, protocol.ErrForbidden, fmt.Sprintf("API Token 缺少所需作用域: %s", scope))
			return
		}
		ctx := context.WithValue(r.Context(), apiTokenContextKey{}, tok)
		next(w, r.WithContext(ctx))
	}
}

func (s *Server) requireAuthOrReadScope(scope string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, hasBearer := extractBearerToken(r); hasBearer {
			s.requireReadScope(scope, next)(w, r)
			return
		}
		s.requireAuth(next)(w, r)
	}
}

func (s *Server) hasValidBearerToken(r *http.Request) bool {
	raw, hasBearer := extractBearerToken(r)
	if !hasBearer || raw == "" {
		return false
	}
	tok, err := s.validateAPITokenCached(r, raw)
	return err == nil && tok != nil
}

func (s *Server) validBearerTokenIDWithScope(r *http.Request, scope string) (string, int64, bool) {
	if tok, ok := r.Context().Value(apiTokenContextKey{}).(*protocol.APIToken); ok && tok != nil {
		if !hasScope(tok.Scopes, scope) {
			return "", 0, false
		}
		return tok.ID, tok.ExpiresAt, true
	}
	raw, hasBearer := extractBearerToken(r)
	if !hasBearer {
		return "", 0, false
	}
	tok, err := s.validateAPITokenCached(r, raw)
	if err != nil || tok == nil {
		return "", 0, false
	}
	if !hasScope(tok.Scopes, scope) {
		return "", 0, false
	}
	return tok.ID, tok.ExpiresAt, true
}

func (s *Server) hasValidBearerScope(r *http.Request, scope string) bool {
	_, _, ok := s.validBearerTokenIDWithScope(r, scope)
	return ok
}

// ---------- X1: Brand & Style validation ----------

func validateLogoURL(raw string) (string, bool) {
	u := strings.TrimSpace(raw)
	if u == "" {
		return "", true
	}
	if len(u) > maxLogoURLLen {
		return "", false
	}
	if strings.HasPrefix(u, "/") && !strings.HasPrefix(u, "//") {
		return u, true
	}
	parsed, err := url.Parse(u)
	if err != nil {
		return "", false
	}
	if (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
		return u, true
	}
	return "", false
}

func validatePrimaryColor(raw string) (string, bool) {
	c := strings.TrimSpace(raw)
	if c == "" {
		return "", true
	}
	if !hexColorRe.MatchString(c) {
		return "", false
	}
	return c, true
}

func validateCustomCSS(raw string) (string, bool) {
	if len(raw) > maxCustomCSSLen {
		return "", false
	}
	lower := strings.ToLower(raw)
	if strings.Contains(lower, "</style") ||
		strings.Contains(lower, "@import") ||
		strings.Contains(lower, "expression(") ||
		strings.Contains(lower, "javascript:") {
		return "", false
	}
	return raw, true
}

// ---------- X2: External Theme Packs ----------

func (s *Server) handleListThemes(w http.ResponseWriter, r *http.Request) {
	writeOK(w, http.StatusOK, s.themes.List())
}

const externalThemeCSP = "sandbox allow-scripts; default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func applyExternalThemeHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Security-Policy", externalThemeCSP)
	w.Header().Set("X-Beacon-Theme-Isolated", "1")
}

func (s *Server) handleThemeAsset(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	relPath := r.PathValue("path")
	if strings.TrimSpace(relPath) == "" {
		ext, err := s.themes.GetExternal(id)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		applyExternalThemeHeaders(w)
		http.ServeFile(w, r, ext.EntryPath)
		return
	}
	absPath, err := s.themes.ResolveAsset(id, relPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	applyExternalThemeHeaders(w)
	http.ServeFile(w, r, absPath)
}

func isControlPlanePath(p string) bool {
	if p == "/admin" || strings.HasPrefix(p, "/admin/") ||
		p == "/setup" || strings.HasPrefix(p, "/setup/") ||
		strings.HasPrefix(p, "/api/") ||
		strings.HasPrefix(p, "/ws/") ||
		p == "/install.sh" {
		return true
	}
	return false
}

// ---------- X4: Event Hooks ----------

func validateHookURL(raw string) (string, bool) {
	u := strings.TrimSpace(raw)
	parsed, err := url.Parse(u)
	if err != nil || parsed.Host == "" {
		return "", false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", false
	}
	return u, true
}

func normalizeHookEvents(in []string) ([]string, bool) {
	if len(in) == 0 {
		return nil, false
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, ev := range in {
		ev = strings.TrimSpace(ev)
		if !hooks.IsValidEvent(ev) {
			return nil, false
		}
		if _, dup := seen[ev]; !dup {
			seen[ev] = struct{}{}
			out = append(out, ev)
		}
	}
	return out, len(out) > 0
}

func (s *Server) handleListHooks(w http.ResponseWriter, r *http.Request) {
	list, err := s.core.ListEventHooks()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, list)
}

func (s *Server) handleCreateHook(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Name    string   `json:"name"`
		URL     string   `json:"url"`
		Events  []string `json:"events"`
		Secret  string   `json:"secret"`
		Enabled *bool    `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "Hook 名称必填", "name")
		return
	}
	hookURL, ok := validateHookURL(body.URL)
	if !ok {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "Hook URL 必须为有效的 http/https 地址", "url")
		return
	}
	events, ok := normalizeHookEvents(body.Events)
	if !ok {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "至少选择一个合法的订阅事件", "events")
		return
	}
	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}

	h, err := s.core.CreateEventHook(body.Name, hookURL, events, body.Secret, enabled)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if s.hub != nil && s.hub.Hooks() != nil {
		s.hub.Hooks().InvalidateCache()
	}
	s.recordAudit(actor, "hook.create", "event_hook", h.ID, fmt.Sprintf("新增事件 Hook %s (%s)", h.Name, strings.Join(h.Events, ",")))
	writeOK(w, http.StatusCreated, h)
}

func (s *Server) handleUpdateHook(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	var body struct {
		Name    string   `json:"name"`
		URL     string   `json:"url"`
		Events  []string `json:"events"`
		Secret  string   `json:"secret"`
		Enabled *bool    `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	var hookURL string
	if strings.TrimSpace(body.URL) != "" {
		var ok bool
		hookURL, ok = validateHookURL(body.URL)
		if !ok {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "Hook URL 必须为有效的 http/https 地址", "url")
			return
		}
	}
	var events []string
	if body.Events != nil {
		var ok bool
		events, ok = normalizeHookEvents(body.Events)
		if !ok {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "包含不支持的订阅事件", "events")
			return
		}
	}

	updated, err := s.core.UpdateEventHook(id, body.Name, hookURL, events, body.Secret, body.Enabled)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if updated == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "事件 Hook 不存在")
		return
	}
	if s.hub != nil && s.hub.Hooks() != nil {
		s.hub.Hooks().InvalidateCache()
	}
	s.recordAudit(actor, "hook.update", "event_hook", id, fmt.Sprintf("更新事件 Hook %s", updated.Name))
	writeOK(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteHook(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	if err := s.core.DeleteEventHook(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if s.hub != nil && s.hub.Hooks() != nil {
		s.hub.Hooks().InvalidateCache()
	}
	s.recordAudit(actor, "hook.delete", "event_hook", id, fmt.Sprintf("删除事件 Hook %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleTestHook(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	rec, err := s.core.GetEventHookWithSecret(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if rec == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "事件 Hook 不存在")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	dlv := s.hub.Hooks().DeliverTest(ctx, *rec, actor)
	s.recordAudit(actor, "hook.test", "event_hook", id, fmt.Sprintf("测试事件 Hook %s (success=%v, status=%d)", rec.Name, dlv.Success, dlv.StatusCode))
	writeOK(w, http.StatusOK, dlv)
}

func (s *Server) handleListHookDeliveries(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	rec, err := s.core.GetEventHookWithSecret(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if rec == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "事件 Hook 不存在")
		return
	}
	limit := int(queryInt64(r, "limit", 50))
	list, err := s.core.ListHookDeliveries(id, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, list)
}

// ---------- X5: Read-Only API Tokens ----------

func (s *Server) handleListAPITokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := s.core.ListAPITokens()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, tokens)
}

func (s *Server) handleCreateAPIToken(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Name          string   `json:"name"`
		Scopes        []string `json:"scopes"`
		ExpiresInDays int      `json:"expires_in_days"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "Token 名称必填", "name")
		return
	}
	if len(body.Scopes) == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "至少选择一个只读作用域", "scopes")
		return
	}
	seen := make(map[string]struct{}, len(body.Scopes))
	scopes := make([]string, 0, len(body.Scopes))
	for _, sc := range body.Scopes {
		sc = strings.TrimSpace(sc)
		if !isValidTokenScope(sc) {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, fmt.Sprintf("不支持的作用域: %s", sc), "scopes")
			return
		}
		if _, dup := seen[sc]; !dup {
			seen[sc] = struct{}{}
			scopes = append(scopes, sc)
		}
	}
	var expiresAt int64
	if body.ExpiresInDays > 0 {
		expiresAt = time.Now().Add(time.Duration(body.ExpiresInDays) * 24 * time.Hour).Unix()
	}

	tok, rawToken, err := s.core.CreateAPIToken(body.Name, scopes, expiresAt)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "token.create", "api_token", tok.ID, fmt.Sprintf("创建只读 API Token %s (%s)", tok.Name, strings.Join(tok.Scopes, ",")))
	writeOK(w, http.StatusCreated, protocol.APITokenCreateResponse{
		Token:    tok,
		RawToken: rawToken,
	})
}

func (s *Server) handleRevokeAPIToken(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	ok, err := s.core.RevokeAPIToken(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if !ok {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "API Token 不存在")
		return
	}
	s.sseStreams.disconnectByToken(id)
	s.recordAudit(actor, "token.revoke", "api_token", id, fmt.Sprintf("吊销只读 API Token %s", id))
	writeOK(w, http.StatusOK, map[string]string{"revoked": id})
}

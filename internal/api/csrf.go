package api

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	csrfHeaderName      = "X-Beacon-CSRF-Token"
	errCodeCSRFRequired = "CSRF_TOKEN_REQUIRED"
)

type csrfEntry struct {
	token     string
	expiresAt time.Time
}

type csrfStore struct {
	mu      sync.Mutex
	entries map[string]csrfEntry
}

func newCSRFStore() *csrfStore {
	return &csrfStore{
		entries: make(map[string]csrfEntry),
	}
}

func (c *csrfStore) getOrCreate(sessionHash string, ttl time.Duration) (string, error) {
	if sessionHash == "" {
		return "", nil
	}
	if ttl <= 0 {
		ttl = sessionTTL
	}
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if ent, ok := c.entries[sessionHash]; ok && now.Before(ent.expiresAt) && ent.token != "" {
		ent.expiresAt = now.Add(ttl)
		c.entries[sessionHash] = ent
		return ent.token, nil
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(buf)
	c.entries[sessionHash] = csrfEntry{
		token:     tok,
		expiresAt: now.Add(ttl),
	}
	return tok, nil
}

func (c *csrfStore) validate(sessionHash, token string, now time.Time) bool {
	if sessionHash == "" || token == "" {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ent, ok := c.entries[sessionHash]
	if !ok {
		return false
	}
	if !now.Before(ent.expiresAt) {
		delete(c.entries, sessionHash)
		return false
	}
	return subtle.ConstantTimeCompare([]byte(ent.token), []byte(token)) == 1
}

func (c *csrfStore) revoke(sessionHash string) {
	if sessionHash == "" {
		return
	}
	c.mu.Lock()
	delete(c.entries, sessionHash)
	c.mu.Unlock()
}

func (c *csrfStore) revokeOthers(keepSessionHash string) {
	c.mu.Lock()
	for k := range c.entries {
		if keepSessionHash == "" || k != keepSessionHash {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

func (c *csrfStore) evictExpired(now time.Time) {
	c.mu.Lock()
	for k, ent := range c.entries {
		if !now.Before(ent.expiresAt) {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

func isCSRFExemptPath(path string) bool {
	switch path {
	case "/api/v1/setup",
		"/api/v1/auth/login",
		"/api/v1/auth/passkeys/login/begin",
		"/api/v1/auth/passkeys/login/finish":
		return true
	default:
		return false
	}
}

func isPublicReadCORSPath(path string) bool {
	switch path {
	case "/api/v1/bootstrap",
		"/api/v1/nodes",
		"/api/v1/nodes/uptime",
		"/api/v1/probes",
		"/api/v1/alerts/events",
		"/api/v1/incidents",
		"/api/v1/themes",
		"/api/v1/stream":
		return true
	}
	if strings.HasPrefix(path, "/api/v1/nodes/") {
		rest := strings.TrimPrefix(path, "/api/v1/nodes/")
		if rest == "" {
			return false
		}
		if !strings.Contains(rest, "/") {
			switch rest {
			case "backhaul", "enroll-token", "calendar.ics", "batch", "batch-ops", "install-script":
				return false
			default:
				return true
			}
		}
		if strings.Count(rest, "/") == 1 && (strings.HasSuffix(rest, "/metrics") || strings.HasSuffix(rest, "/probes")) {
			return true
		}
		return false
	}
	if strings.HasPrefix(path, "/api/v1/probes/") {
		rest := strings.TrimPrefix(path, "/api/v1/probes/")
		if strings.Count(rest, "/") == 1 && strings.HasSuffix(rest, "/matrix") {
			return true
		}
	}
	return false
}

func (s *Server) handleGetCSRFToken(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	_, sessionHash, ok := s.currentActorSession(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return
	}
	tok, err := s.csrf.getOrCreate(sessionHash, sessionTTL)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "生成 CSRF 令牌失败")
		return
	}
	writeOK(w, http.StatusOK, map[string]string{
		"csrf_token": tok,
	})
}

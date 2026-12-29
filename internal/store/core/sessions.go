package core

import (
	"database/sql"
	"strings"
	"time"
)

// AdminSessionItem describes an active administrator login session.
type AdminSessionItem struct {
	ID         string `json:"id"`
	Username   string `json:"username"`
	IP         string `json:"ip"`
	UserAgent  string `json:"user_agent"`
	CreatedAt  int64  `json:"created_at"`
	LastSeenAt int64  `json:"last_seen_at"`
	ExpiresAt  int64  `json:"expires_at"`
	Current    bool   `json:"current"`
}

func (s *Store) ensureSessionColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(sessions)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	migrations := []struct {
		col string
		ddl string
	}{
		{"ip", `ALTER TABLE sessions ADD COLUMN ip TEXT NOT NULL DEFAULT ''`},
		{"user_agent", `ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''`},
		{"last_seen_at", `ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0`},
	}
	for _, m := range migrations {
		if !existing[m.col] {
			if _, err := s.db.Exec(m.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

// CreateSessionWithMeta creates a session recording client IP and truncated User-Agent.
func (s *Store) CreateSessionWithMeta(username, ip, userAgent string, ttl time.Duration) (string, error) {
	rawToken := "bcn_sess_" + RandomHex(24)
	now := time.Now().Unix()
	exp := now + int64(ttl.Seconds())
	ua := strings.TrimSpace(userAgent)
	if len(ua) > 256 {
		ua = ua[:256]
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO sessions(token_hash, username, expires_at, created_at, ip, user_agent, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		HashToken(rawToken), username, exp, now, strings.TrimSpace(ip), ua, now,
	)
	return rawToken, err
}

// TouchSessionMeta backfills empty IP/User-Agent on legacy or setup sessions and updates last_seen_at (throttled to 5 min).
func (s *Store) TouchSessionMeta(tokenHash, ip, userAgent string) {
	if tokenHash == "" {
		return
	}
	ip = strings.TrimSpace(ip)
	ua := strings.TrimSpace(userAgent)
	if len(ua) > 256 {
		ua = ua[:256]
	}

	now := time.Now().Unix()
	s.sessionsMu.RLock()
	cached, cacheHit := s.sessionsCache[tokenHash]
	gen := s.sessionsCacheGen
	s.sessionsMu.RUnlock()

	var curIP, curUA string
	var lastSeen int64
	if cacheHit {
		curIP = cached.ip
		curUA = cached.userAgent
		lastSeen = cached.lastSeenAt
	} else {
		s.sessionReads.Add(1)
		if err := s.db.QueryRow(
			`SELECT ip, user_agent, last_seen_at FROM sessions WHERE token_hash = ?`,
			tokenHash,
		).Scan(&curIP, &curUA, &lastSeen); err != nil {
			return
		}
		now = time.Now().Unix()
	}

	nextIP := curIP
	if ip != "" {
		nextIP = ip
	}
	nextUA := curUA
	if ua != "" {
		nextUA = ua
	}
	if nextIP == curIP && nextUA == curUA && now-lastSeen < 300 {
		return
	}

	s.writeMu.Lock()
	_, _ = s.db.Exec(
		`UPDATE sessions SET ip = ?, user_agent = ?, last_seen_at = ? WHERE token_hash = ?`,
		nextIP, nextUA, now, tokenHash,
	)
	s.writeMu.Unlock()
	s.sessionWrites.Add(1)

	s.sessionsMu.Lock()
	if s.sessionsCacheGen == gen {
		if entry, ok := s.sessionsCache[tokenHash]; ok {
			entry.ip = nextIP
			entry.userAgent = nextUA
			entry.lastSeenAt = now
			s.sessionsCache[tokenHash] = entry
		}
	}
	s.sessionsMu.Unlock()
}

// ListSessions returns active (non-expired) sessions for username, marking the current session.
func (s *Store) ListSessions(username, currentTokenHash string) ([]AdminSessionItem, error) {
	now := time.Now().Unix()
	rows, err := s.db.Query(`
		SELECT token_hash, username, ip, user_agent, created_at, last_seen_at, expires_at
		FROM sessions
		WHERE username = ? AND expires_at >= ?
		ORDER BY created_at DESC
	`, username, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []AdminSessionItem{}
	for rows.Next() {
		var th string
		var item AdminSessionItem
		if err := rows.Scan(&th, &item.Username, &item.IP, &item.UserAgent, &item.CreatedAt, &item.LastSeenAt, &item.ExpiresAt); err != nil {
			return nil, err
		}
		if len(th) >= 16 {
			item.ID = th[:16]
		} else {
			item.ID = th
		}
		if item.LastSeenAt == 0 {
			item.LastSeenAt = item.CreatedAt
		}
		item.Current = currentTokenHash != "" && th == currentTokenHash
		out = append(out, item)
	}
	return out, rows.Err()
}

// RevokeSessionByPrefix deletes a user's session matching the 16-char hash prefix and returns the full token_hash.
func (s *Store) RevokeSessionByPrefix(username, prefix string) (string, bool, error) {
	prefix = strings.TrimSpace(prefix)
	if len(prefix) < 8 {
		return "", false, nil
	}
	var tokenHash string
	err := s.db.QueryRow(
		`SELECT token_hash FROM sessions WHERE username = ? AND token_hash LIKE ? LIMIT 1`,
		username, prefix+"%",
	).Scan(&tokenHash)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	s.writeMu.Lock()
	_, err = s.db.Exec(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	s.writeMu.Unlock()
	if err != nil {
		return "", false, err
	}
	s.evictSessionHash(tokenHash)
	return tokenHash, true, nil
}

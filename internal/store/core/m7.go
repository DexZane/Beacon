package core

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"beacon/internal/protocol"
)

type EventHookRecord struct {
	protocol.EventHook
	Secret string
}

// ---------- Event Hooks (X4) ----------

const (
	hookDeliveryRetentionLimit = 200
	hookDeliveryPruneEvery     = 25
)

// EventHooksVersion returns a monotonically increasing version that increments
// whenever event_hooks rows are created, updated, or deleted.
func (s *Store) EventHooksVersion() uint64 {
	return s.eventHooksVersion.Load()
}

// OnEventHooksChanged registers a callback invoked after CreateEventHook,
// UpdateEventHook, or DeleteEventHook succeeds. removed is true when the hook
// was deleted or disabled. Returns an unsubscribe function.
func (s *Store) OnEventHooksChanged(fn func(hookID string, removed bool)) func() {
	if fn == nil {
		return func() {}
	}
	s.hookChangeMu.Lock()
	s.hookChangeNextID++
	id := s.hookChangeNextID
	if s.hookChangeListeners == nil {
		s.hookChangeListeners = make(map[uint64]func(hookID string, removed bool))
	}
	s.hookChangeListeners[id] = fn
	s.hookChangeMu.Unlock()

	return func() {
		s.hookChangeMu.Lock()
		delete(s.hookChangeListeners, id)
		s.hookChangeMu.Unlock()
	}
}

func (s *Store) notifyEventHooksChanged(hookID string, removed bool) {
	s.eventHooksVersion.Add(1)
	s.hookChangeMu.RLock()
	listeners := make([]func(string, bool), 0, len(s.hookChangeListeners))
	for _, fn := range s.hookChangeListeners {
		listeners = append(listeners, fn)
	}
	s.hookChangeMu.RUnlock()
	for _, fn := range listeners {
		fn(hookID, removed)
	}
}

func (s *Store) CreateEventHook(name, rawURL string, events []string, secret string, enabled bool) (protocol.EventHook, error) {
	now := time.Now().Unix()
	id := "hook-" + RandomHex(5)
	if events == nil {
		events = []string{}
	}
	evJSON, _ := json.Marshal(events)

	secretEnc, err := encryptSecret(s.secretKey, secret)
	if err != nil {
		return protocol.EventHook{}, err
	}
	enInt := 0
	if enabled {
		enInt = 1
	}

	s.writeMu.Lock()
	_, err = s.db.Exec(`INSERT INTO event_hooks(id, name, url, events_json, secret_enc, enabled, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, name, rawURL, string(evJSON), secretEnc, enInt, now, now)
	s.writeMu.Unlock()
	if err != nil {
		return protocol.EventHook{}, err
	}
	s.notifyEventHooksChanged(id, !enabled)
	return protocol.EventHook{
		ID:        id,
		Name:      name,
		URL:       rawURL,
		Events:    events,
		HasSecret: secret != "",
		Enabled:   enabled,
		CreatedAt: now,
		UpdatedAt: now,
	}, nil
}

func (s *Store) ListEventHooks() ([]protocol.EventHook, error) {
	recs, err := s.ListEventHooksWithSecret()
	if err != nil {
		return nil, err
	}
	out := make([]protocol.EventHook, 0, len(recs))
	for _, r := range recs {
		out = append(out, r.EventHook)
	}
	return out, nil
}

func (s *Store) ListEventHooksWithSecret() ([]EventHookRecord, error) {
	rows, err := s.db.Query(`SELECT id, name, url, events_json, secret_enc, enabled, created_at, updated_at
		FROM event_hooks ORDER BY created_at DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []EventHookRecord{}
	for rows.Next() {
		var rec EventHookRecord
		var evJSON, secretEnc string
		var enInt int
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.URL, &evJSON, &secretEnc, &enInt, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(evJSON), &rec.Events)
		if rec.Events == nil {
			rec.Events = []string{}
		}
		dec, err := decryptSecret(s.secretKey, secretEnc)
		if err != nil {
			return nil, err
		}
		rec.Secret = dec
		rec.HasSecret = dec != ""
		rec.Enabled = enInt != 0
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *Store) GetEventHookWithSecret(id string) (*EventHookRecord, error) {
	var rec EventHookRecord
	var evJSON, secretEnc string
	var enInt int
	err := s.db.QueryRow(`SELECT id, name, url, events_json, secret_enc, enabled, created_at, updated_at
		FROM event_hooks WHERE id = ?`, id).
		Scan(&rec.ID, &rec.Name, &rec.URL, &evJSON, &secretEnc, &enInt, &rec.CreatedAt, &rec.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(evJSON), &rec.Events)
	if rec.Events == nil {
		rec.Events = []string{}
	}
	dec, err := decryptSecret(s.secretKey, secretEnc)
	if err != nil {
		return nil, err
	}
	rec.Secret = dec
	rec.HasSecret = dec != ""
	rec.Enabled = enInt != 0
	return &rec, nil
}

func (s *Store) UpdateEventHook(id, name, rawURL string, events []string, secret string, enabled *bool) (*protocol.EventHook, error) {
	existing, err := s.GetEventHookWithSecret(id)
	if err != nil || existing == nil {
		return nil, err
	}
	if strings.TrimSpace(name) != "" {
		existing.Name = strings.TrimSpace(name)
	}
	if strings.TrimSpace(rawURL) != "" {
		existing.URL = strings.TrimSpace(rawURL)
	}
	if events != nil {
		existing.Events = events
	}
	if secret != "" {
		existing.Secret = secret
		existing.HasSecret = true
	}
	if enabled != nil {
		existing.Enabled = *enabled
	}
	now := time.Now().Unix()
	existing.UpdatedAt = now

	evJSON, _ := json.Marshal(existing.Events)
	secretEnc, err := encryptSecret(s.secretKey, existing.Secret)
	if err != nil {
		return nil, err
	}
	enInt := 0
	if existing.Enabled {
		enInt = 1
	}

	s.writeMu.Lock()
	_, err = s.db.Exec(`UPDATE event_hooks SET name=?, url=?, events_json=?, secret_enc=?, enabled=?, updated_at=? WHERE id=?`,
		existing.Name, existing.URL, string(evJSON), secretEnc, enInt, now, id)
	s.writeMu.Unlock()
	if err != nil {
		return nil, err
	}
	s.notifyEventHooksChanged(id, !existing.Enabled)
	h := existing.EventHook
	return &h, nil
}

func (s *Store) DeleteEventHook(id string) error {
	s.writeMu.Lock()
	_, _ = s.db.Exec(`DELETE FROM hook_deliveries WHERE hook_id = ?`, id)
	_, err := s.db.Exec(`DELETE FROM event_hooks WHERE id = ?`, id)
	delete(s.hookDeliveryInserts, id)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.notifyEventHooksChanged(id, true)
	return nil
}

func (s *Store) maybePruneHookDeliveriesLocked(execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}, hookID string, inserted int) {
	if s.hookDeliveryInserts == nil {
		s.hookDeliveryInserts = make(map[string]int)
	}
	s.hookDeliveryInserts[hookID] += inserted
	if s.hookDeliveryInserts[hookID] < hookDeliveryPruneEvery {
		return
	}
	s.hookDeliveryInserts[hookID] = 0
	s.hookDeliveryPrunes.Add(1)
	_, _ = execer.Exec(`DELETE FROM hook_deliveries WHERE hook_id = ? AND id NOT IN (
		SELECT id FROM hook_deliveries WHERE hook_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
	)`, hookID, hookID, hookDeliveryRetentionLimit)
}

func (s *Store) RecordHookDelivery(d protocol.HookDelivery) error {
	if d.ID == "" {
		d.ID = "dlv-" + RandomHex(6)
	}
	if d.CreatedAt == 0 {
		d.CreatedAt = time.Now().Unix()
	}
	succInt := 0
	if d.Success {
		succInt = 1
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.hookDeliveryWrites.Add(1)
	_, err := s.db.Exec(`INSERT INTO hook_deliveries(id, hook_id, event, status_code, success, attempts, error, duration_ms, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		d.ID, d.HookID, d.Event, d.StatusCode, succInt, d.Attempts, d.Error, d.DurationMs, d.CreatedAt)
	if err != nil {
		return err
	}
	s.maybePruneHookDeliveriesLocked(s.db, d.HookID, 1)
	return nil
}

// RecordHookDeliveries inserts a batch of hook deliveries under a single Store.writeMu
// acquisition and SQLite transaction, applying throttled 200-row retention pruning per hook.
func (s *Store) RecordHookDeliveries(deliveries []protocol.HookDelivery) error {
	if len(deliveries) == 0 {
		return nil
	}
	if len(deliveries) == 1 {
		return s.RecordHookDelivery(deliveries[0])
	}

	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.hookDeliveryWrites.Add(1)

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.Prepare(`INSERT INTO hook_deliveries(id, hook_id, event, status_code, success, attempts, error, duration_ms, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	perHookCounts := make(map[string]int)
	for _, d := range deliveries {
		if d.ID == "" {
			d.ID = "dlv-" + RandomHex(6)
		}
		if d.CreatedAt == 0 {
			d.CreatedAt = now
		}
		succInt := 0
		if d.Success {
			succInt = 1
		}
		if _, err := stmt.Exec(d.ID, d.HookID, d.Event, d.StatusCode, succInt, d.Attempts, d.Error, d.DurationMs, d.CreatedAt); err != nil {
			return err
		}
		perHookCounts[d.HookID]++
	}
	for hookID, count := range perHookCounts {
		s.maybePruneHookDeliveriesLocked(tx, hookID, count)
	}
	return tx.Commit()
}

func (s *Store) ListHookDeliveries(hookID string, limit int) ([]protocol.HookDelivery, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.Query(`SELECT id, hook_id, event, status_code, success, attempts, error, duration_ms, created_at
		FROM hook_deliveries WHERE hook_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`, hookID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []protocol.HookDelivery{}
	for rows.Next() {
		var d protocol.HookDelivery
		var succInt int
		if err := rows.Scan(&d.ID, &d.HookID, &d.Event, &d.StatusCode, &succInt, &d.Attempts, &d.Error, &d.DurationMs, &d.CreatedAt); err != nil {
			return nil, err
		}
		d.Success = succInt != 0
		out = append(out, d)
	}
	return out, rows.Err()
}

// ---------- Read-Only API Tokens (X5) ----------

func (s *Store) CreateAPIToken(name string, scopes []string, expiresAt int64) (protocol.APIToken, string, error) {
	now := time.Now().Unix()
	id := "tok-" + RandomHex(5)
	rawToken := "bcn_api_" + RandomHex(16)
	prefix := rawToken[:16]
	tokenHash := HashToken(rawToken)
	if scopes == nil {
		scopes = []string{}
	}
	scopesJSON, _ := json.Marshal(scopes)

	s.writeMu.Lock()
	_, err := s.db.Exec(`INSERT INTO api_tokens(id, name, prefix, token_hash, scopes_json, expires_at, last_used_at, revoked, created_at)
		VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`,
		id, name, prefix, tokenHash, string(scopesJSON), expiresAt, now)
	s.writeMu.Unlock()
	if err != nil {
		return protocol.APIToken{}, "", err
	}

	return protocol.APIToken{
		ID:         id,
		Name:       name,
		Prefix:     prefix,
		Scopes:     scopes,
		ExpiresAt:  expiresAt,
		LastUsedAt: 0,
		Revoked:    false,
		CreatedAt:  now,
	}, rawToken, nil
}

func (s *Store) ListAPITokens() ([]protocol.APIToken, error) {
	rows, err := s.db.Query(`SELECT id, name, prefix, scopes_json, expires_at, last_used_at, revoked, created_at
		FROM api_tokens ORDER BY created_at DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []protocol.APIToken{}
	for rows.Next() {
		var t protocol.APIToken
		var scopesJSON string
		var revInt int
		if err := rows.Scan(&t.ID, &t.Name, &t.Prefix, &scopesJSON, &t.ExpiresAt, &t.LastUsedAt, &revInt, &t.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(scopesJSON), &t.Scopes)
		if t.Scopes == nil {
			t.Scopes = []string{}
		}
		t.Revoked = revInt != 0
		out = append(out, t)
	}
	return out, rows.Err()
}

func cloneAPIToken(t protocol.APIToken) protocol.APIToken {
	if t.Scopes != nil {
		scopes := make([]string, len(t.Scopes))
		copy(scopes, t.Scopes)
		t.Scopes = scopes
	} else {
		t.Scopes = []string{}
	}
	return t
}

func (s *Store) putAPITokenCacheLocked(tokenHash string, t protocol.APIToken, now int64) {
	if s.apiTokensCache == nil {
		s.apiTokensCache = make(map[string]protocol.APIToken)
	}
	if s.apiTokenHashByID == nil {
		s.apiTokenHashByID = make(map[string]string)
	}
	maxEntries := s.apiTokensCacheMax
	if maxEntries <= 0 {
		maxEntries = defaultAuthCacheMaxEntries
	}
	if _, exists := s.apiTokensCache[tokenHash]; !exists && len(s.apiTokensCache) >= maxEntries {
		for k, v := range s.apiTokensCache {
			if v.ExpiresAt > 0 && now > v.ExpiresAt {
				delete(s.apiTokensCache, k)
				delete(s.apiTokenHashByID, v.ID)
			}
		}
		if len(s.apiTokensCache) >= maxEntries {
			var victimKey string
			var victimID string
			var victimUsed int64
			first := true
			for k, v := range s.apiTokensCache {
				if first || v.LastUsedAt < victimUsed {
					victimKey = k
					victimID = v.ID
					victimUsed = v.LastUsedAt
					first = false
				}
			}
			if !first {
				delete(s.apiTokensCache, victimKey)
				delete(s.apiTokenHashByID, victimID)
			}
		}
	}
	s.apiTokensCache[tokenHash] = cloneAPIToken(t)
	s.apiTokenHashByID[t.ID] = tokenHash
}

func (s *Store) RevokeAPIToken(id string) (bool, error) {
	s.writeMu.Lock()
	res, err := s.db.Exec(`UPDATE api_tokens SET revoked = 1 WHERE id = ?`, id)
	s.writeMu.Unlock()
	if err != nil {
		return false, err
	}
	s.apiTokensMu.Lock()
	s.apiTokensCacheGen++
	if h, ok := s.apiTokenHashByID[id]; ok {
		delete(s.apiTokensCache, h)
		delete(s.apiTokenHashByID, id)
	}
	s.apiTokensMu.Unlock()
	aff, _ := res.RowsAffected()
	return aff > 0, nil
}

const apiTokenLastUsedThrottleSeconds int64 = 300

func (s *Store) ValidateAPIToken(rawToken string) (*protocol.APIToken, error) {
	if !strings.HasPrefix(rawToken, "bcn_api_") {
		return nil, nil
	}
	h := HashToken(rawToken)
	now := time.Now().Unix()

	s.apiTokensMu.RLock()
	cached, cacheHit := s.apiTokensCache[h]
	gen := s.apiTokensCacheGen
	s.apiTokensMu.RUnlock()

	if cacheHit {
		if cached.Revoked || (cached.ExpiresAt > 0 && now > cached.ExpiresAt) {
			s.apiTokensMu.Lock()
			if cur, ok := s.apiTokensCache[h]; ok && (cur.Revoked || (cur.ExpiresAt > 0 && now > cur.ExpiresAt)) {
				delete(s.apiTokensCache, h)
				delete(s.apiTokenHashByID, cur.ID)
			}
			s.apiTokensMu.Unlock()
			return nil, nil
		}
		out := cloneAPIToken(cached)
		if out.LastUsedAt == 0 || now-out.LastUsedAt >= apiTokenLastUsedThrottleSeconds {
			out.LastUsedAt = now
			s.writeMu.Lock()
			_, _ = s.db.Exec(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now, out.ID)
			s.writeMu.Unlock()

			s.apiTokensMu.Lock()
			if s.apiTokensCacheGen == gen {
				if cur, ok := s.apiTokensCache[h]; ok {
					cur.LastUsedAt = now
					s.apiTokensCache[h] = cur
				}
			}
			s.apiTokensMu.Unlock()
		}
		return &out, nil
	}

	s.apiTokenReads.Add(1)
	var t protocol.APIToken
	var scopesJSON string
	var revInt int
	err := s.db.QueryRow(`SELECT id, name, prefix, scopes_json, expires_at, last_used_at, revoked, created_at
		FROM api_tokens WHERE token_hash = ?`, h).
		Scan(&t.ID, &t.Name, &t.Prefix, &scopesJSON, &t.ExpiresAt, &t.LastUsedAt, &revInt, &t.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	t.Revoked = revInt != 0
	if t.Revoked {
		return nil, nil
	}
	now = time.Now().Unix()
	if t.ExpiresAt > 0 && now > t.ExpiresAt {
		return nil, nil
	}
	_ = json.Unmarshal([]byte(scopesJSON), &t.Scopes)
	if t.Scopes == nil {
		t.Scopes = []string{}
	}
	if t.LastUsedAt == 0 || now-t.LastUsedAt >= apiTokenLastUsedThrottleSeconds {
		t.LastUsedAt = now
		s.writeMu.Lock()
		_, _ = s.db.Exec(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now, t.ID)
		s.writeMu.Unlock()
	}

	s.apiTokensMu.Lock()
	if s.apiTokensCacheGen == gen {
		s.putAPITokenCacheLocked(h, t, now)
	}
	s.apiTokensMu.Unlock()
	return &t, nil
}

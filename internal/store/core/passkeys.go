package core

import (
	"database/sql"
	"strings"
	"time"
)

// PasskeyCredential represents a stored WebAuthn passkey for an admin user.
type PasskeyCredential struct {
	ID            string `json:"id"`
	Username      string `json:"username"`
	Name          string `json:"name"`
	CredentialID  string `json:"credential_id"`
	PublicKeyCOSE []byte `json:"-"`
	SignCount     uint32 `json:"sign_count"`
	Transports    string `json:"transports,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	LastUsedAt    int64  `json:"last_used_at"`
}

func (s *Store) ensurePasskeyTableLocked() error {
	_, err := s.db.Exec(`
CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL,
  name            TEXT NOT NULL,
  credential_id   TEXT NOT NULL UNIQUE,
  public_key_cose BLOB NOT NULL,
  sign_count      INTEGER NOT NULL DEFAULT 0,
  transports      TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  last_used_at    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(username);
`)
	return err
}

func (s *Store) CreatePasskey(username, name, credentialID string, coseKey []byte, signCount uint32, transports string) (PasskeyCredential, error) {
	now := time.Now().Unix()
	id := "pk-" + RandomHex(6)
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Passkey 设备"
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`
		INSERT INTO webauthn_credentials(id, username, name, credential_id, public_key_cose, sign_count, transports, created_at, last_used_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, username, name, credentialID, coseKey, int64(signCount), strings.TrimSpace(transports), now, 0)
	if err != nil {
		return PasskeyCredential{}, err
	}
	s.invalidatePasskeysCache()
	return PasskeyCredential{
		ID:            id,
		Username:      username,
		Name:          name,
		CredentialID:  credentialID,
		PublicKeyCOSE: coseKey,
		SignCount:     signCount,
		Transports:    strings.TrimSpace(transports),
		CreatedAt:     now,
	}, nil
}

func (s *Store) ListPasskeys(username string) ([]PasskeyCredential, error) {
	rows, err := s.db.Query(`
		SELECT id, username, name, credential_id, sign_count, transports, created_at, last_used_at
		FROM webauthn_credentials
		WHERE username = ?
		ORDER BY created_at DESC
	`, username)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PasskeyCredential{}
	for rows.Next() {
		var p PasskeyCredential
		var sc int64
		if err := rows.Scan(&p.ID, &p.Username, &p.Name, &p.CredentialID, &sc, &p.Transports, &p.CreatedAt, &p.LastUsedAt); err != nil {
			return nil, err
		}
		p.SignCount = uint32(sc)
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) ListAllPasskeyCredentialIDs() ([]string, error) {
	rows, err := s.db.Query(`SELECT credential_id FROM webauthn_credentials ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, err
		}
		out = append(out, cid)
	}
	return out, rows.Err()
}

func (s *Store) invalidatePasskeysCache() {
	s.passkeysMu.Lock()
	s.hasPasskeysGen++
	s.hasPasskeysLoaded = false
	s.passkeysMu.Unlock()
}

func (s *Store) HasAnyPasskeys() bool {
	s.passkeysMu.RLock()
	if s.hasPasskeysLoaded {
		v := s.hasPasskeys
		s.passkeysMu.RUnlock()
		return v
	}
	gen := s.hasPasskeysGen
	s.passkeysMu.RUnlock()

	s.hasPasskeysQueries.Add(1)
	var cnt int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM webauthn_credentials`).Scan(&cnt); err != nil {
		return false
	}
	has := cnt > 0
	s.passkeysMu.Lock()
	if s.hasPasskeysGen == gen {
		s.hasPasskeys = has
		s.hasPasskeysLoaded = true
	}
	s.passkeysMu.Unlock()
	return has
}

func (s *Store) GetPasskeyByCredentialID(credentialID string) (*PasskeyCredential, error) {
	var p PasskeyCredential
	var sc int64
	err := s.db.QueryRow(`
		SELECT id, username, name, credential_id, public_key_cose, sign_count, transports, created_at, last_used_at
		FROM webauthn_credentials
		WHERE credential_id = ?
	`, credentialID).Scan(&p.ID, &p.Username, &p.Name, &p.CredentialID, &p.PublicKeyCOSE, &sc, &p.Transports, &p.CreatedAt, &p.LastUsedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	p.SignCount = uint32(sc)
	return &p, nil
}

func (s *Store) UpdatePasskeyUsage(id string, signCount uint32) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(
		`UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE id = ?`,
		int64(signCount), time.Now().Unix(), id,
	)
	return err
}

func (s *Store) DeletePasskey(username, id string) (bool, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.db.Exec(`DELETE FROM webauthn_credentials WHERE username = ? AND id = ?`, username, id)
	if err != nil {
		return false, err
	}
	s.invalidatePasskeysCache()
	aff, _ := res.RowsAffected()
	return aff > 0, nil
}

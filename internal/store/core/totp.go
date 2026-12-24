package core

import (
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"beacon/internal/totp"
)

var (
	ErrTOTPNotPending     = errors.New("totp setup not initiated")
	ErrInvalidTOTPCode    = errors.New("invalid totp or recovery code")
	ErrTOTPAlreadyEnabled = errors.New("totp already enabled")
)

const recoveryAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func generateRecoveryCodes(count int) ([]string, []string, error) {
	plain := make([]string, 0, count)
	hashes := make([]string, 0, count)
	buf := make([]byte, 8)
	for i := 0; i < count; i++ {
		if _, err := rand.Read(buf); err != nil {
			return nil, nil, err
		}
		var b strings.Builder
		for j := 0; j < 8; j++ {
			if j == 4 {
				b.WriteByte('-')
			}
			b.WriteByte(recoveryAlphabet[int(buf[j])%len(recoveryAlphabet)])
		}
		code := b.String()
		plain = append(plain, code)
		hashes = append(hashes, HashToken(normalizeRecoveryCode(code)))
	}
	return plain, hashes, nil
}

func normalizeRecoveryCode(code string) string {
	return strings.ToUpper(totp.NormalizeCode(code))
}

func (s *Store) ensureAuthUserColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(auth_users)`)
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
		{"totp_secret_enc", `ALTER TABLE auth_users ADD COLUMN totp_secret_enc TEXT NOT NULL DEFAULT ''`},
		{"totp_enabled", `ALTER TABLE auth_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`},
		{"totp_pending_enc", `ALTER TABLE auth_users ADD COLUMN totp_pending_enc TEXT NOT NULL DEFAULT ''`},
		{"totp_recovery_hashes", `ALTER TABLE auth_users ADD COLUMN totp_recovery_hashes TEXT NOT NULL DEFAULT '[]'`},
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

// GetTOTPStatus returns whether TOTP 2FA is enabled for username and how many recovery codes remain.
func (s *Store) GetTOTPStatus(username string) (bool, int, error) {
	var enabled int
	var hashesJSON string
	err := s.db.QueryRow(
		`SELECT totp_enabled, totp_recovery_hashes FROM auth_users WHERE username = ?`,
		username,
	).Scan(&enabled, &hashesJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	var hashes []string
	_ = json.Unmarshal([]byte(hashesJSON), &hashes)
	return enabled == 1, len(hashes), nil
}

// BeginTOTPSetup encrypts and stores a pending TOTP secret until confirmed with a valid 6-digit code.
func (s *Store) BeginTOTPSetup(username, secret string) error {
	enc, err := encryptSecret(s.secretKey, secret)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	var enabled int
	err = s.db.QueryRow(`SELECT totp_enabled FROM auth_users WHERE username = ?`, username).Scan(&enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("user not found")
	}
	if err != nil {
		return err
	}
	if enabled == 1 {
		return ErrTOTPAlreadyEnabled
	}
	res, err := s.db.Exec(`UPDATE auth_users SET totp_pending_enc = ? WHERE username = ? AND totp_enabled = 0`, enc, username)
	if err != nil {
		return err
	}
	if aff, _ := res.RowsAffected(); aff == 0 {
		return ErrTOTPAlreadyEnabled
	}
	return nil
}

// ConfirmTOTPSetup validates code against the pending secret, activates TOTP, and returns 8 one-time recovery codes.
func (s *Store) ConfirmTOTPSetup(username, code string, now time.Time) ([]string, error) {
	var enabled int
	var pendingEnc string
	err := s.db.QueryRow(
		`SELECT totp_enabled, totp_pending_enc FROM auth_users WHERE username = ?`,
		username,
	).Scan(&enabled, &pendingEnc)
	if err != nil {
		return nil, err
	}
	if enabled == 1 {
		return nil, ErrTOTPAlreadyEnabled
	}
	if strings.TrimSpace(pendingEnc) == "" {
		return nil, ErrTOTPNotPending
	}
	secret, err := decryptSecret(s.secretKey, pendingEnc)
	if err != nil {
		return nil, err
	}
	if !totp.Verify(secret, code, now) {
		return nil, ErrInvalidTOTPCode
	}

	plainCodes, hashes, err := generateRecoveryCodes(8)
	if err != nil {
		return nil, err
	}
	hashesJSON, _ := json.Marshal(hashes)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.db.Exec(`
		UPDATE auth_users
		SET totp_secret_enc = ?, totp_enabled = 1, totp_pending_enc = '', totp_recovery_hashes = ?
		WHERE username = ? AND totp_enabled = 0
	`, pendingEnc, string(hashesJSON), username)
	if err != nil {
		return nil, err
	}
	if aff, _ := res.RowsAffected(); aff == 0 {
		return nil, ErrTOTPAlreadyEnabled
	}
	return plainCodes, nil
}

// VerifyTOTPOrRecovery validates a 6-digit TOTP code or consumes a one-time recovery code.
func (s *Store) VerifyTOTPOrRecovery(username, code string, now time.Time) (usedRecovery bool, ok bool, err error) {
	var enabled int
	var secretEnc, hashesJSON string
	err = s.db.QueryRow(
		`SELECT totp_enabled, totp_secret_enc, totp_recovery_hashes FROM auth_users WHERE username = ?`,
		username,
	).Scan(&enabled, &secretEnc, &hashesJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if enabled != 1 {
		return false, true, nil
	}
	secret, err := decryptSecret(s.secretKey, secretEnc)
	if err != nil {
		return false, false, err
	}
	if totp.Verify(secret, code, now) {
		return false, true, nil
	}

	// Fallback: check one-time recovery codes
	normRec := normalizeRecoveryCode(code)
	if len(normRec) == 8 {
		candHash := HashToken(normRec)
		var hashes []string
		_ = json.Unmarshal([]byte(hashesJSON), &hashes)
		matchedIdx := -1
		for i, h := range hashes {
			if subtle.ConstantTimeCompare([]byte(candHash), []byte(h)) == 1 {
				matchedIdx = i
				break
			}
		}
		if matchedIdx >= 0 {
			remaining := append(hashes[:matchedIdx], hashes[matchedIdx+1:]...)
			nextJSON, _ := json.Marshal(remaining)
			s.writeMu.Lock()
			_, uerr := s.db.Exec(`UPDATE auth_users SET totp_recovery_hashes = ? WHERE username = ?`, string(nextJSON), username)
			s.writeMu.Unlock()
			if uerr != nil {
				return false, false, uerr
			}
			return true, true, nil
		}
	}
	return false, false, nil
}

// DisableTOTP verifies password and a valid TOTP/recovery code, then disables 2FA for username.
func (s *Store) DisableTOTP(username, password, code string, now time.Time) error {
	passOK, err := s.VerifyLogin(username, password)
	if err != nil {
		return err
	}
	if !passOK {
		return ErrInvalidCredentials
	}
	_, totpOK, err := s.VerifyTOTPOrRecovery(username, code, now)
	if err != nil {
		return err
	}
	if !totpOK {
		return ErrInvalidTOTPCode
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.db.Exec(`
		UPDATE auth_users
		SET totp_secret_enc = '', totp_enabled = 0, totp_pending_enc = '', totp_recovery_hashes = '[]'
		WHERE username = ?
	`, username)
	return err
}

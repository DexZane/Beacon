package core

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"beacon/internal/protocol"
)

type storedRemoteBackupConfig struct {
	Enabled   bool   `json:"enabled"`
	Provider  string `json:"provider"`
	Endpoint  string `json:"endpoint"`
	Bucket    string `json:"bucket"`
	Region    string `json:"region"`
	Prefix    string `json:"prefix"`
	Username  string `json:"username"`
	SecretEnc string `json:"secret_enc"`
}

func (s *Store) GetRemoteBackupConfig() (protocol.RemoteBackupConfig, error) {
	var raw string
	err := s.db.QueryRow(`SELECT value FROM settings WHERE key = 'remote_backup'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return protocol.RemoteBackupConfig{Provider: "webdav"}, nil
	}
	if err != nil {
		return protocol.RemoteBackupConfig{}, err
	}
	var st storedRemoteBackupConfig
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return protocol.RemoteBackupConfig{}, err
	}
	secret := ""
	if st.SecretEnc != "" {
		dec, err := decryptSecret(s.secretKey, st.SecretEnc)
		if err != nil {
			return protocol.RemoteBackupConfig{}, err
		}
		secret = dec
	}
	if st.Provider == "" {
		st.Provider = "webdav"
	}
	return protocol.RemoteBackupConfig{
		Enabled:   st.Enabled,
		Provider:  st.Provider,
		Endpoint:  st.Endpoint,
		Bucket:    st.Bucket,
		Region:    st.Region,
		Prefix:    st.Prefix,
		Username:  st.Username,
		Secret:    secret,
		HasSecret: secret != "",
	}, nil
}

func (s *Store) SaveRemoteBackupConfig(cfg protocol.RemoteBackupConfig) (protocol.RemoteBackupConfig, error) {
	existing, _ := s.GetRemoteBackupConfig()

	provider := strings.ToLower(strings.TrimSpace(cfg.Provider))
	if provider != "s3" {
		provider = "webdav"
	}
	secret := strings.TrimSpace(cfg.Secret)
	if secret == "" {
		secret = existing.Secret
	}
	secretEnc := ""
	if secret != "" {
		var err error
		secretEnc, err = encryptSecret(s.secretKey, secret)
		if err != nil {
			return protocol.RemoteBackupConfig{}, err
		}
	}

	st := storedRemoteBackupConfig{
		Enabled:   cfg.Enabled,
		Provider:  provider,
		Endpoint:  strings.TrimSpace(cfg.Endpoint),
		Bucket:    strings.TrimSpace(cfg.Bucket),
		Region:    strings.TrimSpace(cfg.Region),
		Prefix:    strings.Trim(strings.TrimSpace(cfg.Prefix), "/"),
		Username:  strings.TrimSpace(cfg.Username),
		SecretEnc: secretEnc,
	}
	raw, err := json.Marshal(st)
	if err != nil {
		return protocol.RemoteBackupConfig{}, err
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.db.Exec(
		`INSERT INTO settings(key, value) VALUES ('remote_backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		string(raw),
	)
	if err != nil {
		return protocol.RemoteBackupConfig{}, err
	}
	return protocol.RemoteBackupConfig{
		Enabled:   st.Enabled,
		Provider:  st.Provider,
		Endpoint:  st.Endpoint,
		Bucket:    st.Bucket,
		Region:    st.Region,
		Prefix:    st.Prefix,
		Username:  st.Username,
		HasSecret: secret != "",
	}, nil
}

package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"beacon/internal/protocol"
)

const encPrefix = "enc:v1:"

func loadOrCreateSecretKey(keyPath string) ([]byte, error) {
	if raw, err := os.ReadFile(keyPath); err == nil {
		return parseSecretKey(raw)
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	key := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, fmt.Errorf("generate secret key: %w", err)
	}
	f, err := os.OpenFile(keyPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			raw, rerr := os.ReadFile(keyPath)
			if rerr != nil {
				return nil, rerr
			}
			return parseSecretKey(raw)
		}
		return nil, err
	}
	_, werr := f.Write(key)
	cerr := f.Close()
	if werr != nil {
		return nil, werr
	}
	if cerr != nil {
		return nil, cerr
	}
	return key, nil
}

func parseSecretKey(raw []byte) ([]byte, error) {
	if len(raw) == 32 {
		return raw, nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if len(trimmed) == 64 {
		if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == 32 {
			return decoded, nil
		}
	}
	return nil, fmt.Errorf("invalid secret key length: %d", len(raw))
}

func encryptSecret(key []byte, plaintext string) (string, error) {
	if plaintext == "" || strings.HasPrefix(plaintext, encPrefix) {
		return plaintext, nil
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(plaintext), nil)
	return encPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

func decryptSecret(key []byte, stored string) (string, error) {
	if stored == "" || !strings.HasPrefix(stored, encPrefix) {
		return stored, nil
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, encPrefix))
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return "", errors.New("ciphertext too short")
	}
	nonce, ct := raw[:gcm.NonceSize()], raw[gcm.NonceSize():]
	pt, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		return "", err
	}
	return string(pt), nil
}

func (s *Store) encryptChannelConfig(cfg protocol.ChannelConfig) (protocol.ChannelConfig, error) {
	out := cfg
	var err error
	if out.WebhookURL, err = encryptSecret(s.secretKey, out.WebhookURL); err != nil {
		return out, err
	}
	if out.WebhookSecret, err = encryptSecret(s.secretKey, out.WebhookSecret); err != nil {
		return out, err
	}
	if out.BotToken, err = encryptSecret(s.secretKey, out.BotToken); err != nil {
		return out, err
	}
	if out.SMTPPass, err = encryptSecret(s.secretKey, out.SMTPPass); err != nil {
		return out, err
	}
	return out, nil
}

func (s *Store) decryptChannelConfig(cfg protocol.ChannelConfig) (protocol.ChannelConfig, error) {
	out := cfg
	var err error
	if out.WebhookURL, err = decryptSecret(s.secretKey, out.WebhookURL); err != nil {
		return out, err
	}
	if out.WebhookSecret, err = decryptSecret(s.secretKey, out.WebhookSecret); err != nil {
		return out, err
	}
	if out.BotToken, err = decryptSecret(s.secretKey, out.BotToken); err != nil {
		return out, err
	}
	if out.SMTPPass, err = decryptSecret(s.secretKey, out.SMTPPass); err != nil {
		return out, err
	}
	return out, nil
}

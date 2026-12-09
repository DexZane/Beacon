package totp

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	PeriodSec = 30
	Digits    = 6
)

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateSecret generates a 160-bit random secret encoded in uppercase Base32 (no padding).
func GenerateSecret() (string, error) {
	raw := make([]byte, 20)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return b32.EncodeToString(raw), nil
}

// NormalizeCode strips spaces and hyphens from user-entered OTP codes.
func NormalizeCode(code string) string {
	var b strings.Builder
	b.Grow(len(code))
	for _, r := range code {
		if r == ' ' || r == '-' || r == '\t' || r == '\n' || r == '\r' {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// GenerateCode computes the 6-digit RFC 6238 TOTP code for secret at time t.
func GenerateCode(secret string, t time.Time) (string, error) {
	return generateAtStep(secret, t.Unix()/PeriodSec)
}

func generateAtStep(secret string, step int64) (string, error) {
	clean := strings.ToUpper(strings.TrimSpace(secret))
	clean = strings.TrimRight(clean, "=")
	key, err := b32.DecodeString(clean)
	if err != nil || len(key) == 0 {
		return "", fmt.Errorf("invalid totp secret")
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))

	mac := hmac.New(sha1.New, key)
	mac.Write(msg[:])
	sum := mac.Sum(nil)

	offset := sum[len(sum)-1] & 0x0f
	codeInt := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	return fmt.Sprintf("%06d", codeInt%1_000_000), nil
}

// Verify checks a 6-digit TOTP code allowing ±1 time step (±30s) for clock skew.
func Verify(secret, code string, t time.Time) bool {
	norm := NormalizeCode(code)
	if len(norm) != Digits {
		return false
	}
	for i := 0; i < len(norm); i++ {
		if norm[i] < '0' || norm[i] > '9' {
			return false
		}
	}
	step := t.Unix() / PeriodSec
	for delta := int64(-1); delta <= 1; delta++ {
		cand, err := generateAtStep(secret, step+delta)
		if err != nil {
			return false
		}
		if subtle.ConstantTimeCompare([]byte(norm), []byte(cand)) == 1 {
			return true
		}
	}
	return false
}

// BuildOTPAuthURI builds a standard otpauth:// URI compatible with Google Authenticator, 1Password, and Apple Passwords.
func BuildOTPAuthURI(issuer, account, secret string) string {
	iss := strings.TrimSpace(issuer)
	if iss == "" {
		iss = "Beacon"
	}
	acc := strings.TrimSpace(account)
	if acc == "" {
		acc = "admin"
	}
	label := url.PathEscape(iss) + ":" + url.PathEscape(acc)
	q := url.Values{}
	q.Set("secret", strings.ToUpper(strings.TrimSpace(secret)))
	q.Set("issuer", iss)
	q.Set("algorithm", "SHA1")
	q.Set("digits", "6")
	q.Set("period", "30")
	return "otpauth://totp/" + label + "?" + q.Encode()
}

package totp

import (
	"encoding/base32"
	"strings"
	"testing"
	"time"
)

func TestTOTPGenerateAndVerify(t *testing.T) {
	secret, err := GenerateSecret()
	if err != nil {
		t.Fatalf("GenerateSecret: %v", err)
	}
	if len(secret) != 32 {
		t.Fatalf("expected 32-char Base32 secret, got %d (%q)", len(secret), secret)
	}

	now := time.Unix(1700000000, 0)
	code, err := GenerateCode(secret, now)
	if err != nil {
		t.Fatalf("GenerateCode: %v", err)
	}
	if len(code) != 6 {
		t.Fatalf("expected 6-digit code, got %q", code)
	}

	if !Verify(secret, code, now) {
		t.Fatalf("expected valid code to pass")
	}
	// Formatting with spaces/dashes should be tolerated
	if !Verify(secret, code[:3]+" "+code[3:], now) {
		t.Fatalf("expected spaced code to pass")
	}
	// Clock skew ±30s should pass
	if !Verify(secret, code, now.Add(30*time.Second)) {
		t.Fatalf("expected +30s skew to pass")
	}
	if !Verify(secret, code, now.Add(-30*time.Second)) {
		t.Fatalf("expected -30s skew to pass")
	}
	// 90s away should fail
	if Verify(secret, code, now.Add(90*time.Second)) {
		t.Fatalf("expected +90s skew to fail")
	}
	if Verify(secret, "abcdef", now) {
		t.Fatalf("expected non-digit code to fail")
	}
}

func TestRFC6238VectorSHA1(t *testing.T) {
	// RFC 6238 Appendix B test vector for SHA-1: ASCII "12345678901234567890"
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString([]byte("12345678901234567890"))
	got, err := GenerateCode(secret, time.Unix(59, 0))
	if err != nil {
		t.Fatalf("GenerateCode: %v", err)
	}
	// RFC 6238 8-digit value at t=59 is 94287082 -> 6-digit suffix is 287082
	if got != "287082" {
		t.Fatalf("RFC 6238 vector mismatch: got %q want 287082", got)
	}
}

func TestBuildOTPAuthURI(t *testing.T) {
	uri := BuildOTPAuthURI("Beacon 观测台", "admin", "JBSWY3DPEHPK3PXP")
	if !strings.HasPrefix(uri, "otpauth://totp/") {
		t.Fatalf("unexpected uri: %s", uri)
	}
	if !strings.Contains(uri, "secret=JBSWY3DPEHPK3PXP") || !strings.Contains(uri, "period=30") {
		t.Fatalf("missing params in uri: %s", uri)
	}
}

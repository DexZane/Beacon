package probe

import (
	"crypto/x509"
	"crypto/x509/pkix"
	"testing"
	"time"
)

func TestParseHostPortFromURL(t *testing.T) {
	cases := []struct {
		raw      string
		wantHost string
		wantAddr string
		wantOK   bool
	}{
		{"https://example.com/health", "example.com", "example.com:443", true},
		{"https://example.com:8443/api", "example.com", "example.com:8443", true},
		{"http://example.com", "", "", false},
		{"example.com:443", "example.com", "example.com:443", true},
		{"", "", "", false},
	}
	for _, tc := range cases {
		h, a, ok := ParseHostPortFromURL(tc.raw)
		if ok != tc.wantOK || h != tc.wantHost || a != tc.wantAddr {
			t.Errorf("ParseHostPortFromURL(%q) = (%q,%q,%v), want (%q,%q,%v)", tc.raw, h, a, ok, tc.wantHost, tc.wantAddr, tc.wantOK)
		}
	}
}

func TestCertInfoFromX509(t *testing.T) {
	now := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	cert := &x509.Certificate{
		NotBefore: now.Add(-10 * 24 * time.Hour),
		NotAfter:  now.Add(15*24*time.Hour + 6*time.Hour),
		Subject:   pkix.Name{CommonName: "beacon.example.com"},
		Issuer:    pkix.Name{CommonName: "Let's Encrypt R10"},
	}
	info := CertInfoFromX509(cert, now)
	if !info.Valid {
		t.Fatalf("expected valid cert")
	}
	if info.DaysLeft != 15 {
		t.Fatalf("expected 15 days left, got %d", info.DaysLeft)
	}
	if info.Subject != "beacon.example.com" || info.Issuer != "Let's Encrypt R10" {
		t.Fatalf("unexpected cert metadata: %+v", info)
	}

	expired := CertInfoFromX509(&x509.Certificate{
		NotBefore: now.Add(-60 * 24 * time.Hour),
		NotAfter:  now.Add(-2 * 24 * time.Hour),
	}, now)
	if expired.Valid || expired.DaysLeft >= 0 {
		t.Fatalf("expected expired cert, got %+v", expired)
	}
}

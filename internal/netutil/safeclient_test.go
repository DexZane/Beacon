package netutil

import (
	"net"
	"net/http"
	"testing"
	"time"
)

func TestNewSafeHTTPClientBoundsMaxConnsPerHost(t *testing.T) {
	c := NewSafeHTTPClient(5 * time.Second)
	tr, ok := c.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("expected *http.Transport, got %T", c.Transport)
	}
	if tr.MaxConnsPerHost <= 0 {
		t.Fatalf("expected finite positive MaxConnsPerHost, got %d", tr.MaxConnsPerHost)
	}
	if tr.MaxIdleConnsPerHost <= 0 || tr.MaxIdleConnsPerHost > tr.MaxConnsPerHost {
		t.Fatalf("expected 0 < MaxIdleConnsPerHost <= MaxConnsPerHost, got idle=%d max=%d", tr.MaxIdleConnsPerHost, tr.MaxConnsPerHost)
	}
}

func TestIsBlockedIP(t *testing.T) {
	blocked := []string{
		"127.0.0.1",
		"10.0.0.1",
		"172.16.5.10",
		"192.168.1.1",
		"169.254.169.254",
		"100.64.0.1",
		"0.0.0.0",
		"::1",
		"fc00::1",
		"fe80::1",
	}
	for _, s := range blocked {
		if !IsBlockedIP(net.ParseIP(s)) {
			t.Errorf("expected %s to be blocked", s)
		}
	}

	allowed := []string{
		"1.1.1.1",
		"8.8.8.8",
		"93.184.216.34",
		"2606:4700:4700::1111",
	}
	for _, s := range allowed {
		if IsBlockedIP(net.ParseIP(s)) {
			t.Errorf("expected public IP %s to be allowed", s)
		}
	}
}

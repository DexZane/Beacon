package collector

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPublicIPDetectorHTTPAndFallback(t *testing.T) {
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer failSrv.Close()

	v4Srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("203.0.113.42\n"))
	}))
	defer v4Srv.Close()

	v6Srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("2001:db8::42\n"))
	}))
	defer v6Srv.Close()

	d := &PublicIPDetector{
		Timeout:     2 * time.Second,
		V4Endpoints: []string{failSrv.URL, v4Srv.URL},
		V6Endpoints: []string{v6Srv.URL},
		V4Client:    v4Srv.Client(),
		V6Client:    v6Srv.Client(),
		LocalAddrs:  func() ([]net.Addr, error) { return nil, nil },
	}
	res := d.Detect(context.Background())
	if res.IPv4 != "203.0.113.42" {
		t.Fatalf("IPv4 = %q, want 203.0.113.42", res.IPv4)
	}
	if res.IPv6 != "2001:db8::42" {
		t.Fatalf("IPv6 = %q, want 2001:db8::42", res.IPv6)
	}
}

func TestPublicIPDetectorLocalFallbackAndGracefulEmpty(t *testing.T) {
	privateSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("10.0.0.5"))
	}))
	defer privateSrv.Close()

	d := &PublicIPDetector{
		Timeout:     500 * time.Millisecond,
		V4Endpoints: []string{privateSrv.URL},
		V6Endpoints: []string{},
		V4Client:    privateSrv.Client(),
		V6Client:    privateSrv.Client(),
		LocalAddrs: func() ([]net.Addr, error) {
			return []net.Addr{
				&net.IPNet{IP: net.ParseIP("127.0.0.1"), Mask: net.CIDRMask(8, 32)},
				&net.IPNet{IP: net.ParseIP("192.168.1.10"), Mask: net.CIDRMask(24, 32)},
				&net.IPNet{IP: net.ParseIP("198.51.100.7"), Mask: net.CIDRMask(24, 32)},
				&net.IPNet{IP: net.ParseIP("fe80::1"), Mask: net.CIDRMask(64, 128)},
				&net.IPNet{IP: net.ParseIP("2001:db8::99"), Mask: net.CIDRMask(64, 128)},
			}, nil
		},
	}

	res := d.Detect(context.Background())
	if res.IPv4 != "198.51.100.7" {
		t.Fatalf("fallback IPv4 = %q, want 198.51.100.7", res.IPv4)
	}
	if res.IPv6 != "2001:db8::99" {
		t.Fatalf("fallback IPv6 = %q, want 2001:db8::99", res.IPv6)
	}

	// Graceful empty when no public endpoints or local public IPs exist.
	offline := &PublicIPDetector{
		Timeout:     200 * time.Millisecond,
		V4Endpoints: []string{},
		V6Endpoints: []string{},
		LocalAddrs: func() ([]net.Addr, error) {
			return []net.Addr{
				&net.IPNet{IP: net.ParseIP("10.0.0.1"), Mask: net.CIDRMask(8, 32)},
			}, nil
		},
	}
	emptyRes := offline.Detect(context.Background())
	if emptyRes.IPv4 != "" || emptyRes.IPv6 != "" {
		t.Fatalf("expected empty IPs when offline, got %+v", emptyRes)
	}
}

func TestIsPublicIP(t *testing.T) {
	cases := []struct {
		raw    string
		wantV4 bool
		ok     bool
	}{
		{"8.8.8.8", true, true},
		{"10.0.0.1", true, false},
		{"127.0.0.1", true, false},
		{"2001:db8::1", true, false},
		{"2001:db8::1", false, true},
		{"fe80::1", false, false},
		{"::1", false, false},
		{"fd00::1", false, false},
		{"8.8.8.8", false, false},
	}
	for _, tc := range cases {
		got := isPublicIP(net.ParseIP(tc.raw), tc.wantV4)
		if got != tc.ok {
			t.Errorf("isPublicIP(%q, wantV4=%v) = %v, want %v", tc.raw, tc.wantV4, got, tc.ok)
		}
	}
}

func TestParseIPInfoPayload(t *testing.T) {
	raw := []byte(`{"ip":"108.165.12.26","city":"Los Angeles","region":"California","country":"US","loc":"34.0522,-118.2437","org":"AS3257 GTT Communications Inc."}`)
	got := parseIPInfoPayload(raw)
	if got.CountryCode != "US" {
		t.Fatalf("CountryCode = %q, want US", got.CountryCode)
	}
	if got.City != "Los Angeles" {
		t.Fatalf("City = %q, want Los Angeles", got.City)
	}
	if got.ASN != "AS3257" {
		t.Fatalf("ASN = %q, want AS3257", got.ASN)
	}
	if got.ISP != "GTT Communications Inc." {
		t.Fatalf("ISP = %q, want GTT Communications Inc.", got.ISP)
	}
	if !got.HasCoords() || got.Lat != 34.0522 || got.Lon != -118.2437 {
		t.Fatalf("coords = (%v, %v), want (34.0522, -118.2437)", got.Lat, got.Lon)
	}

	bogon := parseIPInfoPayload([]byte(`{"ip":"10.0.0.1","bogon":true}`))
	if bogon.CountryCode != "" || bogon.HasCoords() {
		t.Fatalf("expected empty GeoInfo for bogon, got %+v", bogon)
	}
}

func TestGeoCooldownBreakerAndToken(t *testing.T) {
	b := &geoCooldownBreaker{}
	now := time.Now()
	if !b.allow(now) {
		t.Fatalf("expected breaker to allow initially")
	}
	b.trip(now, 10*time.Minute)
	if b.allow(now.Add(5 * time.Minute)) {
		t.Fatalf("expected breaker to block during cooldown")
	}
	if !b.allow(now.Add(11 * time.Minute)) {
		t.Fatalf("expected breaker to allow after cooldown expires")
	}
	b.reset()
	if !b.allow(now) {
		t.Fatalf("expected breaker to allow after reset")
	}
}

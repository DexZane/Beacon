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

func TestParseCloudflareMetaPayload(t *testing.T) {
	// String lat/lon (as returned by speed.cloudflare.com/meta)
	raw := []byte(`{"clientIp":"108.165.12.26","asn":3257,"asOrganization":"GTT Communications Inc.","country":"US","city":"Los Angeles","latitude":"34.0522","longitude":"-118.2437"}`)
	got := parseCloudflareMetaPayload(raw)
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

	// Numeric lat/lon
	rawNum := []byte(`{"country":"hk","city":"Hong Kong","latitude":22.3193,"longitude":114.1694,"asn":13335,"asOrganization":"Cloudflare, Inc."}`)
	gotNum := parseCloudflareMetaPayload(rawNum)
	if gotNum.CountryCode != "HK" || gotNum.City != "Hong Kong" || gotNum.ASN != "AS13335" {
		t.Fatalf("unexpected numeric payload result: %+v", gotNum)
	}
	if !gotNum.HasCoords() || gotNum.Lat != 22.3193 || gotNum.Lon != 114.1694 {
		t.Fatalf("numeric coords = (%v, %v)", gotNum.Lat, gotNum.Lon)
	}
}

func TestParseIPSBPayload(t *testing.T) {
	raw := []byte(`{"country_code":"JP","city":"Tokyo","latitude":35.6895,"longitude":139.6917,"asn":24940,"asn_organization":"Hetzner Online GmbH","isp":"Hetzner"}`)
	got := parseIPSBPayload(raw)
	if got.CountryCode != "JP" || got.City != "Tokyo" || got.ASN != "AS24940" || got.ISP != "Hetzner" {
		t.Fatalf("unexpected IP.SB result: %+v", got)
	}
	if !got.HasCoords() || got.Lat != 35.6895 || got.Lon != 139.6917 {
		t.Fatalf("coords = (%v, %v), want (35.6895, 139.6917)", got.Lat, got.Lon)
	}

	// Fallback to asn_organization when isp is empty
	rawFallback := []byte(`{"country_code":"SG","city":"Singapore","latitude":1.3521,"longitude":103.8198,"asn":132203,"asn_organization":"Tencent Building"}`)
	gotFB := parseIPSBPayload(rawFallback)
	if gotFB.ISP != "Tencent Building" {
		t.Fatalf("ISP fallback = %q, want Tencent Building", gotFB.ISP)
	}
}

func TestGeoCooldownBreaker(t *testing.T) {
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

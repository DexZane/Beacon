package netutil

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"sync/atomic"
	"time"
)

var allowPrivateFlag atomic.Bool

// SetAllowPrivateWebhooks overrides whether outbound webhook/hook clients may dial private/loopback IPs.
func SetAllowPrivateWebhooks(allow bool) {
	allowPrivateFlag.Store(allow)
}

// AllowPrivateWebhooks returns true if private/loopback outbound targets are explicitly allowed.
func AllowPrivateWebhooks() bool {
	if allowPrivateFlag.Load() {
		return true
	}
	v := strings.TrimSpace(os.Getenv("BEACON_ALLOW_PRIVATE_WEBHOOKS"))
	return v == "1" || strings.EqualFold(v, "true")
}

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

// IsBlockedIP reports whether ip belongs to loopback, private, link-local (including cloud metadata),
// CGNAT, unspecified, multicast, or IPv6 unique-local address space.
func IsBlockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = addr.Unmap()
	if addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast() {
		return true
	}
	if addr.Is4() && cgnatPrefix.Contains(addr) {
		return true
	}
	return false
}

// SafeDialContext resolves host and refuses connections to private/loopback/metadata IPs unless allowed.
func SafeDialContext(dialer *net.Dialer) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if AllowPrivateWebhooks() {
			return dialer.DialContext(ctx, network, addr)
		}
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("invalid target address: %w", err)
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil || len(ips) == 0 {
			return nil, fmt.Errorf("resolve host %q failed: %w", host, err)
		}
		var allowedIP net.IP
		for _, ipAddr := range ips {
			if IsBlockedIP(ipAddr.IP) {
				return nil, fmt.Errorf("ssrf guard: target %q resolves to blocked internal IP %s", host, ipAddr.IP.String())
			}
			if allowedIP == nil {
				allowedIP = ipAddr.IP
			}
		}
		return dialer.DialContext(ctx, network, net.JoinHostPort(allowedIP.String(), port))
	}
}

// NewSafeHTTPClient builds an HTTP client with SSRF-guarded dialing and bounded redirects.
func NewSafeHTTPClient(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	dialer := &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 30 * time.Second,
	}
	transport := &http.Transport{
		DialContext:           SafeDialContext(dialer),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   8,
		MaxConnsPerHost:       16,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   5 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return errors.New("too many redirects")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return fmt.Errorf("blocked redirect scheme: %s", req.URL.Scheme)
			}
			return nil
		},
	}
}

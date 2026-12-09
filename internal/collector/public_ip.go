package collector

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// PublicIPResult holds detected public IPv4 and IPv6 addresses.
type PublicIPResult struct {
	IPv4 string
	IPv6 string
}

// GeoInfo holds optional ASN and ISP metadata detected for a node.
type GeoInfo struct {
	ASN string
	ISP string
}

// DetectGeoInfo queries a lightweight public IP metadata endpoint within timeout.
// Returns an empty GeoInfo gracefully if offline, rate-limited, or timed out.
func DetectGeoInfo(ctx context.Context, timeout time.Duration) GeoInfo {
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := &http.Client{Timeout: timeout}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://ipwho.is/", nil)
	if err != nil {
		return GeoInfo{}
	}
	req.Header.Set("User-Agent", "beacon-agent")
	resp, err := client.Do(req)
	if err != nil {
		return GeoInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		return GeoInfo{}
	}
	var payload struct {
		Success    bool `json:"success"`
		Connection struct {
			ASN int    `json:"asn"`
			Org string `json:"org"`
			ISP string `json:"isp"`
		} `json:"connection"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || !payload.Success {
		return GeoInfo{}
	}
	var res GeoInfo
	if payload.Connection.ASN > 0 {
		res.ASN = fmt.Sprintf("AS%d", payload.Connection.ASN)
	}
	isp := strings.TrimSpace(payload.Connection.ISP)
	if isp == "" {
		isp = strings.TrimSpace(payload.Connection.Org)
	}
	if len([]rune(isp)) > 64 {
		isp = string([]rune(isp)[:64])
	}
	res.ISP = isp
	return res
}

var (
	defaultIPv4Endpoints = []string{
		"https://api4.ipify.org",
		"https://ipv4.icanhazip.com",
		"https://ifconfig.me/ip",
	}
	defaultIPv6Endpoints = []string{
		"https://api6.ipify.org",
		"https://ipv6.icanhazip.com",
		"https://ifconfig.co/ip",
	}
)

// PublicIPDetector resolves the host's public IPv4 and IPv6 addresses with
// short timeouts and graceful fallback to local global unicast addresses.
type PublicIPDetector struct {
	Timeout     time.Duration
	V4Endpoints []string
	V6Endpoints []string
	V4Client    *http.Client
	V6Client    *http.Client
	LocalAddrs  func() ([]net.Addr, error)
}

// DetectPublicIPs detects public IPv4 and IPv6 addresses concurrently within timeout.
func DetectPublicIPs(ctx context.Context, timeout time.Duration) PublicIPResult {
	d := &PublicIPDetector{Timeout: timeout}
	return d.Detect(ctx)
}

func (d *PublicIPDetector) Detect(ctx context.Context) PublicIPResult {
	timeout := d.Timeout
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	v4Endpoints := d.V4Endpoints
	if v4Endpoints == nil {
		v4Endpoints = defaultIPv4Endpoints
	}
	v6Endpoints := d.V6Endpoints
	if v6Endpoints == nil {
		v6Endpoints = defaultIPv6Endpoints
	}
	v4Client := d.V4Client
	if v4Client == nil {
		v4Client = newFamilyHTTPClient("tcp4", timeout)
	}
	v6Client := d.V6Client
	if v6Client == nil {
		v6Client = newFamilyHTTPClient("tcp6", timeout)
	}
	localAddrsFn := d.LocalAddrs
	if localAddrsFn == nil {
		localAddrsFn = net.InterfaceAddrs
	}

	var res PublicIPResult
	var wg sync.WaitGroup
	wg.Add(2)

	go func() {
		defer wg.Done()
		if ip := queryPublicIP(ctx, v4Client, v4Endpoints, true); ip != "" {
			res.IPv4 = ip
			return
		}
		if addrs, err := localAddrsFn(); err == nil {
			res.IPv4 = findLocalPublicIP(addrs, true)
		}
	}()

	go func() {
		defer wg.Done()
		if ip := queryPublicIP(ctx, v6Client, v6Endpoints, false); ip != "" {
			res.IPv6 = ip
			return
		}
		if addrs, err := localAddrsFn(); err == nil {
			res.IPv6 = findLocalPublicIP(addrs, false)
		}
	}()

	wg.Wait()
	return res
}

func newFamilyHTTPClient(network string, timeout time.Duration) *http.Client {
	dialer := &net.Dialer{Timeout: timeout}
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, addr)
		},
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}
}

func queryPublicIP(ctx context.Context, client *http.Client, endpoints []string, wantV4 bool) string {
	for _, endpoint := range endpoints {
		if ctx.Err() != nil {
			return ""
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "beacon-agent")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 128))
		_ = resp.Body.Close()
		if readErr != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		if ip := parseValidPublicIP(string(body), wantV4); ip != "" {
			return ip
		}
	}
	return ""
}

func parseValidPublicIP(raw string, wantV4 bool) string {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if !isPublicIP(ip, wantV4) {
		return ""
	}
	return ip.String()
}

func findLocalPublicIP(addrs []net.Addr, wantV4 bool) string {
	for _, addr := range addrs {
		var ip net.IP
		switch v := addr.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if isPublicIP(ip, wantV4) {
			return ip.String()
		}
	}
	return ""
}

// FindPrivateIPv4 returns the first non-loopback private IPv4 address (e.g. 10.x / 172.16.x / 192.168.x),
// useful as a fallback for intranet GPU clusters without public IPv4.
func FindPrivateIPv4() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return ""
	}
	for _, addr := range addrs {
		var ip net.IP
		switch v := addr.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if ip == nil || ip.To4() == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			continue
		}
		if ip.IsPrivate() {
			return ip.String()
		}
	}
	return ""
}

func isPublicIP(ip net.IP, wantV4 bool) bool {
	if ip == nil {
		return false
	}
	if wantV4 {
		if ip.To4() == nil {
			return false
		}
	} else {
		if ip.To4() != nil || ip.To16() == nil {
			return false
		}
	}
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return false
	}
	return true
}

package collector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// PublicIPResult holds detected public IPv4 and IPv6 addresses.
type PublicIPResult struct {
	IPv4 string
	IPv6 string
}

// GeoInfo holds optional ASN, ISP, and IP geolocation metadata detected for a node.
type GeoInfo struct {
	ASN         string
	ISP         string
	CountryCode string
	City        string
	Lat         float64
	Lon         float64
}

// HasCoords reports whether GeoInfo contains valid non-zero geographic coordinates.
func (g GeoInfo) HasCoords() bool {
	if g.Lat == 0 && g.Lon == 0 {
		return false
	}
	return g.Lat >= -90 && g.Lat <= 90 && g.Lon >= -180 && g.Lon <= 180
}

// DetectGeoInfo resolves the current host's geolocation using Cloudflare's
// speed.cloudflare.com/meta endpoint first, then falls back to IP.SB.
// Returns an empty GeoInfo gracefully if offline, rate-limited, or timed out.
func DetectGeoInfo(ctx context.Context, timeout time.Duration) GeoInfo {
	if timeout <= 0 {
		timeout = 4 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := newGeoHTTPClient(timeout)
	if cfGeoBreaker.allow(time.Now()) {
		if info := queryCloudflareMeta(ctx, reqCtx, client); info.HasCoords() || info.ASN != "" || info.ISP != "" || info.CountryCode != "" {
			return info
		}
	}
	if ipsbGeoBreaker.allow(time.Now()) {
		if info := queryIPSB(ctx, reqCtx, client, ""); info.HasCoords() || info.ASN != "" || info.ISP != "" || info.CountryCode != "" {
			return info
		}
	}
	return GeoInfo{}
}

// LookupIPGeo resolves ASN, ISP, city, country code, and coordinates for a specific public IP address.
// Order: local MaxMind GeoLite2-City (.mmdb) if configured, then IP.SB online API.
// Returns an empty GeoInfo if the IP is private/invalid or lookups fail.
func LookupIPGeo(ctx context.Context, ipStr string, timeout time.Duration) GeoInfo {
	raw := strings.TrimSpace(ipStr)
	ip := net.ParseIP(raw)
	if ip == nil {
		return GeoInfo{}
	}
	wantV4 := ip.To4() != nil
	if !isPublicIP(ip, wantV4) {
		return GeoInfo{}
	}
	if info := lookupIPFromMMDB(ip); info.HasCoords() || info.CountryCode != "" || info.City != "" {
		return info
	}
	if timeout <= 0 {
		timeout = 4 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := newGeoHTTPClient(timeout)
	if ipsbGeoBreaker.allow(time.Now()) {
		if info := queryIPSB(ctx, reqCtx, client, ip.String()); info.HasCoords() || info.ASN != "" || info.ISP != "" || info.CountryCode != "" {
			return info
		}
	}
	return GeoInfo{}
}

type geoCooldownBreaker struct {
	mu            sync.Mutex
	cooldownUntil time.Time
}

func (b *geoCooldownBreaker) allow(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return now.After(b.cooldownUntil) || now.Equal(b.cooldownUntil)
}

func (b *geoCooldownBreaker) trip(now time.Time, d time.Duration) {
	b.mu.Lock()
	until := now.Add(d)
	if until.After(b.cooldownUntil) {
		b.cooldownUntil = until
	}
	b.mu.Unlock()
}

func (b *geoCooldownBreaker) reset() {
	b.mu.Lock()
	b.cooldownUntil = time.Time{}
	b.mu.Unlock()
}

var (
	cfGeoBreaker   = &geoCooldownBreaker{}
	ipsbGeoBreaker = &geoCooldownBreaker{}

	cloudflareMetaEndpoint = "https://speed.cloudflare.com/meta"
	ipsbGeoEndpoint        = "https://api.ip.sb/geoip"
	newGeoHTTPClient       = func(timeout time.Duration) *http.Client {
		return &http.Client{Timeout: timeout}
	}
)

const geoCooldownDuration = 15 * time.Minute

func shouldTripGeoBreaker(parentCtx context.Context, err error) bool {
	if err == nil {
		return false
	}
	if parentCtx != nil && errors.Is(parentCtx.Err(), context.Canceled) {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		return true
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return true
	}
	return false
}

func queryCloudflareMeta(parentCtx, reqCtx context.Context, client *http.Client) GeoInfo {
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, cloudflareMetaEndpoint, nil)
	if err != nil {
		return GeoInfo{}
	}
	req.Header.Set("User-Agent", "beacon-agent")
	resp, err := client.Do(req)
	if err != nil {
		if shouldTripGeoBreaker(parentCtx, err) {
			cfGeoBreaker.trip(time.Now(), geoCooldownDuration)
		}
		return GeoInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= http.StatusInternalServerError {
		cfGeoBreaker.trip(time.Now(), geoCooldownDuration)
		return GeoInfo{}
	}
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		if shouldTripGeoBreaker(parentCtx, err) {
			cfGeoBreaker.trip(time.Now(), geoCooldownDuration)
		}
		return GeoInfo{}
	}
	return parseCloudflareMetaPayload(body)
}

func parseFlexibleFloat(raw json.RawMessage) float64 {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return 0
	}
	if len(trimmed) >= 2 && trimmed[0] == '"' && trimmed[len(trimmed)-1] == '"' {
		trimmed = strings.TrimSpace(trimmed[1 : len(trimmed)-1])
	}
	v, err := strconv.ParseFloat(trimmed, 64)
	if err != nil {
		return 0
	}
	return v
}

func parseCloudflareMetaPayload(body []byte) GeoInfo {
	var payload struct {
		Country        string          `json:"country"`
		City           string          `json:"city"`
		Latitude       json.RawMessage `json:"latitude"`
		Longitude      json.RawMessage `json:"longitude"`
		ASN            int             `json:"asn"`
		ASOrganization string          `json:"asOrganization"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return GeoInfo{}
	}
	var res GeoInfo
	res.CountryCode = strings.ToUpper(strings.TrimSpace(payload.Country))
	res.City = truncateRunes(strings.TrimSpace(payload.City), 64)
	res.Lat = parseFlexibleFloat(payload.Latitude)
	res.Lon = parseFlexibleFloat(payload.Longitude)
	if payload.ASN > 0 {
		res.ASN = fmt.Sprintf("AS%d", payload.ASN)
	}
	res.ISP = truncateRunes(strings.TrimSpace(payload.ASOrganization), 64)
	return res
}

func queryIPSB(parentCtx, reqCtx context.Context, client *http.Client, ip string) GeoInfo {
	endpoint := ipsbGeoEndpoint
	if ip != "" {
		endpoint = strings.TrimRight(ipsbGeoEndpoint, "/") + "/" + ip
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return GeoInfo{}
	}
	req.Header.Set("User-Agent", "beacon-agent")
	resp, err := client.Do(req)
	if err != nil {
		if shouldTripGeoBreaker(parentCtx, err) {
			ipsbGeoBreaker.trip(time.Now(), geoCooldownDuration)
		}
		return GeoInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= http.StatusInternalServerError {
		ipsbGeoBreaker.trip(time.Now(), geoCooldownDuration)
		return GeoInfo{}
	}
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		if shouldTripGeoBreaker(parentCtx, err) {
			ipsbGeoBreaker.trip(time.Now(), geoCooldownDuration)
		}
		return GeoInfo{}
	}
	return parseIPSBPayload(body)
}

func parseIPSBPayload(body []byte) GeoInfo {
	var payload struct {
		CountryCode     string  `json:"country_code"`
		City            string  `json:"city"`
		Latitude        float64 `json:"latitude"`
		Longitude       float64 `json:"longitude"`
		ASN             int     `json:"asn"`
		ASNOrganization string  `json:"asn_organization"`
		ISP             string  `json:"isp"`
		Organization    string  `json:"organization"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return GeoInfo{}
	}
	var res GeoInfo
	res.CountryCode = strings.ToUpper(strings.TrimSpace(payload.CountryCode))
	res.City = truncateRunes(strings.TrimSpace(payload.City), 64)
	res.Lat = payload.Latitude
	res.Lon = payload.Longitude
	if payload.ASN > 0 {
		res.ASN = fmt.Sprintf("AS%d", payload.ASN)
	}
	isp := strings.TrimSpace(payload.ISP)
	if isp == "" {
		isp = strings.TrimSpace(payload.ASNOrganization)
	}
	if isp == "" {
		isp = strings.TrimSpace(payload.Organization)
	}
	res.ISP = truncateRunes(isp, 64)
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

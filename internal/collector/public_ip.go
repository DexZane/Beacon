package collector

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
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

// DetectGeoInfo queries a lightweight public IP metadata endpoint within timeout.
// Returns an empty GeoInfo gracefully if offline, rate-limited, or timed out.
func DetectGeoInfo(ctx context.Context, timeout time.Duration) GeoInfo {
	return lookupGeoFromEndpoints(ctx, "", timeout)
}

// LookupIPGeo resolves ASN, ISP, city, country code, and coordinates for a specific public IP address.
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
	return lookupGeoFromEndpoints(ctx, ip.String(), timeout)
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

var ipinfoBreaker = &geoCooldownBreaker{}

const ipinfoCooldownDuration = 15 * time.Minute

func lookupGeoFromEndpoints(ctx context.Context, ip string, timeout time.Duration) GeoInfo {
	if timeout <= 0 {
		timeout = 4 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := &http.Client{Timeout: timeout}
	if ipinfoBreaker.allow(time.Now()) {
		if info := queryIPInfo(ctx, client, ip); info.HasCoords() || info.ASN != "" || info.ISP != "" {
			return info
		}
	}
	if info := queryIPWhoIs(ctx, client, ip); info.HasCoords() || info.ASN != "" || info.ISP != "" {
		return info
	}
	if info := queryIPAPICo(ctx, client, ip); info.HasCoords() || info.ASN != "" || info.ISP != "" {
		return info
	}
	return GeoInfo{}
}

func queryIPInfo(ctx context.Context, client *http.Client, ip string) GeoInfo {
	endpoint := "https://ipinfo.io/json"
	if ip != "" {
		endpoint = "https://ipinfo.io/" + ip + "/json"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return GeoInfo{}
	}
	req.Header.Set("User-Agent", "beacon-agent")
	if token := strings.TrimSpace(os.Getenv("IPINFO_TOKEN")); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return GeoInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= http.StatusInternalServerError {
		ipinfoBreaker.trip(time.Now(), ipinfoCooldownDuration)
		return GeoInfo{}
	}
	if resp.StatusCode != http.StatusOK {
		return GeoInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	if err != nil {
		return GeoInfo{}
	}
	return parseIPInfoPayload(body)
}

func parseIPInfoPayload(body []byte) GeoInfo {
	var payload struct {
		Bogon   bool   `json:"bogon"`
		Country string `json:"country"`
		City    string `json:"city"`
		Loc     string `json:"loc"`
		Org     string `json:"org"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.Bogon {
		return GeoInfo{}
	}
	var res GeoInfo
	res.CountryCode = strings.ToUpper(strings.TrimSpace(payload.Country))
	res.City = truncateRunes(strings.TrimSpace(payload.City), 64)
	if parts := strings.SplitN(strings.TrimSpace(payload.Loc), ",", 2); len(parts) == 2 {
		lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		if err1 == nil && err2 == nil {
			res.Lat = lat
			res.Lon = lon
		}
	}
	if org := strings.TrimSpace(payload.Org); org != "" {
		fields := strings.Fields(org)
		if len(fields) > 0 && strings.HasPrefix(strings.ToUpper(fields[0]), "AS") && len(fields[0]) > 2 {
			if _, err := strconv.Atoi(fields[0][2:]); err == nil {
				res.ASN = strings.ToUpper(fields[0])
				if len(fields) > 1 {
					res.ISP = truncateRunes(strings.Join(fields[1:], " "), 64)
				}
				return res
			}
		}
		res.ISP = truncateRunes(org, 64)
	}
	return res
}

func queryIPWhoIs(ctx context.Context, client *http.Client, ip string) GeoInfo {
	endpoint := "https://ipwho.is/"
	if ip != "" {
		endpoint = "https://ipwho.is/" + ip
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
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
		Success     bool    `json:"success"`
		CountryCode string  `json:"country_code"`
		City        string  `json:"city"`
		Latitude    float64 `json:"latitude"`
		Longitude   float64 `json:"longitude"`
		Connection  struct {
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
	res.ISP = truncateRunes(isp, 64)
	res.CountryCode = strings.ToUpper(strings.TrimSpace(payload.CountryCode))
	res.City = truncateRunes(strings.TrimSpace(payload.City), 64)
	res.Lat = payload.Latitude
	res.Lon = payload.Longitude
	return res
}

func queryIPAPICo(ctx context.Context, client *http.Client, ip string) GeoInfo {
	endpoint := "https://ipapi.co/json/"
	if ip != "" {
		endpoint = "https://ipapi.co/" + ip + "/json/"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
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
		Error       bool    `json:"error"`
		CountryCode string  `json:"country_code"`
		City        string  `json:"city"`
		Latitude    float64 `json:"latitude"`
		Longitude   float64 `json:"longitude"`
		ASN         string  `json:"asn"`
		Org         string  `json:"org"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.Error {
		return GeoInfo{}
	}
	var res GeoInfo
	asn := strings.TrimSpace(payload.ASN)
	if asn != "" {
		if !strings.HasPrefix(strings.ToUpper(asn), "AS") {
			asn = "AS" + asn
		}
		res.ASN = strings.ToUpper(asn)
	}
	res.ISP = truncateRunes(strings.TrimSpace(payload.Org), 64)
	res.CountryCode = strings.ToUpper(strings.TrimSpace(payload.CountryCode))
	res.City = truncateRunes(strings.TrimSpace(payload.City), 64)
	res.Lat = payload.Latitude
	res.Lon = payload.Longitude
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

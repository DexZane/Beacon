package probe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"

	"beacon/internal/protocol"
)

const (
	defaultICMPCapabilityTTL = 5 * time.Minute
	defaultICMPDNSTTL        = 45 * time.Second
	defaultICMPDNSMaxEntries = 512
)

var (
	icmpSeq    uint32
	icmpEchoID = os.Getpid() & 0xffff
	pingTimeRe = regexp.MustCompile(`(?i)time[=<]\s*([0-9]+(?:\.[0-9]+)?)\s*ms`)

	errICMPListenerClosed = errors.New("icmp listener closed")

	defaultICMPManager = newICMPManager()

	httpProbeAuto = newHTTPProbeClient("auto", nil)
	httpProbeV4   = newHTTPProbeClient("ipv4", nil)
	httpProbeV6   = newHTTPProbeClient("ipv6", nil)

	// testRootCAs allows unit tests in package probe to trust local TLS test servers
	// without skipping certificate verification. Always nil in production.
	testRootCAs atomic.Pointer[x509.CertPool]
)

func newHTTPProbeClient(family string, rootCAs *x509.CertPool) *http.Client {
	dialer := &net.Dialer{}
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if family == "ipv4" || family == "ipv6" {
				network = tcpNetwork(family)
			}
			return dialer.DialContext(ctx, network, addr)
		},
	}
	if rootCAs != nil {
		tr.TLSClientConfig = &tls.Config{
			RootCAs:    rootCAs,
			MinVersion: tls.VersionTLS12,
		}
	}
	return &http.Client{Transport: tr}
}

func httpProbeClient(family string) *http.Client {
	if roots := testRootCAs.Load(); roots != nil {
		return newHTTPProbeClient(family, roots)
	}
	switch family {
	case "ipv4":
		return httpProbeV4
	case "ipv6":
		return httpProbeV6
	default:
		return httpProbeAuto
	}
}

func normalizeIPFamily(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "ipv4", "v4", "4":
		return "ipv4"
	case "ipv6", "v6", "6":
		return "ipv6"
	default:
		return "auto"
	}
}

// Result 描述单次网络拨测的执行结果，包括毫秒级延迟与可选的 TLS 证书信息。
type Result struct {
	LatencyMs float64
	CertInfo  *CertInfo
}

// Run 执行单次网络拨测（支持 http / tcp / icmp / tls / dns / ws），返回毫秒级延迟；超时或失败返回 -1。
func Run(p protocol.AgentProbeSpec) float64 {
	return RunContext(context.Background(), p).LatencyMs
}

// RunContext 在给定上下文中执行单次网络拨测，返回延迟及从原握手复用的 TLS 证书信息。
func RunContext(ctx context.Context, p protocol.AgentProbeSpec) Result {
	if ctx == nil {
		ctx = context.Background()
	}
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	family := normalizeIPFamily(p.IPFamily)

	switch strings.ToLower(strings.TrimSpace(p.Kind)) {
	case "http":
		return runHTTP(ctx, p.Target, family, timeout)
	case "icmp":
		return Result{LatencyMs: runICMP(ctx, p.Target, family, timeout)}
	case "tls":
		return runTLS(ctx, p.Target, family, timeout)
	case "dns":
		return Result{LatencyMs: runDNS(ctx, p.Target, family, timeout)}
	case "ws":
		return Result{LatencyMs: runWS(ctx, p.Target, family, timeout)}
	default: // "tcp"
		return Result{LatencyMs: runTCP(ctx, p.Target, family, timeout)}
	}
}

func roundMs(d time.Duration) float64 {
	ms := math.Round(float64(d.Microseconds())/100.0) / 10.0
	if ms < 0.1 {
		return 0.1
	}
	return ms
}

func tcpNetwork(family string) string {
	switch family {
	case "ipv4":
		return "tcp4"
	case "ipv6":
		return "tcp6"
	default:
		return "tcp"
	}
}

func parseHTTPTarget(raw string) (reqURL, expectStatus, expectBody string) {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, "http://") && !strings.HasPrefix(s, "https://") {
		s = "https://" + s
	}
	if idx := strings.IndexByte(s, '#'); idx >= 0 {
		frag := s[idx+1:]
		if q, err := url.ParseQuery(frag); err == nil && (q.Has("status") || q.Has("expect")) {
			s = s[:idx]
			expectStatus = strings.TrimSpace(q.Get("status"))
			expectBody = q.Get("expect")
		}
	}
	return s, expectStatus, expectBody
}

func matchHTTPStatus(code int, expect string) bool {
	if expect == "" {
		return code < 500
	}
	lower := strings.ToLower(expect)
	switch lower {
	case "2xx":
		return code >= 200 && code < 300
	case "3xx":
		return code >= 300 && code < 400
	case "4xx":
		return code >= 400 && code < 500
	}
	if want, err := strconv.Atoi(lower); err == nil {
		return code == want
	}
	return code < 500
}

func runHTTP(ctx context.Context, target, family string, timeout time.Duration) Result {
	reqURL, expectStatus, expectBody := parseHTTPTarget(target)
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return Result{LatencyMs: -1}
	}
	start := time.Now()
	resp, err := httpProbeClient(family).Do(req)
	if err != nil {
		return Result{LatencyMs: -1}
	}
	defer resp.Body.Close()

	var certInfo *CertInfo
	if resp.TLS != nil && len(resp.TLS.PeerCertificates) > 0 {
		info := CertInfoFromX509(resp.TLS.PeerCertificates[0], time.Now())
		certInfo = &info
	}

	if !matchHTTPStatus(resp.StatusCode, expectStatus) {
		return Result{LatencyMs: -1, CertInfo: certInfo}
	}
	if expectBody != "" {
		bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		if err != nil || !bytes.Contains(bodyBytes, []byte(expectBody)) {
			return Result{LatencyMs: -1, CertInfo: certInfo}
		}
	}
	return Result{LatencyMs: roundMs(time.Since(start)), CertInfo: certInfo}
}

func runTLS(ctx context.Context, target, family string, timeout time.Duration) Result {
	host, addr, ok := ParseHostPortFromURL(target)
	if !ok {
		return Result{LatencyMs: -1}
	}
	tlsCfg := &tls.Config{
		ServerName: host,
		MinVersion: tls.VersionTLS12,
	}
	if roots := testRootCAs.Load(); roots != nil {
		tlsCfg.RootCAs = roots
	}
	dialer := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: timeout},
		Config:    tlsCfg,
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	conn, err := dialer.DialContext(ctx, tcpNetwork(family), addr)
	if err != nil {
		return Result{LatencyMs: -1}
	}
	defer conn.Close()

	lat := roundMs(time.Since(start))
	var certInfo *CertInfo
	if tlsConn, ok := conn.(*tls.Conn); ok {
		state := tlsConn.ConnectionState()
		if len(state.PeerCertificates) > 0 {
			info := CertInfoFromX509(state.PeerCertificates[0], time.Now())
			certInfo = &info
		}
	}
	return Result{LatencyMs: lat, CertInfo: certInfo}
}

func runDNS(ctx context.Context, target, family string, timeout time.Duration) float64 {
	s := strings.TrimSpace(target)
	if s == "" {
		return -1
	}
	var domain, server string
	if at := strings.LastIndexByte(s, '@'); at >= 0 {
		domain = strings.TrimSpace(s[:at])
		server = strings.TrimSpace(s[at+1:])
	} else {
		domain = s
	}
	domain = extractHost(domain)
	if domain == "" {
		return -1
	}
	lookupNet := "ip"
	switch family {
	case "ipv4":
		lookupNet = "ip4"
	case "ipv6":
		lookupNet = "ip6"
	}
	var resolver net.Resolver
	if server != "" {
		if _, _, err := net.SplitHostPort(server); err != nil {
			server = net.JoinHostPort(strings.Trim(server, "[]"), "53")
		}
		dialer := &net.Dialer{Timeout: timeout}
		resolver = net.Resolver{
			PreferGo: true,
			Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, network, server)
			},
		}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	ips, err := resolver.LookupNetIP(ctx, lookupNet, domain)
	if err != nil || len(ips) == 0 {
		return -1
	}
	return roundMs(time.Since(start))
}

func runWS(ctx context.Context, target, family string, timeout time.Duration) float64 {
	s := strings.TrimSpace(target)
	switch {
	case strings.HasPrefix(s, "http://"):
		s = "ws://" + strings.TrimPrefix(s, "http://")
	case strings.HasPrefix(s, "https://"):
		s = "wss://" + strings.TrimPrefix(s, "https://")
	case !strings.HasPrefix(s, "ws://") && !strings.HasPrefix(s, "wss://"):
		s = "wss://" + s
	}
	netDialer := &net.Dialer{Timeout: timeout}
	dialer := websocket.Dialer{
		HandshakeTimeout: timeout,
		NetDialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if family == "ipv4" || family == "ipv6" {
				network = tcpNetwork(family)
			}
			return netDialer.DialContext(ctx, network, addr)
		},
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	conn, resp, err := dialer.DialContext(ctx, s, nil)
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		return -1
	}
	_ = conn.Close()
	return roundMs(time.Since(start))
}

func runTCP(ctx context.Context, target, family string, timeout time.Duration) float64 {
	target = strings.TrimSpace(target)
	if _, _, err := net.SplitHostPort(target); err != nil {
		target = net.JoinHostPort(strings.Trim(target, "[]"), "80")
	}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	dialer := &net.Dialer{Timeout: timeout}
	start := time.Now()
	c, err := dialer.DialContext(dctx, tcpNetwork(family), target)
	if err != nil {
		return -1
	}
	_ = c.Close()
	return roundMs(time.Since(start))
}

func extractHost(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "http://")
	s = strings.TrimPrefix(s, "https://")
	if idx := strings.IndexByte(s, '/'); idx >= 0 {
		s = s[:idx]
	}
	if h, _, err := net.SplitHostPort(s); err == nil {
		return h
	}
	return strings.Trim(s, "[]")
}

type icmpTransportMode uint8

const (
	icmpModeUnknown icmpTransportMode = iota
	icmpModeUDP
	icmpModeRaw
	icmpModePing
)

type icmpPacketConn interface {
	ReadFrom(b []byte) (int, net.Addr, error)
	WriteTo(b []byte, dst net.Addr) (int, error)
	Close() error
}

type icmpWaiterKey struct {
	seq   int
	token [16]byte
}

type sharedICMPListener struct {
	conn    icmpPacketConn
	proto   int
	mode    icmpTransportMode
	isV4    bool
	now     func() time.Time
	onFatal func(*sharedICMPListener)

	mu        sync.Mutex
	waiters   map[icmpWaiterKey]chan time.Time
	closed    bool
	done      chan struct{}
	closeOnce sync.Once
}

func newSharedICMPListener(
	conn icmpPacketConn,
	isV4 bool,
	mode icmpTransportMode,
	now func() time.Time,
	onFatal func(*sharedICMPListener),
) *sharedICMPListener {
	proto := 58 // ICMPv6
	if isV4 {
		proto = 1 // ICMPv4
	}
	l := &sharedICMPListener{
		conn:    conn,
		proto:   proto,
		mode:    mode,
		isV4:    isV4,
		now:     now,
		onFatal: onFatal,
		waiters: make(map[icmpWaiterKey]chan time.Time),
		done:    make(chan struct{}),
	}
	go l.readLoop()
	return l
}

func (l *sharedICMPListener) isClosed() bool {
	l.mu.Lock()
	c := l.closed
	l.mu.Unlock()
	return c
}

func (l *sharedICMPListener) close() {
	l.closeOnce.Do(func() {
		l.mu.Lock()
		l.closed = true
		clear(l.waiters)
		l.mu.Unlock()
		_ = l.conn.Close()
	})
}

func (l *sharedICMPListener) removeWaiter(key icmpWaiterKey) {
	l.mu.Lock()
	delete(l.waiters, key)
	l.mu.Unlock()
}

func (l *sharedICMPListener) readLoop() {
	defer close(l.done)
	rb := make([]byte, 1500)
	wantType := icmp.Type(ipv6.ICMPTypeEchoReply)
	if l.isV4 {
		wantType = ipv4.ICMPTypeEchoReply
	}

	for {
		n, _, err := l.conn.ReadFrom(rb)
		if err != nil {
			if l.isClosed() {
				return
			}
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			l.close()
			if l.onFatal != nil {
				l.onFatal(l)
			}
			return
		}
		recvAt := l.now()
		rm, err := icmp.ParseMessage(l.proto, rb[:n])
		if err != nil || rm.Type != wantType {
			continue
		}
		echo, ok := rm.Body.(*icmp.Echo)
		if !ok || len(echo.Data) != 16 {
			continue
		}
		var key icmpWaiterKey
		key.seq = echo.Seq
		copy(key.token[:], echo.Data)

		l.mu.Lock()
		ch, found := l.waiters[key]
		if found {
			delete(l.waiters, key)
		}
		l.mu.Unlock()

		if found {
			select {
			case ch <- recvAt:
			default:
			}
		}
	}
}

func (l *sharedICMPListener) roundTrip(ctx context.Context, dst net.Addr, msgType icmp.Type) (float64, error) {
	if err := ctx.Err(); err != nil {
		return -1, err
	}

	var token [16]byte
	_, _ = rand.Read(token[:])
	seq := int(atomic.AddUint32(&icmpSeq, 1) & 0xffff)

	wm := icmp.Message{
		Type: msgType,
		Code: 0,
		Body: &icmp.Echo{
			ID:   icmpEchoID,
			Seq:  seq,
			Data: token[:],
		},
	}
	wb, err := wm.Marshal(nil)
	if err != nil {
		return -1, err
	}

	key := icmpWaiterKey{seq: seq, token: token}
	ch := make(chan time.Time, 1)

	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return -1, errICMPListenerClosed
	}
	l.waiters[key] = ch
	l.mu.Unlock()
	defer l.removeWaiter(key)

	start := l.now()
	if _, err := l.conn.WriteTo(wb, dst); err != nil {
		return -1, err
	}

	select {
	case recvAt := <-ch:
		return roundMs(recvAt.Sub(start)), nil
	case <-l.done:
		return -1, errICMPListenerClosed
	case <-ctx.Done():
		return -1, ctx.Err()
	}
}

type icmpDNSKey struct {
	network string
	host    string
}

type icmpDNSEntry struct {
	addr      net.IPAddr
	expiresAt time.Time
}

type icmpDNSCache struct {
	mu         sync.Mutex
	entries    map[icmpDNSKey]icmpDNSEntry
	ttl        time.Duration
	maxEntries int
	now        func() time.Time
	lookup     func(ctx context.Context, network, host string) ([]netip.Addr, error)
}

func newICMPDNSCache(ttl time.Duration, maxEntries int, now func() time.Time) *icmpDNSCache {
	resolver := &net.Resolver{}
	return &icmpDNSCache{
		entries:    make(map[icmpDNSKey]icmpDNSEntry),
		ttl:        ttl,
		maxEntries: maxEntries,
		now:        now,
		lookup:     resolver.LookupNetIP,
	}
}

func (c *icmpDNSCache) resolve(ctx context.Context, family, host string) (net.IPAddr, bool) {
	// Fast path: IP literals bypass DNS completely.
	if addr, err := netip.ParseAddr(host); err == nil {
		switch family {
		case "ipv4":
			if addr.Is4In6() {
				addr = addr.Unmap()
			}
			if !addr.Is4() {
				return net.IPAddr{}, false
			}
		case "ipv6":
			if !addr.Is6() || addr.Is4In6() {
				return net.IPAddr{}, false
			}
		default:
			if addr.Is4In6() {
				addr = addr.Unmap()
			}
		}
		return net.IPAddr{IP: net.IP(addr.AsSlice()), Zone: addr.Zone()}, true
	}

	lookupNet := "ip"
	switch family {
	case "ipv4":
		lookupNet = "ip4"
	case "ipv6":
		lookupNet = "ip6"
	}
	key := icmpDNSKey{network: lookupNet, host: strings.ToLower(host)}

	now := c.now()
	c.mu.Lock()
	if ent, ok := c.entries[key]; ok && now.Before(ent.expiresAt) {
		c.mu.Unlock()
		return ent.addr, true
	}
	c.mu.Unlock()

	ips, err := c.lookup(ctx, lookupNet, host)
	if err != nil || len(ips) == 0 {
		return net.IPAddr{}, false
	}
	ipAddr := net.IPAddr{IP: net.IP(ips[0].AsSlice()), Zone: ips[0].Zone()}

	now = c.now()
	c.mu.Lock()
	if c.maxEntries > 0 && len(c.entries) >= c.maxEntries {
		for k, v := range c.entries {
			if !now.Before(v.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.maxEntries {
			var oldestKey icmpDNSKey
			var oldestExp time.Time
			first := true
			for k, v := range c.entries {
				if first || v.expiresAt.Before(oldestExp) {
					oldestKey = k
					oldestExp = v.expiresAt
					first = false
				}
			}
			if !first {
				delete(c.entries, oldestKey)
			}
		}
	}
	c.entries[key] = icmpDNSEntry{
		addr:      ipAddr,
		expiresAt: now.Add(c.ttl),
	}
	c.mu.Unlock()
	return ipAddr, true
}

type icmpFamilyState struct {
	isV4           bool
	discoverMu     sync.Mutex // lock order: discoverMu before mu
	mu             sync.Mutex
	mode           icmpTransportMode
	discoveredAt   time.Time
	listener       *sharedICMPListener
	fallbackLogged bool
}

type icmpManager struct {
	v4            *icmpFamilyState
	v6            *icmpFamilyState
	dns           *icmpDNSCache
	capabilityTTL time.Duration
	now           func() time.Time
	listenPacket  func(network, address string) (icmpPacketConn, error)
	pingFallback  func(ctx context.Context, ip string, timeout time.Duration) float64
	logNotice     func(format string, args ...any)
}

func newICMPManager() *icmpManager {
	nowFn := time.Now
	return &icmpManager{
		v4:            &icmpFamilyState{isV4: true},
		v6:            &icmpFamilyState{isV4: false},
		dns:           newICMPDNSCache(defaultICMPDNSTTL, defaultICMPDNSMaxEntries, nowFn),
		capabilityTTL: defaultICMPCapabilityTTL,
		now:           nowFn,
		listenPacket: func(network, address string) (icmpPacketConn, error) {
			return icmp.ListenPacket(network, address)
		},
		pingFallback: pingCommandFallback,
		logNotice:    log.Printf,
	}
}

func (m *icmpManager) close() {
	for _, fam := range []*icmpFamilyState{m.v4, m.v6} {
		fam.discoverMu.Lock()
		fam.mu.Lock()
		l := fam.listener
		fam.listener = nil
		fam.mode = icmpModeUnknown
		fam.discoveredAt = time.Time{}
		fam.mu.Unlock()
		fam.discoverMu.Unlock()
		if l != nil {
			l.close()
			<-l.done
		}
	}
}

func (m *icmpManager) familyState(isV4 bool) *icmpFamilyState {
	if isV4 {
		return m.v4
	}
	return m.v6
}

func icmpListenSpec(isV4 bool, mode icmpTransportMode) (network, listenAddr string) {
	if isV4 {
		if mode == icmpModeRaw {
			return "ip4:icmp", "0.0.0.0"
		}
		return "udp4", "0.0.0.0"
	}
	if mode == icmpModeRaw {
		return "ip6:ipv6-icmp", "::"
	}
	return "udp6", "::"
}

func icmpDstAndType(ipAddr net.IPAddr, isV4 bool, mode icmpTransportMode) (net.Addr, icmp.Type) {
	if isV4 {
		if mode == icmpModeRaw {
			return &net.IPAddr{IP: ipAddr.IP.To4()}, ipv4.ICMPTypeEcho
		}
		return &net.UDPAddr{IP: ipAddr.IP.To4()}, ipv4.ICMPTypeEcho
	}
	if mode == icmpModeRaw {
		return &net.IPAddr{IP: ipAddr.IP, Zone: ipAddr.Zone}, ipv6.ICMPTypeEchoRequest
	}
	return &net.UDPAddr{IP: ipAddr.IP, Zone: ipAddr.Zone}, ipv6.ICMPTypeEchoRequest
}

func (m *icmpManager) detachListener(fam *icmpFamilyState, target *sharedICMPListener) {
	fam.mu.Lock()
	if fam.listener == target {
		fam.listener = nil
	}
	fam.mu.Unlock()
}

func (m *icmpManager) acquireTransport(fam *icmpFamilyState) (icmpTransportMode, *sharedICMPListener) {
	now := m.now()

	// Fast path: cached mode within TTL and active listener (or ping fallback).
	fam.mu.Lock()
	if fam.mode != icmpModeUnknown && now.Sub(fam.discoveredAt) < m.capabilityTTL {
		if fam.mode == icmpModePing {
			fam.mu.Unlock()
			return icmpModePing, nil
		}
		if fam.listener != nil && !fam.listener.isClosed() {
			mode, l := fam.mode, fam.listener
			fam.mu.Unlock()
			return mode, l
		}
	}
	fam.mu.Unlock()

	fam.discoverMu.Lock()
	defer fam.discoverMu.Unlock()

	now = m.now()
	fam.mu.Lock()
	curMode := fam.mode
	curDiscovered := fam.discoveredAt
	curListener := fam.listener
	fam.mu.Unlock()

	withinTTL := curMode != icmpModeUnknown && now.Sub(curDiscovered) < m.capabilityTTL
	if withinTTL {
		if curMode == icmpModePing {
			return icmpModePing, nil
		}
		if curListener != nil && !curListener.isClosed() {
			return curMode, curListener
		}
		// Reopen listener for known mode within TTL.
		netName, listenAddr := icmpListenSpec(fam.isV4, curMode)
		conn, err := m.listenPacket(netName, listenAddr)
		if err == nil {
			newL := newSharedICMPListener(conn, fam.isV4, curMode, m.now, func(dead *sharedICMPListener) {
				m.detachListener(fam, dead)
			})
			fam.mu.Lock()
			oldL := fam.listener
			fam.listener = newL
			fam.mu.Unlock()
			if oldL != nil {
				oldL.close()
			}
			return curMode, newL
		}
		if !isPermissionOrSocketErr(err) {
			return curMode, nil
		}
		// Permission/socket error on reopen -> fall through to full re-discovery.
	}

	return m.discoverLocked(fam, icmpModeUDP)
}

func (m *icmpManager) stepDownTransport(fam *icmpFamilyState, failed *sharedICMPListener, failedMode icmpTransportMode) {
	fam.discoverMu.Lock()
	defer fam.discoverMu.Unlock()

	fam.mu.Lock()
	same := fam.listener == failed && fam.mode == failedMode
	fam.mu.Unlock()
	if !same {
		return
	}

	switch failedMode {
	case icmpModeUDP:
		_, _ = m.discoverLocked(fam, icmpModeRaw)
	default:
		_, _ = m.discoverLocked(fam, icmpModePing)
	}
}

func (m *icmpManager) discoverLocked(fam *icmpFamilyState, startMode icmpTransportMode) (icmpTransportMode, *sharedICMPListener) {
	now := m.now()
	candidates := []icmpTransportMode{icmpModeUDP, icmpModeRaw}
	if startMode == icmpModeRaw {
		candidates = []icmpTransportMode{icmpModeRaw}
	} else if startMode == icmpModePing {
		candidates = nil
	}

	for _, mode := range candidates {
		netName, listenAddr := icmpListenSpec(fam.isV4, mode)
		conn, err := m.listenPacket(netName, listenAddr)
		if err != nil {
			continue
		}
		newL := newSharedICMPListener(conn, fam.isV4, mode, m.now, func(dead *sharedICMPListener) {
			m.detachListener(fam, dead)
		})
		fam.mu.Lock()
		oldL := fam.listener
		fam.mode = mode
		fam.discoveredAt = now
		fam.listener = newL
		fam.fallbackLogged = false
		fam.mu.Unlock()
		if oldL != nil {
			oldL.close()
		}
		return mode, newL
	}

	fam.mu.Lock()
	oldL := fam.listener
	fam.mode = icmpModePing
	fam.discoveredAt = now
	fam.listener = nil
	shouldLog := !fam.fallbackLogged
	fam.fallbackLogged = true
	fam.mu.Unlock()
	if oldL != nil {
		oldL.close()
	}
	if shouldLog && m.logNotice != nil {
		famName := "IPv6"
		if fam.isV4 {
			famName = "IPv4"
		}
		m.logNotice("probe: ICMP %s sockets unavailable, using system ping fallback", famName)
	}
	return icmpModePing, nil
}

func (m *icmpManager) run(ctx context.Context, target, family string, timeout time.Duration) float64 {
	host := extractHost(target)
	if host == "" {
		return -1
	}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if dctx.Err() != nil {
		return -1
	}

	ipAddr, ok := m.dns.resolve(dctx, family, host)
	if !ok {
		return -1
	}
	isV4 := ipAddr.IP.To4() != nil
	fam := m.familyState(isV4)

	for attempt := 0; attempt < 3; attempt++ {
		if dctx.Err() != nil {
			return -1
		}
		mode, listener := m.acquireTransport(fam)
		if mode == icmpModePing {
			return m.pingFallback(ctx, ipAddr.IP.String(), timeout)
		}
		if listener == nil {
			return -1
		}
		dst, msgType := icmpDstAndType(ipAddr, isV4, mode)
		lat, err := listener.roundTrip(dctx, dst, msgType)
		if err == nil {
			return lat
		}
		if dctx.Err() != nil {
			return -1
		}
		if isPermissionOrSocketErr(err) {
			m.stepDownTransport(fam, listener, mode)
			continue
		}
		if errors.Is(err, errICMPListenerClosed) {
			m.detachListener(fam, listener)
			continue
		}
		return -1
	}
	return -1
}

func runICMP(ctx context.Context, target, family string, timeout time.Duration) float64 {
	return defaultICMPManager.run(ctx, target, family, timeout)
}

func isPermissionOrSocketErr(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return os.IsPermission(err) ||
		strings.Contains(msg, "permission") ||
		strings.Contains(msg, "operation not permitted") ||
		strings.Contains(msg, "access is denied") ||
		strings.Contains(msg, "socket") ||
		strings.Contains(msg, "protocol not supported")
}

func pingCommandFallback(ctx context.Context, ip string, timeout time.Duration) float64 {
	ctx, cancel := context.WithTimeout(ctx, timeout+500*time.Millisecond)
	defer cancel()

	var args []string
	switch runtime.GOOS {
	case "windows":
		ms := int(timeout.Milliseconds())
		if ms < 500 {
			ms = 500
		}
		args = []string{"-n", "1", "-w", strconv.Itoa(ms), ip}
	case "darwin":
		ms := int(timeout.Milliseconds())
		if ms < 500 {
			ms = 500
		}
		args = []string{"-c", "1", "-W", strconv.Itoa(ms), ip}
	default: // linux & BSD
		sec := int(math.Ceil(timeout.Seconds()))
		if sec < 1 {
			sec = 1
		}
		args = []string{"-c", "1", "-W", strconv.Itoa(sec), ip}
	}

	start := time.Now()
	out, err := exec.CommandContext(ctx, "ping", args...).CombinedOutput()
	if err != nil {
		return -1
	}
	elapsed := roundMs(time.Since(start))
	if m := pingTimeRe.FindSubmatch(out); len(m) == 2 {
		if v, err := strconv.ParseFloat(string(m[1]), 64); err == nil && v >= 0 {
			if v < 0.1 {
				return 0.1
			}
			return math.Round(v*10) / 10
		}
	}
	return elapsed
}

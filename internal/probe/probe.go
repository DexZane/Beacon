package probe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math"
	"net"
	"net/http"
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

var (
	icmpSeq    uint32
	icmpEchoID = os.Getpid() & 0xffff
	pingTimeRe = regexp.MustCompile(`(?i)time[=<]\s*([0-9]+(?:\.[0-9]+)?)\s*ms`)

	icmpReadBufPool = sync.Pool{
		New: func() any {
			buf := make([]byte, 1500)
			return &buf
		},
	}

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

func runICMP(ctx context.Context, target, family string, timeout time.Duration) float64 {
	host := extractHost(target)
	if host == "" {
		return -1
	}
	resolver := net.Resolver{}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	lookupNet := "ip"
	switch family {
	case "ipv4":
		lookupNet = "ip4"
	case "ipv6":
		lookupNet = "ip6"
	}
	ips, err := resolver.LookupNetIP(dctx, lookupNet, host)
	if err != nil || len(ips) == 0 {
		return -1
	}
	ipAddr := net.IPAddr{IP: net.IP(ips[0].AsSlice()), Zone: ips[0].Zone()}

	// 1. 优先尝试非特权 UDP-ICMP Socket（macOS 与开启 ping_group_range 的 Linux 无需 root）
	if lat, ok := pingSocket(dctx, ipAddr, false, timeout); ok {
		return lat
	}
	if dctx.Err() != nil {
		return -1
	}
	// 2. 降级尝试特权 Raw ICMP Socket（root / CAP_NET_RAW / Windows 管理员）
	if lat, ok := pingSocket(dctx, ipAddr, true, timeout); ok {
		return lat
	}
	if dctx.Err() != nil {
		return -1
	}
	// 3. 若当前进程无 ICMP Socket 权限，降级调用系统 setuid ping 命令解析真实 ICMP RTT
	return pingCommandFallback(ctx, ipAddr.IP.String(), timeout)
}

func pingSocket(ctx context.Context, ipAddr net.IPAddr, privileged bool, timeout time.Duration) (float64, bool) {
	if ctx.Err() != nil {
		return -1, true
	}
	isV4 := ipAddr.IP.To4() != nil
	var (
		network string
		listen  string
		dst     net.Addr
		proto   int
		msgType icmp.Type
	)
	if isV4 {
		proto = 1 // ICMPv4
		msgType = ipv4.ICMPTypeEcho
		listen = "0.0.0.0"
		if privileged {
			network = "ip4:icmp"
			dst = &net.IPAddr{IP: ipAddr.IP.To4()}
		} else {
			network = "udp4"
			dst = &net.UDPAddr{IP: ipAddr.IP.To4()}
		}
	} else {
		proto = 58 // ICMPv6
		msgType = ipv6.ICMPTypeEchoRequest
		listen = "::"
		if privileged {
			network = "ip6:ipv6-icmp"
			dst = &net.IPAddr{IP: ipAddr.IP, Zone: ipAddr.Zone}
		} else {
			network = "udp6"
			dst = &net.UDPAddr{IP: ipAddr.IP, Zone: ipAddr.Zone}
		}
	}

	conn, err := icmp.ListenPacket(network, listen)
	if err != nil {
		return -1, false
	}
	defer conn.Close()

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
		return -1, false
	}

	deadline := time.Now().Add(timeout)
	_ = conn.SetDeadline(deadline)
	stopCancel := context.AfterFunc(ctx, func() {
		_ = conn.SetDeadline(time.Now())
	})
	defer stopCancel()
	start := time.Now()
	if _, err := conn.WriteTo(wb, dst); err != nil {
		// 若因权限不足导致发送被拒，返回 ok=false 触发下一级回退
		if isPermissionOrSocketErr(err) {
			return -1, false
		}
		return -1, true
	}

	bufPtr := icmpReadBufPool.Get().(*[]byte)
	defer icmpReadBufPool.Put(bufPtr)
	rb := *bufPtr
	for {
		n, _, err := conn.ReadFrom(rb)
		if err != nil {
			return -1, true
		}
		rm, err := icmp.ParseMessage(proto, rb[:n])
		if err != nil {
			continue
		}
		switch rm.Type {
		case ipv4.ICMPTypeEchoReply, ipv6.ICMPTypeEchoReply:
			echo, ok := rm.Body.(*icmp.Echo)
			if !ok {
				continue
			}
			// 通过随机 payload token 精确匹配本次请求（兼容 udp4 内核重写 Echo ID 的行为）
			if echo.Seq == seq && bytes.Equal(echo.Data, token[:]) {
				return roundMs(time.Since(start)), true
			}
		}
	}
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

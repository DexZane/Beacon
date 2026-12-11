package probe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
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

	httpProbeAuto = newHTTPProbeClient("auto")
	httpProbeV4   = newHTTPProbeClient("ipv4")
	httpProbeV6   = newHTTPProbeClient("ipv6")
)

func newHTTPProbeClient(family string) *http.Client {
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
	return &http.Client{Transport: tr}
}

func httpProbeClient(family string) *http.Client {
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

// Run 执行单次网络拨测（支持 http / tcp / icmp / tls / dns / ws），返回毫秒级延迟；超时或失败返回 -1。
func Run(p protocol.AgentProbeSpec) float64 {
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	family := normalizeIPFamily(p.IPFamily)

	switch strings.ToLower(strings.TrimSpace(p.Kind)) {
	case "http":
		return runHTTP(p.Target, family, timeout)
	case "icmp":
		return runICMP(p.Target, family, timeout)
	case "tls":
		return runTLS(p.Target, family, timeout)
	case "dns":
		return runDNS(p.Target, family, timeout)
	case "ws":
		return runWS(p.Target, family, timeout)
	default: // "tcp"
		return runTCP(p.Target, family, timeout)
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

func runHTTP(target, family string, timeout time.Duration) float64 {
	reqURL, expectStatus, expectBody := parseHTTPTarget(target)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return -1
	}
	start := time.Now()
	resp, err := httpProbeClient(family).Do(req)
	if err != nil {
		return -1
	}
	defer resp.Body.Close()
	if !matchHTTPStatus(resp.StatusCode, expectStatus) {
		return -1
	}
	if expectBody != "" {
		bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		if err != nil || !bytes.Contains(bodyBytes, []byte(expectBody)) {
			return -1
		}
	}
	return roundMs(time.Since(start))
}

func runTLS(target, family string, timeout time.Duration) float64 {
	host, addr, ok := ParseHostPortFromURL(target)
	if !ok {
		return -1
	}
	dialer := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: timeout},
		Config: &tls.Config{
			ServerName: host,
			MinVersion: tls.VersionTLS12,
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	start := time.Now()
	conn, err := dialer.DialContext(ctx, tcpNetwork(family), addr)
	if err != nil {
		return -1
	}
	_ = conn.Close()
	return roundMs(time.Since(start))
}

func runDNS(target, family string, timeout time.Duration) float64 {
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
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	start := time.Now()
	ips, err := resolver.LookupNetIP(ctx, lookupNet, domain)
	if err != nil || len(ips) == 0 {
		return -1
	}
	return roundMs(time.Since(start))
}

func runWS(target, family string, timeout time.Duration) float64 {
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
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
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

func runTCP(target, family string, timeout time.Duration) float64 {
	target = strings.TrimSpace(target)
	if _, _, err := net.SplitHostPort(target); err != nil {
		target = net.JoinHostPort(strings.Trim(target, "[]"), "80")
	}
	start := time.Now()
	c, err := net.DialTimeout(tcpNetwork(family), target, timeout)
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

func runICMP(target, family string, timeout time.Duration) float64 {
	host := extractHost(target)
	if host == "" {
		return -1
	}
	resolver := net.Resolver{}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	lookupNet := "ip"
	switch family {
	case "ipv4":
		lookupNet = "ip4"
	case "ipv6":
		lookupNet = "ip6"
	}
	ips, err := resolver.LookupNetIP(ctx, lookupNet, host)
	if err != nil || len(ips) == 0 {
		return -1
	}
	ipAddr := net.IPAddr{IP: net.IP(ips[0].AsSlice()), Zone: ips[0].Zone()}

	// 1. 优先尝试非特权 UDP-ICMP Socket（macOS 与开启 ping_group_range 的 Linux 无需 root）
	if lat, ok := pingSocket(ipAddr, false, timeout); ok {
		return lat
	}
	// 2. 降级尝试特权 Raw ICMP Socket（root / CAP_NET_RAW / Windows 管理员）
	if lat, ok := pingSocket(ipAddr, true, timeout); ok {
		return lat
	}
	// 3. 若当前进程无 ICMP Socket 权限，降级调用系统 setuid ping 命令解析真实 ICMP RTT
	return pingCommandFallback(ipAddr.IP.String(), timeout)
}

func pingSocket(ipAddr net.IPAddr, privileged bool, timeout time.Duration) (float64, bool) {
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

func pingCommandFallback(ip string, timeout time.Duration) float64 {
	ctx, cancel := context.WithTimeout(context.Background(), timeout+500*time.Millisecond)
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

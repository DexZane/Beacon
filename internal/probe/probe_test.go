package probe

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"

	"beacon/internal/protocol"
)

func TestHTTPAndTCPProbes(t *testing.T) {
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer httpSrv.Close()

	latHTTP := Run(protocol.AgentProbeSpec{
		ID:        "p-http",
		Kind:      "http",
		Target:    httpSrv.URL,
		TimeoutMs: 2000,
	})
	if latHTTP <= 0 {
		t.Fatalf("expected positive HTTP probe latency, got %v", latHTTP)
	}

	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer errSrv.Close()

	if lat := Run(protocol.AgentProbeSpec{
		ID:        "p-http-500",
		Kind:      "http",
		Target:    errSrv.URL,
		TimeoutMs: 2000,
	}); lat != -1 {
		t.Fatalf("expected -1 for HTTP 500, got %v", lat)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("tcp listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	latTCP := Run(protocol.AgentProbeSpec{
		ID:        "p-tcp",
		Kind:      "tcp",
		Target:    ln.Addr().String(),
		TimeoutMs: 2000,
	})
	if latTCP <= 0 {
		t.Fatalf("expected positive TCP probe latency, got %v", latTCP)
	}
}

func TestExtractHostAndHelpers(t *testing.T) {
	cases := map[string]string{
		"https://example.com:8443/path": "example.com",
		"http://1.1.1.1/health":         "1.1.1.1",
		"[2001:db8::1]:443":             "2001:db8::1",
		"[2001:db8::1]":                 "2001:db8::1",
		" 8.8.8.8 ":                     "8.8.8.8",
	}
	for in, want := range cases {
		if got := extractHost(in); got != want {
			t.Errorf("extractHost(%q) = %q, want %q", in, got, want)
		}
	}

	if got := roundMs(10 * time.Microsecond); got != 0.1 {
		t.Fatalf("roundMs(10us) = %v, want 0.1", got)
	}
	if got := roundMs(12340 * time.Microsecond); got != 12.3 {
		t.Fatalf("roundMs(12.34ms) = %v, want 12.3", got)
	}
	if !isPermissionOrSocketErr(errors.New("operation not permitted")) {
		t.Fatalf("expected permission error to be detected")
	}
	if isPermissionOrSocketErr(errors.New("i/o timeout")) {
		t.Fatalf("timeout should not be treated as permission error")
	}
}

type countingListener struct {
	net.Listener
	accepts atomic.Int32
}

func (l *countingListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err == nil {
		l.accepts.Add(1)
	}
	return c, err
}

func TestRunHTTPAndTLSSingleHandshakeCertExtraction(t *testing.T) {
	// 1. HTTPS probe via RunContext extracts CertInfo in a single handshake.
	rawHTTPLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	httpLn := &countingListener{Listener: rawHTTPLn}
	httpsSrv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	httpsSrv.Listener = httpLn
	httpsSrv.StartTLS()
	defer httpsSrv.Close()

	roots := x509.NewCertPool()
	roots.AddCert(httpsSrv.Certificate())
	prevRoots := testRootCAs.Swap(roots)
	t.Cleanup(func() { testRootCAs.Store(prevRoots) })

	httpRes := RunContext(context.Background(), protocol.AgentProbeSpec{
		ID:        "p-https",
		Kind:      "http",
		Target:    httpsSrv.URL,
		TimeoutMs: 2000,
	})
	if httpRes.LatencyMs <= 0 {
		t.Fatalf("expected positive HTTPS latency, got %v", httpRes.LatencyMs)
	}
	if httpRes.CertInfo == nil || !httpRes.CertInfo.Valid || httpRes.CertInfo.Error != "" {
		t.Fatalf("expected valid CertInfo from HTTPS handshake, got %+v", httpRes.CertInfo)
	}
	wantDays := CertInfoFromX509(httpsSrv.Certificate(), time.Now()).DaysLeft
	if httpRes.CertInfo.DaysLeft != wantDays {
		t.Fatalf("HTTPS CertInfo.DaysLeft = %d, want %d", httpRes.CertInfo.DaysLeft, wantDays)
	}
	if got := httpLn.accepts.Load(); got != 1 {
		t.Fatalf("expected exactly 1 TLS handshake dial for runHTTP, got %d", got)
	}

	// 2. TLS probe via RunContext extracts CertInfo in a single handshake.
	rawTLSLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("tls listen: %v", err)
	}
	tlsCounter := &countingListener{Listener: rawTLSLn}
	tlsLn := tls.NewListener(tlsCounter, &tls.Config{
		Certificates: httpsSrv.TLS.Certificates,
		MinVersion:   tls.VersionTLS12,
	})
	defer tlsLn.Close()

	go func() {
		for {
			c, err := tlsLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				if tc, ok := conn.(*tls.Conn); ok {
					_ = tc.Handshake()
				}
			}(c)
		}
	}()

	tlsRes := RunContext(context.Background(), protocol.AgentProbeSpec{
		ID:        "p-tls",
		Kind:      "tls",
		Target:    rawTLSLn.Addr().String(),
		TimeoutMs: 2000,
	})
	if tlsRes.LatencyMs <= 0 {
		t.Fatalf("expected positive TLS latency, got %v", tlsRes.LatencyMs)
	}
	if tlsRes.CertInfo == nil || !tlsRes.CertInfo.Valid || tlsRes.CertInfo.Error != "" {
		t.Fatalf("expected valid CertInfo from TLS handshake, got %+v", tlsRes.CertInfo)
	}
	if tlsRes.CertInfo.DaysLeft != wantDays {
		t.Fatalf("TLS CertInfo.DaysLeft = %d, want %d", tlsRes.CertInfo.DaysLeft, wantDays)
	}
	if got := tlsCounter.accepts.Load(); got != 1 {
		t.Fatalf("expected exactly 1 TLS handshake dial for runTLS, got %d", got)
	}
}

func TestRunContextCancellation(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			// Hold connection open without responding.
			go func(conn net.Conn) {
				time.Sleep(5 * time.Second)
				_ = conn.Close()
			}(c)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()

	start := time.Now()
	res := RunContext(ctx, protocol.AgentProbeSpec{
		ID:        "p-cancel",
		Kind:      "http",
		Target:    "https://" + ln.Addr().String(),
		TimeoutMs: 5000,
	})
	elapsed := time.Since(start)

	if res.LatencyMs != -1 {
		t.Fatalf("expected -1 on cancelled probe, got %v", res.LatencyMs)
	}
	if elapsed > time.Second {
		t.Fatalf("expected prompt cancellation, took %v", elapsed)
	}
}

type mockICMPPacketConn struct {
	proto       int
	isV4        bool
	replyDelay  time.Duration
	writeErrFn  func() error
	readErrCh   chan error
	recvCh      chan []byte
	closedCh    chan struct{}
	closeOnce   sync.Once
	writeCount  atomic.Int32
	dropReplies atomic.Bool
}

func newMockICMPPacketConn(isV4 bool) *mockICMPPacketConn {
	proto := 58
	if isV4 {
		proto = 1
	}
	return &mockICMPPacketConn{
		proto:     proto,
		isV4:      isV4,
		readErrCh: make(chan error, 1),
		recvCh:    make(chan []byte, 256),
		closedCh:  make(chan struct{}),
	}
}

func (c *mockICMPPacketConn) ReadFrom(b []byte) (int, net.Addr, error) {
	select {
	case <-c.closedCh:
		return 0, nil, net.ErrClosed
	case err := <-c.readErrCh:
		return 0, nil, err
	case pkt := <-c.recvCh:
		n := copy(b, pkt)
		return n, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)}, nil
	}
}

func (c *mockICMPPacketConn) WriteTo(b []byte, dst net.Addr) (int, error) {
	c.writeCount.Add(1)
	if c.writeErrFn != nil {
		if err := c.writeErrFn(); err != nil {
			return 0, err
		}
	}
	if c.dropReplies.Load() {
		return len(b), nil
	}
	rm, err := icmp.ParseMessage(c.proto, b)
	if err != nil {
		return 0, err
	}
	echo, ok := rm.Body.(*icmp.Echo)
	if !ok {
		return len(b), nil
	}
	replyType := icmp.Type(ipv6.ICMPTypeEchoReply)
	if c.isV4 {
		replyType = ipv4.ICMPTypeEchoReply
	}
	reply := icmp.Message{
		Type: replyType,
		Code: 0,
		Body: &icmp.Echo{
			ID:   echo.ID,
			Seq:  echo.Seq,
			Data: append([]byte(nil), echo.Data...),
		},
	}
	rb, err := reply.Marshal(nil)
	if err != nil {
		return 0, err
	}
	sendReply := func() {
		select {
		case c.recvCh <- rb:
		case <-c.closedCh:
		}
	}
	if c.replyDelay > 0 {
		go func() {
			timer := time.NewTimer(c.replyDelay)
			defer timer.Stop()
			select {
			case <-timer.C:
				sendReply()
			case <-c.closedCh:
			}
		}()
	} else {
		sendReply()
	}
	return len(b), nil
}

func (c *mockICMPPacketConn) Close() error {
	c.closeOnce.Do(func() {
		close(c.closedCh)
	})
	return nil
}

func TestICMPCapabilityCachingAndSingleFallbackNotice(t *testing.T) {
	now := time.Now()
	var (
		mu          sync.Mutex
		listenCalls = map[string]int{}
		pingCalls   atomic.Int32
		notices     []string
	)

	mgr := newICMPManager()
	t.Cleanup(mgr.close)
	mgr.capabilityTTL = 5 * time.Minute
	mgr.now = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	mgr.listenPacket = func(network, address string) (icmpPacketConn, error) {
		mu.Lock()
		listenCalls[network]++
		mu.Unlock()
		return nil, errors.New("operation not permitted")
	}
	mgr.pingFallback = func(ctx context.Context, ip string, timeout time.Duration) float64 {
		pingCalls.Add(1)
		return 1.2
	}
	mgr.logNotice = func(format string, args ...any) {
		mu.Lock()
		notices = append(notices, fmt.Sprintf(format, args...))
		mu.Unlock()
	}

	// Run 5 IPv4 probes and 5 IPv6 probes within TTL.
	for i := 0; i < 5; i++ {
		if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat != 1.2 {
			t.Fatalf("v4 probe %d = %v, want 1.2", i, lat)
		}
		if lat := mgr.run(context.Background(), "2001:db8::1", "ipv6", time.Second); lat != 1.2 {
			t.Fatalf("v6 probe %d = %v, want 1.2", i, lat)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if listenCalls["udp4"] != 1 || listenCalls["ip4:icmp"] != 1 {
		t.Fatalf("expected exactly 1 IPv4 capability discovery (udp4+ip4:icmp), got %+v", listenCalls)
	}
	if listenCalls["udp6"] != 1 || listenCalls["ip6:ipv6-icmp"] != 1 {
		t.Fatalf("expected exactly 1 IPv6 capability discovery (udp6+ip6:ipv6-icmp), got %+v", listenCalls)
	}
	if pingCalls.Load() != 10 {
		t.Fatalf("expected 10 ping fallback calls, got %d", pingCalls.Load())
	}
	if len(notices) != 2 {
		t.Fatalf("expected exactly 2 fallback log notices (one per IP family), got %d: %v", len(notices), notices)
	}
}

func TestICMPCapabilityTTLExpiryAndPermissionRediscovery(t *testing.T) {
	var (
		mu             sync.Mutex
		now            = time.Now()
		udpAllowed     = false
		rawAllowed     = false
		udpWriteDenied = false
		listenCalls    = map[string]int{}
		pingCalls      atomic.Int32
	)

	mgr := newICMPManager()
	t.Cleanup(mgr.close)
	mgr.capabilityTTL = 10 * time.Second
	mgr.now = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	mgr.listenPacket = func(network, address string) (icmpPacketConn, error) {
		mu.Lock()
		listenCalls[network]++
		allowUDP := udpAllowed
		allowRaw := rawAllowed
		denyWrite := udpWriteDenied
		mu.Unlock()

		switch network {
		case "udp4":
			if !allowUDP {
				return nil, errors.New("permission denied")
			}
			c := newMockICMPPacketConn(true)
			if denyWrite {
				c.writeErrFn = func() error { return errors.New("operation not permitted") }
			}
			return c, nil
		case "ip4:icmp":
			if !allowRaw {
				return nil, errors.New("permission denied")
			}
			return newMockICMPPacketConn(true), nil
		default:
			return nil, errors.New("permission denied")
		}
	}
	mgr.pingFallback = func(ctx context.Context, ip string, timeout time.Duration) float64 {
		pingCalls.Add(1)
		return 2.5
	}
	mgr.logNotice = func(string, ...any) {}

	// 1. Initially both sockets fail -> ping fallback cached.
	if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat != 2.5 {
		t.Fatalf("initial probe = %v, want 2.5", lat)
	}

	// 2. Advance past TTL and enable udp4 -> re-discovers and upgrades to UDP socket!
	mu.Lock()
	udpAllowed = true
	now = now.Add(15 * time.Second)
	mu.Unlock()

	if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat <= 0 || lat == 2.5 {
		t.Fatalf("expected UDP socket probe after TTL expiry, got %v", lat)
	}
	if mgr.v4.mode != icmpModeUDP {
		t.Fatalf("expected cached mode icmpModeUDP, got %v", mgr.v4.mode)
	}

	// 3. Simulate WriteTo permission error on UDP -> must step down to raw socket immediately!
	mu.Lock()
	udpWriteDenied = true
	rawAllowed = true
	now = now.Add(15 * time.Second) // trigger fresh UDP listener whose WriteTo fails
	mu.Unlock()

	if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat <= 0 || lat == 2.5 {
		t.Fatalf("expected step-down to raw ICMP socket, got %v", lat)
	}
	if mgr.v4.mode != icmpModeRaw {
		t.Fatalf("expected cached mode icmpModeRaw after UDP WriteTo permission error, got %v", mgr.v4.mode)
	}
}

func TestICMPDNSCacheAndIPLiteralBypass(t *testing.T) {
	var (
		mu          sync.Mutex
		now         = time.Now()
		lookupCalls atomic.Int32
	)
	cache := newICMPDNSCache(30*time.Second, 2, func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	})
	cache.lookup = func(ctx context.Context, network, host string) ([]netip.Addr, error) {
		lookupCalls.Add(1)
		switch host {
		case "a.example":
			return []netip.Addr{netip.MustParseAddr("192.0.2.1")}, nil
		case "b.example":
			return []netip.Addr{netip.MustParseAddr("192.0.2.2")}, nil
		case "c.example":
			return []netip.Addr{netip.MustParseAddr("192.0.2.3")}, nil
		default:
			return nil, errors.New("not found")
		}
	}

	// 1. IP literals bypass DNS completely.
	if addr, ok := cache.resolve(context.Background(), "ipv4", "1.1.1.1"); !ok || addr.IP.String() != "1.1.1.1" {
		t.Fatalf("expected IPv4 literal fast path, got ok=%v addr=%v", ok, addr)
	}
	if addr, ok := cache.resolve(context.Background(), "ipv6", "2001:db8::1"); !ok || addr.IP.String() != "2001:db8::1" {
		t.Fatalf("expected IPv6 literal fast path, got ok=%v addr=%v", ok, addr)
	}
	if _, ok := cache.resolve(context.Background(), "ipv6", "1.1.1.1"); ok {
		t.Fatalf("expected IPv4 literal to fail under ipv6 family")
	}
	if _, ok := cache.resolve(context.Background(), "ipv4", "2001:db8::1"); ok {
		t.Fatalf("expected IPv6 literal to fail under ipv4 family")
	}
	if lookupCalls.Load() != 0 {
		t.Fatalf("expected 0 DNS lookups for IP literals, got %d", lookupCalls.Load())
	}

	// 2. Hostname lookup is cached within TTL.
	if addr, ok := cache.resolve(context.Background(), "ipv4", "a.example"); !ok || addr.IP.String() != "192.0.2.1" {
		t.Fatalf("resolve a.example failed: ok=%v addr=%v", ok, addr)
	}
	if addr, ok := cache.resolve(context.Background(), "ipv4", "A.EXAMPLE"); !ok || addr.IP.String() != "192.0.2.1" {
		t.Fatalf("cached resolve A.EXAMPLE failed: ok=%v addr=%v", ok, addr)
	}
	if lookupCalls.Load() != 1 {
		t.Fatalf("expected 1 DNS lookup within TTL, got %d", lookupCalls.Load())
	}

	// 3. TTL expiration triggers fresh lookup.
	mu.Lock()
	now = now.Add(31 * time.Second)
	mu.Unlock()
	if _, ok := cache.resolve(context.Background(), "ipv4", "a.example"); !ok {
		t.Fatalf("resolve after TTL failed")
	}
	if lookupCalls.Load() != 2 {
		t.Fatalf("expected 2 DNS lookups after TTL expiry, got %d", lookupCalls.Load())
	}

	// 4. Bounded cache size (maxEntries=2) evicts oldest when inserting 3rd entry.
	_, _ = cache.resolve(context.Background(), "ipv4", "b.example")
	_, _ = cache.resolve(context.Background(), "ipv4", "c.example")
	cache.mu.Lock()
	size := len(cache.entries)
	cache.mu.Unlock()
	if size > 2 {
		t.Fatalf("expected DNS cache bounded to maxEntries=2, got %d", size)
	}
}

func TestICMPSharedListenerMultiplexingCancellationAndReopen(t *testing.T) {
	var (
		mu          sync.Mutex
		listenCalls int
		activeConn  *mockICMPPacketConn
	)

	mgr := newICMPManager()
	t.Cleanup(mgr.close)
	mgr.listenPacket = func(network, address string) (icmpPacketConn, error) {
		mu.Lock()
		defer mu.Unlock()
		listenCalls++
		c := newMockICMPPacketConn(true)
		c.replyDelay = 2 * time.Millisecond
		activeConn = c
		return c, nil
	}
	mgr.logNotice = func(string, ...any) {}

	// 1. 16 concurrent probes multiplex over 1 shared listener.
	const workers = 16
	var wg sync.WaitGroup
	errs := make(chan string, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", 2*time.Second)
			if lat <= 0 {
				errs <- fmt.Sprintf("worker %d got latency %v", id, lat)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatal(msg)
	}

	mu.Lock()
	if listenCalls != 1 {
		mu.Unlock()
		t.Fatalf("expected 1 shared listener open for %d concurrent probes, got %d", workers, listenCalls)
	}
	conn1 := activeConn
	mu.Unlock()

	// 2. Context cancellation releases waiter promptly without tearing down listener.
	conn1.dropReplies.Store(true)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	start := time.Now()
	if lat := mgr.run(ctx, "1.1.1.1", "ipv4", 2*time.Second); lat != -1 {
		t.Fatalf("expected -1 on cancelled ICMP probe, got %v", lat)
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("expected prompt ICMP cancellation, took %v", elapsed)
	}
	conn1.dropReplies.Store(false)

	mgr.v4.mu.Lock()
	l1 := mgr.v4.listener
	mgr.v4.mu.Unlock()
	if l1 == nil {
		t.Fatalf("expected shared listener to remain active after probe cancellation")
	}
	l1.mu.Lock()
	remainingWaiters := len(l1.waiters)
	l1.mu.Unlock()
	if remainingWaiters != 0 {
		t.Fatalf("expected 0 leaked waiters after cancellation, got %d", remainingWaiters)
	}

	// 3. Fatal read error tears down listener and next probe reopens cleanly.
	conn1.readErrCh <- errors.New("network interface reset")
	<-l1.done

	if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", 2*time.Second); lat <= 0 {
		t.Fatalf("expected probe to succeed after listener reopen, got %v", lat)
	}
	mu.Lock()
	gotOpens := listenCalls
	mu.Unlock()
	if gotOpens != 2 {
		t.Fatalf("expected listener to reopen after fatal error (2 opens total), got %d", gotOpens)
	}
}

func BenchmarkICMPSharedListener(b *testing.B) {
	mgr := newICMPManager()
	b.Cleanup(mgr.close)
	mgr.listenPacket = func(network, address string) (icmpPacketConn, error) {
		return newMockICMPPacketConn(true), nil
	}
	mgr.logNotice = func(string, ...any) {}

	// Warm up shared listener.
	if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat <= 0 {
		b.Fatalf("warmup failed: %v", lat)
	}

	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat <= 0 {
				b.Fatalf("probe failed: %v", lat)
			}
		}
	})
}

func BenchmarkICMPCachedFallback(b *testing.B) {
	mgr := newICMPManager()
	b.Cleanup(mgr.close)
	mgr.listenPacket = func(network, address string) (icmpPacketConn, error) {
		return nil, errors.New("operation not permitted")
	}
	mgr.pingFallback = func(ctx context.Context, ip string, timeout time.Duration) float64 {
		return 1.0
	}
	mgr.logNotice = func(string, ...any) {}

	// Warm up capability cache.
	_ = mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second)

	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			if lat := mgr.run(context.Background(), "1.1.1.1", "ipv4", time.Second); lat <= 0 {
				b.Fatalf("probe failed: %v", lat)
			}
		}
	})
}

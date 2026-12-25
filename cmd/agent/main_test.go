package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/protocol"
	"beacon/internal/version"
)

func TestNormalizeArgs(t *testing.T) {
	in := []string{"./beacon-agent", "enroll", "--server", "https://obs.example.com", "--group", "prod"}
	want := []string{"./beacon-agent", "--server", "https://obs.example.com", "--group", "prod"}
	if got := normalizeArgs(in); !reflect.DeepEqual(got, want) {
		t.Fatalf("normalizeArgs() = %v, want %v", got, want)
	}

	ver := []string{"./beacon-agent", "version"}
	wantVer := []string{"./beacon-agent", "-version"}
	if got := normalizeArgs(ver); !reflect.DeepEqual(got, wantVer) {
		t.Fatalf("normalizeArgs(version) = %v, want %v", got, wantVer)
	}

	direct := []string{"./beacon-agent", "-server", "http://localhost:8080"}
	if got := normalizeArgs(direct); !reflect.DeepEqual(got, direct) {
		t.Fatalf("normalizeArgs(direct) = %v, want %v", got, direct)
	}
}

func TestToAgentWSURL(t *testing.T) {
	u, err := toAgentWSURL("https://beacon.example.com/")
	if err != nil || u != "wss://beacon.example.com/ws/agent" {
		t.Fatalf("got (%q, %v), want wss://beacon.example.com/ws/agent", u, err)
	}
	u2, err := toAgentWSURL("http://127.0.0.1:8080")
	if err != nil || u2 != "ws://127.0.0.1:8080/ws/agent" {
		t.Fatalf("got (%q, %v), want ws://127.0.0.1:8080/ws/agent", u2, err)
	}
}

func TestSplitCSV(t *testing.T) {
	got := splitCSV(" eth0, ens* , , docker0 ")
	want := []string{"eth0", "ens*", "docker0"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("splitCSV() = %v, want %v", got, want)
	}
	if empty := splitCSV(" , "); len(empty) != 0 {
		t.Fatalf("splitCSV empty = %v, want empty", empty)
	}
}

func TestVersionString(t *testing.T) {
	origV, origC, origB := version.Version, version.Commit, version.BuildDate
	t.Cleanup(func() {
		version.Version, version.Commit, version.BuildDate = origV, origC, origB
	})
	version.Version = "v1.2.0"
	version.Commit = "abc1234"
	version.BuildDate = "2026-12-07T00:00:00Z"

	got := versionString()
	want := "beacon-agent v1.2.0 (commit abc1234, built 2026-12-07T00:00:00Z)"
	if got != want {
		t.Fatalf("versionString() = %q, want %q", got, want)
	}
}

func TestSaveAndLoadState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "agent.json")
	want := savedState{NodeID: "node-1", NodeToken: "tok-secret"}
	saveState(path, want)

	got := loadState(path)
	if got != want {
		t.Fatalf("loadState() = %+v, want %+v", got, want)
	}
	if !strings.HasSuffix(defaultStatePath(), ".beacon-agent.json") {
		t.Fatalf("unexpected defaultStatePath: %q", defaultStatePath())
	}
}

func TestResolveCollectorsDir(t *testing.T) {
	if got := resolveCollectorsDir("/custom/dir", "/var/lib/beacon/state.json"); got != "/custom/dir" {
		t.Fatalf("explicit dir = %q, want /custom/dir", got)
	}
	wantFromState := filepath.Join("/var/lib/beacon", "collectors.d")
	if got := resolveCollectorsDir("", "/var/lib/beacon/state.json"); got != wantFromState {
		t.Fatalf("from state = %q, want %q", got, wantFromState)
	}
	if got := resolveCollectorsDir("", ".beacon-agent.json"); got != "/etc/beacon/collectors.d" {
		t.Fatalf("relative state fallback = %q, want /etc/beacon/collectors.d", got)
	}
	if got := resolveCollectorsDir("", ""); got != "/etc/beacon/collectors.d" {
		t.Fatalf("empty fallback = %q, want /etc/beacon/collectors.d", got)
	}
}

func TestResolveNetworkMetadataCacheAndFlags(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	cache := newNetworkMetadataCache(15*time.Minute, 2*time.Minute)
	cache.now = func() time.Time { return now }

	var ipCalls, geoCalls atomic.Int32
	cfg := sessionConfig{
		DetectIP:      true,
		FallbackLANIP: true,
		NoGeo:         false,
		LookupTimeout: 2 * time.Second,
		MetadataCache: cache,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			ipCalls.Add(1)
			time.Sleep(80 * time.Millisecond)
			return collector.PublicIPResult{IPv4: "203.0.113.20", IPv6: "2001:db8::20"}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			geoCalls.Add(1)
			time.Sleep(80 * time.Millisecond)
			return collector.GeoInfo{
				ASN:         "AS64512",
				ISP:         "Example ISP",
				CountryCode: "JP",
				City:        "Tokyo",
				Lat:         35.6895,
				Lon:         139.6917,
			}
		},
	}

	// Cold call runs IP and Geo concurrently.
	start := time.Now()
	pubIPs, geo := resolveNetworkMetadata(context.Background(), cfg)
	elapsed := time.Since(start)
	if elapsed >= 150*time.Millisecond {
		t.Fatalf("expected parallel IP+Geo lookup (<150ms), took %v", elapsed)
	}
	if pubIPs.IPv4 != "203.0.113.20" || pubIPs.IPv6 != "2001:db8::20" {
		t.Fatalf("unexpected public IPs: %+v", pubIPs)
	}
	if geo.CountryCode != "JP" || geo.ASN != "AS64512" || geo.ISP != "Example ISP" || geo.City != "Tokyo" {
		t.Fatalf("unexpected GeoInfo: %+v", geo)
	}
	if ipCalls.Load() != 1 || geoCalls.Load() != 1 {
		t.Fatalf("expected 1 call each on cold start, got ip=%d geo=%d", ipCalls.Load(), geoCalls.Load())
	}

	// Warm call within positive TTL executes 0 external lookups.
	now = now.Add(10 * time.Minute)
	pubIPs2, geo2 := resolveNetworkMetadata(context.Background(), cfg)
	if pubIPs2 != pubIPs || geo2 != geo {
		t.Fatalf("warm cache mismatch: got (%+v, %+v), want (%+v, %+v)", pubIPs2, geo2, pubIPs, geo)
	}
	if ipCalls.Load() != 1 || geoCalls.Load() != 1 {
		t.Fatalf("expected 0 calls during cache TTL, got ip=%d geo=%d", ipCalls.Load(), geoCalls.Load())
	}

	// After positive TTL expires, lookups run again.
	now = now.Add(6 * time.Minute)
	_, _ = resolveNetworkMetadata(context.Background(), cfg)
	if ipCalls.Load() != 2 || geoCalls.Load() != 2 {
		t.Fatalf("expected refresh after TTL expiry, got ip=%d geo=%d", ipCalls.Load(), geoCalls.Load())
	}

	// Failure cooldown: empty results are cached for failureCooldown, while LAN fallback still applies.
	failCache := newNetworkMetadataCache(15*time.Minute, 2*time.Minute)
	failCache.now = func() time.Time { return now }
	var failIPCalls, failGeoCalls atomic.Int32
	failCfg := sessionConfig{
		DetectIP:      true,
		FallbackLANIP: true,
		NoGeo:         false,
		LookupTimeout: 500 * time.Millisecond,
		MetadataCache: failCache,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			failIPCalls.Add(1)
			return collector.PublicIPResult{}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			failGeoCalls.Add(1)
			return collector.GeoInfo{}
		},
	}
	_, _ = resolveNetworkMetadata(context.Background(), failCfg)
	if failIPCalls.Load() != 1 || failGeoCalls.Load() != 1 {
		t.Fatalf("expected 1 failed attempt each, got ip=%d geo=%d", failIPCalls.Load(), failGeoCalls.Load())
	}
	now = now.Add(1 * time.Minute)
	_, _ = resolveNetworkMetadata(context.Background(), failCfg)
	if failIPCalls.Load() != 1 || failGeoCalls.Load() != 1 {
		t.Fatalf("expected 0 attempts during failure cooldown, got ip=%d geo=%d", failIPCalls.Load(), failGeoCalls.Load())
	}
	now = now.Add(2 * time.Minute)
	_, _ = resolveNetworkMetadata(context.Background(), failCfg)
	if failIPCalls.Load() != 2 || failGeoCalls.Load() != 2 {
		t.Fatalf("expected retry after failure cooldown expired, got ip=%d geo=%d", failIPCalls.Load(), failGeoCalls.Load())
	}

	// Flag behavior: -detect-ip=false skips both detectors; -no-geo=true skips Geo only.
	var flagIPCalls, flagGeoCalls atomic.Int32
	_, _ = resolveNetworkMetadata(context.Background(), sessionConfig{
		DetectIP:      false,
		FallbackLANIP: false,
		NoGeo:         false,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			flagIPCalls.Add(1)
			return collector.PublicIPResult{IPv4: "203.0.113.1"}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			flagGeoCalls.Add(1)
			return collector.GeoInfo{CountryCode: "US"}
		},
	})
	if flagIPCalls.Load() != 0 || flagGeoCalls.Load() != 0 {
		t.Fatalf("DetectIP=false should skip IP and Geo, got ip=%d geo=%d", flagIPCalls.Load(), flagGeoCalls.Load())
	}

	_, geoSkipped := resolveNetworkMetadata(context.Background(), sessionConfig{
		DetectIP:      true,
		FallbackLANIP: false,
		NoGeo:         true,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			flagIPCalls.Add(1)
			return collector.PublicIPResult{IPv4: "203.0.113.1"}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			flagGeoCalls.Add(1)
			return collector.GeoInfo{CountryCode: "US"}
		},
	})
	if flagIPCalls.Load() != 1 || flagGeoCalls.Load() != 0 || geoSkipped != (collector.GeoInfo{}) {
		t.Fatalf("NoGeo=true should run IP only, got ip=%d geo=%d info=%+v", flagIPCalls.Load(), flagGeoCalls.Load(), geoSkipped)
	}
}

func TestRunSessionResolvesMetadataBeforeDial(t *testing.T) {
	var (
		mu       sync.Mutex
		events   []string
		gotHello protocol.AgentHello
	)
	record := func(ev string) {
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
	}

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		record("ws_dial")
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		var hello protocol.AgentHello
		if err := conn.ReadJSON(&hello); err != nil {
			return
		}
		mu.Lock()
		gotHello = hello
		mu.Unlock()
		_ = conn.WriteJSON(protocol.AgentWelcome{
			Type:      "agent.welcome",
			NodeID:    "node-pre-dial",
			NodeToken: "tok-pre-dial",
		})
		_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "done"))
	}))
	defer srv.Close()

	wsURL, err := toAgentWSURL(srv.URL)
	if err != nil {
		t.Fatalf("toAgentWSURL: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	_ = runSession(ctx, collector.New(), sessionConfig{
		WSURL:         wsURL,
		EnrollToken:   "enroll-1",
		Name:          "pre-dial-node",
		Group:         "prod",
		Region:        "LOCAL",
		StatePath:     filepath.Join(t.TempDir(), "state.json"),
		DetectIP:      true,
		FallbackLANIP: true,
		NoGeo:         false,
		LookupTimeout: 2 * time.Second,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			time.Sleep(50 * time.Millisecond)
			record("ip_done")
			return collector.PublicIPResult{IPv4: "198.51.100.55", IPv6: "2001:db8::55"}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			time.Sleep(50 * time.Millisecond)
			record("geo_done")
			return collector.GeoInfo{
				ASN:         "AS13335",
				ISP:         "Cloudflare, Inc.",
				CountryCode: "US",
				City:        "San Jose",
				Lat:         37.3382,
				Lon:         -121.8863,
			}
		},
	})

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 3 || events[2] != "ws_dial" {
		t.Fatalf("expected ip_done and geo_done strictly before ws_dial, got event order %v", events)
	}
	if gotHello.IPv4 != "198.51.100.55" || gotHello.IPv6 != "2001:db8::55" {
		t.Fatalf("unexpected hello IPs: (%q, %q)", gotHello.IPv4, gotHello.IPv6)
	}
	if gotHello.Region != "US" {
		t.Fatalf("expected LOCAL region replaced with US, got %q", gotHello.Region)
	}
	if gotHello.ASN != "AS13335" || gotHello.ISP != "Cloudflare, Inc." || gotHello.GeoCity != "San Jose" || gotHello.GeoLat != 37.3382 || gotHello.GeoLon != -121.8863 {
		t.Fatalf("unexpected hello Geo fields: %+v", gotHello)
	}
}

func TestRunSessionBlackholedEgressCompletesHandshake(t *testing.T) {
	const serverPreAuthDeadline = 5 * time.Second
	var (
		mu             sync.Mutex
		preAuthHolds   []time.Duration
		welcomesSent   atomic.Int32
		receivedHellos []protocol.AgentHello
	)

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		upgradedAt := time.Now()
		_ = conn.SetReadDeadline(upgradedAt.Add(serverPreAuthDeadline))

		var hello protocol.AgentHello
		if err := conn.ReadJSON(&hello); err != nil {
			return
		}
		hold := time.Since(upgradedAt)
		mu.Lock()
		preAuthHolds = append(preAuthHolds, hold)
		receivedHellos = append(receivedHellos, hello)
		mu.Unlock()

		_ = conn.WriteJSON(protocol.AgentWelcome{
			Type:      "agent.welcome",
			NodeID:    "node-blackhole",
			NodeToken: "tok-blackhole",
		})
		welcomesSent.Add(1)
		_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "ok"))
	}))
	defer srv.Close()

	wsURL, err := toAgentWSURL(srv.URL)
	if err != nil {
		t.Fatalf("toAgentWSURL: %v", err)
	}

	var ipCalls, geoCalls atomic.Int32
	cache := newNetworkMetadataCache(15*time.Minute, 2*time.Minute)
	cfg := sessionConfig{
		WSURL:         wsURL,
		EnrollToken:   "enroll-blackhole",
		Name:          "blackhole-agent",
		Group:         "airgap",
		Region:        "LOCAL",
		StatePath:     filepath.Join(t.TempDir(), "state.json"),
		DetectIP:      true,
		FallbackLANIP: true,
		NoGeo:         false,
		LookupTimeout: 3 * time.Second,
		MetadataCache: cache,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			ipCalls.Add(1)
			<-ctx.Done()
			return collector.PublicIPResult{}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			geoCalls.Add(1)
			<-ctx.Done()
			return collector.GeoInfo{}
		},
	}

	// Cold start under blackholed egress: 3s parallel lookup before dial, then immediate hello/welcome.
	coldStart := time.Now()
	ctx1, cancel1 := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel1()
	_ = runSession(ctx1, collector.New(), cfg)
	coldElapsed := time.Since(coldStart)

	if welcomesSent.Load() != 1 {
		t.Fatalf("expected cold start handshake to complete agent.welcome, got %d welcomes", welcomesSent.Load())
	}
	if coldElapsed >= 4500*time.Millisecond {
		t.Fatalf("expected parallel 3s cold lookup (<4.5s total), took %v", coldElapsed)
	}

	// Reconnect within failure cooldown: 0 external lookups and sub-100ms total handshake.
	warmStart := time.Now()
	ctx2, cancel2 := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel2()
	_ = runSession(ctx2, collector.New(), cfg)
	warmElapsed := time.Since(warmStart)

	if welcomesSent.Load() != 2 {
		t.Fatalf("expected reconnect handshake to complete agent.welcome, got %d welcomes", welcomesSent.Load())
	}
	if ipCalls.Load() != 1 || geoCalls.Load() != 1 {
		t.Fatalf("expected 0 external lookups on reconnect during failure cooldown, got ip=%d geo=%d", ipCalls.Load(), geoCalls.Load())
	}
	if warmElapsed >= 500*time.Millisecond {
		t.Fatalf("expected fast reconnect during failure cooldown, took %v", warmElapsed)
	}

	mu.Lock()
	defer mu.Unlock()
	for i, hold := range preAuthHolds {
		if hold >= 100*time.Millisecond {
			t.Fatalf("session %d pre-auth slot hold = %v, want < 100ms", i, hold)
		}
	}
}

func TestRunSessionSharedIPConcurrencyNo429(t *testing.T) {
	const (
		totalAgents   = 12
		maxPreAuthIP  = 8
		lookupDelay   = 1500 * time.Millisecond
		arrivalStep   = 40 * time.Millisecond
		preAuthWindow = 5 * time.Second
	)

	var (
		slotMu       sync.Mutex
		activeSlots  int
		rejected429  atomic.Int32
		succeeded    atomic.Int32
		maxHoldNanos atomic.Int64
	)

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		slotMu.Lock()
		if activeSlots >= maxPreAuthIP {
			slotMu.Unlock()
			rejected429.Add(1)
			http.Error(w, "too many pre-auth connections", http.StatusTooManyRequests)
			return
		}
		activeSlots++
		slotMu.Unlock()

		var releaseOnce sync.Once
		release := func() {
			releaseOnce.Do(func() {
				slotMu.Lock()
				activeSlots--
				slotMu.Unlock()
			})
		}
		defer release()

		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		upgradedAt := time.Now()
		_ = conn.SetReadDeadline(upgradedAt.Add(preAuthWindow))

		var hello protocol.AgentHello
		if err := conn.ReadJSON(&hello); err != nil {
			return
		}
		hold := time.Since(upgradedAt)
		for {
			cur := maxHoldNanos.Load()
			if hold.Nanoseconds() <= cur || maxHoldNanos.CompareAndSwap(cur, hold.Nanoseconds()) {
				break
			}
		}
		release()

		_ = conn.WriteJSON(protocol.AgentWelcome{
			Type:      "agent.welcome",
			NodeID:    hello.Name,
			NodeToken: "tok-" + hello.Name,
		})
		succeeded.Add(1)
		_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "ok"))
	}))
	defer srv.Close()

	wsURL, err := toAgentWSURL(srv.URL)
	if err != nil {
		t.Fatalf("toAgentWSURL: %v", err)
	}

	var wg sync.WaitGroup
	startGate := make(chan struct{})
	for i := 0; i < totalAgents; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startGate
			if idx > 0 {
				time.Sleep(time.Duration(idx) * arrivalStep)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			_ = runSession(ctx, collector.New(), sessionConfig{
				WSURL:         wsURL,
				EnrollToken:   "enroll-shared",
				Name:          "agent",
				Group:         "nat",
				Region:        "LOCAL",
				StatePath:     filepath.Join(t.TempDir(), "state.json"),
				DetectIP:      true,
				FallbackLANIP: true,
				NoGeo:         false,
				LookupTimeout: 3 * time.Second,
				IPDetector: func(ctx context.Context) collector.PublicIPResult {
					select {
					case <-time.After(lookupDelay):
						return collector.PublicIPResult{IPv4: "203.0.113.99"}
					case <-ctx.Done():
						return collector.PublicIPResult{}
					}
				},
				GeoDetector: func(ctx context.Context) collector.GeoInfo {
					select {
					case <-time.After(lookupDelay):
						return collector.GeoInfo{CountryCode: "SG", City: "Singapore"}
					case <-ctx.Done():
						return collector.GeoInfo{}
					}
				},
			})
		}(i)
	}
	close(startGate)
	wg.Wait()

	if rejected429.Load() != 0 {
		t.Fatalf("expected 0 HTTP 429 rejections, got %d (succeeded=%d)", rejected429.Load(), succeeded.Load())
	}
	if succeeded.Load() != totalAgents {
		t.Fatalf("expected %d/%d successful connections, got %d", totalAgents, totalAgents, succeeded.Load())
	}
	maxHold := time.Duration(maxHoldNanos.Load())
	if maxHold >= 100*time.Millisecond {
		t.Fatalf("max pre-auth slot hold = %v, want < 100ms", maxHold)
	}
}

func BenchmarkWarmReconnectHandshake(b *testing.B) {
	var (
		totalHoldNanos atomic.Int64
		holdCount      atomic.Int64
		extHTTPReqs    atomic.Int64
	)

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		upgradedAt := time.Now()
		_ = conn.SetReadDeadline(upgradedAt.Add(5 * time.Second))
		var hello protocol.AgentHello
		if err := conn.ReadJSON(&hello); err != nil {
			return
		}
		totalHoldNanos.Add(time.Since(upgradedAt).Nanoseconds())
		holdCount.Add(1)
		_ = conn.WriteJSON(protocol.AgentWelcome{
			Type:      "agent.welcome",
			NodeID:    "bench-node",
			NodeToken: "bench-tok",
		})
		_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "ok"))
	}))
	defer srv.Close()

	wsURL, err := toAgentWSURL(srv.URL)
	if err != nil {
		b.Fatalf("toAgentWSURL: %v", err)
	}

	col := collector.New()
	cache := newNetworkMetadataCache(15*time.Minute, 2*time.Minute)
	cfg := sessionConfig{
		WSURL:         wsURL,
		EnrollToken:   "enroll-bench",
		Name:          "bench-agent",
		Group:         "prod",
		Region:        "LOCAL",
		StatePath:     filepath.Join(b.TempDir(), "state.json"),
		DetectIP:      true,
		FallbackLANIP: true,
		NoGeo:         false,
		LookupTimeout: 3 * time.Second,
		MetadataCache: cache,
		IPDetector: func(ctx context.Context) collector.PublicIPResult {
			extHTTPReqs.Add(1)
			return collector.PublicIPResult{IPv4: "203.0.113.88"}
		},
		GeoDetector: func(ctx context.Context) collector.GeoInfo {
			extHTTPReqs.Add(1)
			return collector.GeoInfo{CountryCode: "US", ASN: "AS13335", ISP: "Cloudflare", City: "San Jose", Lat: 37.3382, Lon: -121.8863}
		},
	}

	// Warm up the cache with one cold handshake.
	_ = runSession(context.Background(), col, cfg)
	if extHTTPReqs.Load() != 2 {
		b.Fatalf("expected 2 external lookups during cold start, got %d", extHTTPReqs.Load())
	}

	extHTTPReqs.Store(0)
	totalHoldNanos.Store(0)
	holdCount.Store(0)
	b.ResetTimer()

	for i := 0; i < b.N; i++ {
		_ = runSession(context.Background(), col, cfg)
	}

	b.StopTimer()
	if got := extHTTPReqs.Load(); got != 0 {
		b.Fatalf("expected 0 external HTTP lookups during warm reconnects, got %d", got)
	}
	if n := holdCount.Load(); n > 0 {
		avgHoldMs := float64(totalHoldNanos.Load()) / float64(n) / float64(time.Millisecond)
		b.ReportMetric(avgHoldMs, "preauth-hold-ms/op")
		if avgHoldMs >= 100.0 {
			b.Fatalf("average pre-auth hold = %.2fms, want < 100ms", avgHoldMs)
		}
	}
	b.ReportMetric(float64(extHTTPReqs.Load())/float64(b.N), "ext-http-reqs/op")
}

package api

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestPrometheusMetricsAuthAndFormat(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer cs.Close()

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tss.Close()

	_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Test Beacon",
	}, sessionTTL)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}

	h := hub.New(cs, tss)
	defer h.Close()
	srv := NewServer(cs, tss, h, "")
	defer srv.Close()

	// 1. Unauthenticated /metrics must be rejected with 401
	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /metrics, got %d", rec.Code)
	}

	// 2. Read-only API token with metrics:read must succeed
	_, rawTok, err := cs.CreateAPIToken("prom-scraper", []string{scopeMetricsRead}, 0)
	if err != nil {
		t.Fatalf("create api token: %v", err)
	}
	req2 := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req2.Header.Set("Authorization", "Bearer "+rawTok)
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 for authorized /metrics, got %d: %s", rec2.Code, rec2.Body.String())
	}
	body := rec2.Body.String()
	if !strings.Contains(body, "beacon_alerts_firing_total") {
		t.Fatalf("expected beacon_alerts_firing_total in metrics output, got: %s", body)
	}
}

func readSSEEventFrame(reader *bufio.Reader) (string, error) {
	var b strings.Builder
	for i := 0; i < 3; i++ {
		line, err := reader.ReadString('\n')
		if err != nil {
			return "", err
		}
		b.WriteString(line)
	}
	return b.String(), nil
}

func TestSSEStreamBearerTokenValidationExpiryAndRevocation(t *testing.T) {
	setupServer := func(t *testing.T) (*Server, *core.Store, *httptest.Server, *atomic.Int64) {
		t.Helper()
		dir := t.TempDir()
		cs, err := core.Open(filepath.Join(dir, "core.db"))
		if err != nil {
			t.Fatalf("open core: %v", err)
		}
		t.Cleanup(func() { _ = cs.Close() })

		tss, err := ts.Open(filepath.Join(dir, "ts.db"))
		if err != nil {
			t.Fatalf("open ts: %v", err)
		}
		t.Cleanup(func() { _ = tss.Close() })

		_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
			Username: "admin",
			Password: "password123",
			SiteName: "Test Beacon",
		}, sessionTTL)
		if err != nil {
			t.Fatalf("setup: %v", err)
		}

		_, _, err = cs.EnrollNode(protocol.AgentHello{
			Name:      "sse-api-node-1",
			Group:     "prod",
			Region:    "US-East",
			OS:        "linux",
			Arch:      "amd64",
			CPUCores:  4,
			MemTotal:  8 << 30,
			DiskTotal: 100 << 30,
		}, "198.51.100.30")
		if err != nil {
			t.Fatalf("enroll node: %v", err)
		}

		h := hub.New(cs, tss)
		t.Cleanup(h.Close)
		srv := NewServer(cs, tss, h, "")
		t.Cleanup(srv.Close)

		var validateCalls atomic.Int64
		srv.validateAPITokenFn = func(raw string) (*protocol.APIToken, error) {
			validateCalls.Add(1)
			return cs.ValidateAPIToken(raw)
		}

		tsSrv := httptest.NewServer(srv.Handler())
		t.Cleanup(tsSrv.Close)
		return srv, cs, tsSrv, &validateCalls
	}

	t.Run("single_connect_validation_headers_and_revocation", func(t *testing.T) {
		srv, cs, tsSrv, validateCalls := setupServer(t)

		tok, rawTok, err := cs.CreateAPIToken("sse-reader", []string{scopeNodesRead}, 0)
		if err != nil {
			t.Fatalf("create api token: %v", err)
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, tsSrv.URL+"/api/v1/stream", nil)
		if err != nil {
			t.Fatalf("new request: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+rawTok)
		req.Header.Set("Accept-Encoding", "gzip")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("do request: %v", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("expected 200, got %d body=%s", resp.StatusCode, string(body))
		}
		if got := resp.Header.Get("Content-Type"); got != "text/event-stream; charset=utf-8" {
			t.Fatalf("unexpected Content-Type: %q", got)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-cache, no-transform" {
			t.Fatalf("unexpected Cache-Control: %q", got)
		}
		if got := resp.Header.Get("X-Accel-Buffering"); got != "no" {
			t.Fatalf("unexpected X-Accel-Buffering: %q", got)
		}
		if got := resp.Header.Get("Content-Encoding"); got != "" {
			t.Fatalf("expected SSE to skip gzip compression, got Content-Encoding=%q", got)
		}

		reader := bufio.NewReader(resp.Body)
		initFrame, err := readSSEEventFrame(reader)
		if err != nil {
			t.Fatalf("read initial SSE frame: %v", err)
		}
		if !strings.HasPrefix(initFrame, "event: snapshot\ndata: ") || !strings.HasSuffix(initFrame, "\n\n") {
			t.Fatalf("unexpected SSE wire framing: %q", initFrame)
		}
		rawJSON := strings.TrimSuffix(strings.TrimPrefix(initFrame, "event: snapshot\ndata: "), "\n\n")
		var msg protocol.StreamMessage
		if err := json.Unmarshal([]byte(rawJSON), &msg); err != nil {
			t.Fatalf("unmarshal initial snapshot: %v", err)
		}
		if msg.Type != "snapshot" || len(msg.Nodes) != 1 {
			t.Fatalf("unexpected initial snapshot message: %+v", msg)
		}

		if got := validateCalls.Load(); got != 1 {
			t.Fatalf("expected ValidateAPIToken to be called once on connect, got %d", got)
		}

		nodes, err := srv.hub.SnapshotNodes(false, false, false)
		if err != nil {
			t.Fatalf("snapshot nodes: %v", err)
		}
		for i := 0; i < 5; i++ {
			srv.hub.BroadcastSnapshot(nodes)
			frame, err := readSSEEventFrame(reader)
			if err != nil {
				t.Fatalf("read broadcast frame %d: %v", i, err)
			}
			if !strings.HasPrefix(frame, "event: snapshot\ndata: ") {
				t.Fatalf("unexpected frame %d: %q", i, frame)
			}
		}

		if got := validateCalls.Load(); got != 1 {
			t.Fatalf("expected zero ValidateAPIToken calls on subsequent ticks, got total %d", got)
		}

		// Revocation must close the stream promptly without re-querying SQLite.
		closedCh := make(chan error, 1)
		go func() {
			_, err := reader.ReadString('\n')
			closedCh <- err
		}()

		srv.sseStreams.disconnectByToken(tok.ID)

		select {
		case <-closedCh:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for SSE stream to close after disconnectByToken")
		}
		if got := validateCalls.Load(); got != 1 {
			t.Fatalf("expected total ValidateAPIToken calls to remain 1, got %d", got)
		}
	})

	t.Run("in_memory_expiry_closes_without_revalidation", func(t *testing.T) {
		srv, cs, tsSrv, validateCalls := setupServer(t)

		// ExpiresAt == now is valid during connect (ValidateAPIToken checks now > ExpiresAt)
		// and expires within <= 1s when now advances to ExpiresAt + 1.
		expiresAt := time.Now().Unix()
		_, rawTok, err := cs.CreateAPIToken("sse-expiring", []string{scopeNodesRead}, expiresAt)
		if err != nil {
			t.Fatalf("create expiring api token: %v", err)
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, tsSrv.URL+"/api/v1/stream", nil)
		if err != nil {
			t.Fatalf("new request: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+rawTok)

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("do request: %v", err)
		}
		defer resp.Body.Close()

		reader := bufio.NewReader(resp.Body)
		if _, err := readSSEEventFrame(reader); err != nil {
			t.Fatalf("read initial SSE frame: %v", err)
		}
		if got := validateCalls.Load(); got != 1 {
			t.Fatalf("expected 1 ValidateAPIToken call on connect, got %d", got)
		}

		closedCh := make(chan error, 1)
		go func() {
			for {
				if _, err := reader.ReadString('\n'); err != nil {
					closedCh <- err
					return
				}
			}
		}()

		select {
		case <-closedCh:
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for SSE stream to close on token expiration")
		}
		if got := validateCalls.Load(); got != 1 {
			t.Fatalf("expected ValidateAPIToken not to be called again on expiry, got %d", got)
		}
		_ = srv
	})
}

func BenchmarkSSEStream(b *testing.B) {
	const numNodes = 50
	for _, numClients := range []int{1, 10, 50} {
		b.Run(fmt.Sprintf("nodes=%d/clients=%d", numNodes, numClients), func(b *testing.B) {
			dir := b.TempDir()
			cs, err := core.Open(filepath.Join(dir, "core.db"))
			if err != nil {
				b.Fatalf("open core: %v", err)
			}
			defer cs.Close()

			tss, err := ts.Open(filepath.Join(dir, "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			defer tss.Close()

			_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
				Username: "admin",
				Password: "password123",
				SiteName: "Bench Beacon",
			}, sessionTTL)
			if err != nil {
				b.Fatalf("setup: %v", err)
			}

			for i := 0; i < numNodes; i++ {
				_, _, err := cs.EnrollNode(protocol.AgentHello{
					Name:      fmt.Sprintf("bench-node-%02d", i),
					Group:     "prod",
					Tags:      []string{"bench", "edge"},
					Region:    "US-West",
					OS:        "linux",
					Arch:      "amd64",
					CPUCores:  4,
					MemTotal:  8 << 30,
					DiskTotal: 100 << 30,
				}, fmt.Sprintf("198.51.100.%d", i+1))
				if err != nil {
					b.Fatalf("enroll node %d: %v", i, err)
				}
			}

			_, rawTok, err := cs.CreateAPIToken("bench-sse", []string{scopeNodesRead}, 0)
			if err != nil {
				b.Fatalf("create api token: %v", err)
			}

			h := hub.New(cs, tss)
			defer h.Close()
			srv := NewServer(cs, tss, h, "")
			defer srv.Close()

			var tokenQueries atomic.Int64
			srv.validateAPITokenFn = func(raw string) (*protocol.APIToken, error) {
				tokenQueries.Add(1)
				return cs.ValidateAPIToken(raw)
			}

			tsSrv := httptest.NewServer(srv.Handler())
			defer tsSrv.Close()

			type benchClient struct {
				cancel context.CancelFunc
				resp   *http.Response
				reader *bufio.Reader
			}
			clients := make([]*benchClient, 0, numClients)
			defer func() {
				for _, c := range clients {
					c.cancel()
					_ = c.resp.Body.Close()
				}
			}()

			httpClient := &http.Client{
				Transport: &http.Transport{
					MaxIdleConnsPerHost: numClients + 4,
					MaxConnsPerHost:     numClients + 4,
				},
			}
			defer httpClient.CloseIdleConnections()

			var payloadBytes int
			for i := 0; i < numClients; i++ {
				ctx, cancel := context.WithCancel(context.Background())
				req, err := http.NewRequestWithContext(ctx, http.MethodGet, tsSrv.URL+"/api/v1/stream", nil)
				if err != nil {
					cancel()
					b.Fatalf("new request: %v", err)
				}
				req.Header.Set("Authorization", "Bearer "+rawTok)
				resp, err := httpClient.Do(req)
				if err != nil {
					cancel()
					b.Fatalf("connect sse client %d: %v", i, err)
				}
				if resp.StatusCode != http.StatusOK {
					_ = resp.Body.Close()
					cancel()
					b.Fatalf("unexpected status %d for client %d", resp.StatusCode, i)
				}
				reader := bufio.NewReader(resp.Body)
				frame, err := readSSEEventFrame(reader)
				if err != nil {
					_ = resp.Body.Close()
					cancel()
					b.Fatalf("read initial frame client %d: %v", i, err)
				}
				payloadBytes = len(frame)
				clients = append(clients, &benchClient{cancel: cancel, resp: resp, reader: reader})
			}

			nodes, err := h.SnapshotNodes(false, false, false)
			if err != nil {
				b.Fatalf("snapshot nodes: %v", err)
			}
			for i := range nodes {
				nodes[i].Status = "online"
				nodes[i].Live = protocol.LiveSnapshot{
					TS:          time.Now().Unix(),
					CPU:         25.5,
					RAMUsed:     4 << 30,
					DiskUsed:    40 << 30,
					NetInBps:    1024 * 512,
					NetOutBps:   1024 * 256,
					NetTotalIn:  10 << 30,
					NetTotalOut: 8 << 30,
					Load1:       0.85,
					Uptime:      86400,
					TCPConns:    42,
					UDPConns:    8,
				}
			}

			// Reset token query counter after all clients have connected.
			tokenQueries.Store(0)

			// Measure shared hub broadcast tick cost (server-side CPU & allocations).
			// Drain client TCP buffers with io.Discard so kernel socket buffers never stall writers
			// without introducing per-frame test-harness allocations.
			var drainWG sync.WaitGroup
			for _, c := range clients {
				drainWG.Add(1)
				go func(cl *benchClient) {
					defer drainWG.Done()
					_, _ = io.Copy(io.Discard, cl.reader)
				}(c)
			}
			defer func() {
				for _, c := range clients {
					c.cancel()
					_ = c.resp.Body.Close()
				}
				drainWG.Wait()
			}()

			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				h.BroadcastSnapshot(nodes)
			}
			b.StopTimer()

			if got := tokenQueries.Load(); got != 0 {
				b.Fatalf("expected 0 per-tick SQLite token queries, got %d", got)
			}
			b.ReportMetric(float64(payloadBytes), "payload_B/frame")
			b.ReportMetric(float64(tokenQueries.Load())/float64(b.N), "token_queries/op")
		})
	}
}

func TestPrometheusMetricsCountsFiringAlertsBeyond200(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer cs.Close()

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tss.Close()

	_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Test Beacon",
	}, sessionTTL)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}

	baseTS := time.Now().Unix() - 1000
	var batch []protocol.AlertEvent
	for i := 0; i < 3; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID: fmt.Sprintf("prom-old-fire-%d", i), RuleID: "r1", RuleName: "CPU",
			NodeID: fmt.Sprintf("node-%d", i), NodeName: fmt.Sprintf("Node %d", i),
			Status: "firing", Value: 96, Message: "high cpu", StartedAt: baseTS + int64(i),
		})
	}
	for i := 0; i < 210; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID: fmt.Sprintf("prom-resolved-%d", i), RuleID: "r1", RuleName: "CPU",
			NodeID: "node-other", NodeName: "Other",
			Status: "resolved", Value: 50, Message: "recovered", StartedAt: baseTS + 100 + int64(i), ResolvedAt: baseTS + 150 + int64(i),
		})
	}
	if err := cs.BatchPersistAlertEvents(batch, nil, baseTS+400); err != nil {
		t.Fatalf("BatchPersistAlertEvents: %v", err)
	}

	h := hub.New(cs, tss)
	defer h.Close()
	srv := NewServer(cs, tss, h, "")
	defer srv.Close()

	_, rawTok, err := cs.CreateAPIToken("prom-scraper", []string{scopeMetricsRead}, 0)
	if err != nil {
		t.Fatalf("create api token: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	req.Header.Set("Authorization", "Bearer "+rawTok)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for /metrics, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "beacon_alerts_firing_total 3\n") {
		t.Fatalf("expected beacon_alerts_firing_total 3 in metrics output, got: %s", rec.Body.String())
	}
}

func TestPrometheusMetricsFormatAndEscaping(t *testing.T) {
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer cs.Close()

	tss, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tss.Close()

	_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "password123",
		SiteName: "Test Beacon",
	}, sessionTTL)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}

	h := hub.New(cs, tss)
	defer h.Close()
	srv := NewServer(cs, tss, h, "")
	defer srv.Close()

	// 1. Empty node list should succeed with exact content type and headers.
	reqEmpty := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	recEmpty := httptest.NewRecorder()
	srv.handlePrometheusMetrics(recEmpty, reqEmpty)
	if recEmpty.Code != http.StatusOK {
		t.Fatalf("empty /metrics status = %d", recEmpty.Code)
	}
	if ct := recEmpty.Header().Get("Content-Type"); ct != "text/plain; version=0.0.4; charset=utf-8" {
		t.Fatalf("unexpected Content-Type: %q", ct)
	}
	if !strings.Contains(recEmpty.Body.String(), "# HELP beacon_node_up ") ||
		!strings.Contains(recEmpty.Body.String(), `beacon_server_db_bytes{db="core"} `) ||
		!strings.Contains(recEmpty.Body.String(), `beacon_server_db_bytes{db="ts"} `) {
		t.Fatalf("missing expected headers/metrics on empty fleet: %s", recEmpty.Body.String())
	}

	// 2. Enroll nodes with special characters and varied statuses/NetConns.
	n1, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:      "edge\"1\\a\nb",
		Group:     "grp\"\\x\ny",
		Region:    "us\"east\\1\nz",
		OS:        "linux",
		Arch:      "amd64",
		CPUCores:  4,
		MemTotal:  8 << 30,
		DiskTotal: 100 << 30,
	}, "198.51.100.1")
	if err != nil {
		t.Fatalf("enroll n1: %v", err)
	}
	n2, _, err := cs.EnrollNode(protocol.AgentHello{
		Name:      "offline-node",
		Group:     "prod",
		Region:    "eu-west",
		OS:        "linux",
		Arch:      "amd64",
		CPUCores:  2,
		MemTotal:  4 << 30,
		DiskTotal: 50 << 30,
	}, "198.51.100.2")
	if err != nil {
		t.Fatalf("enroll n2: %v", err)
	}
	if err := cs.UpdateNodeSync(n2.ID, 0, time.Now().Unix()-3600); err != nil {
		t.Fatalf("age n2 last_seen_at: %v", err)
	}
	h.InvalidateNodesCache()

	// Inject live state for n1 (online with NetConns + ConntrackMax > 0)
	h.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Live: protocol.LiveSnapshot{
			TS:        time.Now().Unix(),
			CPU:       12.345,
			RAMUsed:   2 << 30,
			DiskUsed:  10 << 30,
			NetInBps:  1234,
			NetOutBps: 5678,
			Uptime:    9999,
			TCPConns:  11,
			UDPConns:  2,
			NetConns: &protocol.NetConnStat{
				TCPEstablished: 42,
				UDPActive:      7,
				TCPTotal:       80,
				TCPTimeWait:    15,
				ConntrackUsed:  500,
				ConntrackMax:   65536,
			},
		},
	})
	_ = n2 // n2 remains offline with nil NetConns

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	srv.handlePrometheusMetrics(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	body := rec.Body.String()

	// Verify single-pass Prometheus 0.0.4 label escaping (no double escaping).
	wantLabels := fmt.Sprintf(`id="%s",name="edge\"1\\a\nb",group="grp\"\\x\ny"`, n1.ID)
	wantUpLine := fmt.Sprintf(`beacon_node_up{%s,region="us\"east\\1\nz"} 1`, wantLabels)
	if !strings.Contains(body, wantUpLine+"\n") {
		t.Fatalf("missing expected escaped beacon_node_up line:\nwant: %s\ngot:\n%s", wantUpLine, body)
	}
	// Verify CPU %.2f precision.
	wantCPULine := fmt.Sprintf("beacon_node_cpu_percent{%s} 12.35\n", wantLabels)
	if !strings.Contains(body, wantCPULine) {
		t.Fatalf("missing expected CPU line %q in:\n%s", wantCPULine, body)
	}
	// Verify optional NetConns and ConntrackMax series emitted for n1, and omitted for n2.
	for _, want := range []string{
		fmt.Sprintf("beacon_node_tcp_conns{%s} 42\n", wantLabels),
		fmt.Sprintf("beacon_node_udp_conns{%s} 7\n", wantLabels),
		fmt.Sprintf("beacon_node_tcp_total{%s} 80\n", wantLabels),
		fmt.Sprintf("beacon_node_tcp_time_wait{%s} 15\n", wantLabels),
		fmt.Sprintf("beacon_node_conntrack_used{%s} 500\n", wantLabels),
		fmt.Sprintf("beacon_node_conntrack_max{%s} 65536\n", wantLabels),
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("missing expected series %q", want)
		}
	}
	n2Labels := fmt.Sprintf(`id="%s",name="offline-node",group="prod"`, n2.ID)
	if !strings.Contains(body, fmt.Sprintf(`beacon_node_up{%s,region="eu-west"} 0`+"\n", n2Labels)) {
		t.Fatalf("expected offline node up=0 in:\n%s", body)
	}
	if strings.Contains(body, fmt.Sprintf("beacon_node_tcp_total{%s}", n2Labels)) {
		t.Fatalf("unexpected optional NetConns series for offline node without NetConns")
	}
}

func BenchmarkHandlePrometheusMetrics(b *testing.B) {
	for _, numNodes := range []int{50, 200, 1000} {
		b.Run(fmt.Sprintf("nodes=%d", numNodes), func(b *testing.B) {
			dir := b.TempDir()
			cs, err := core.Open(filepath.Join(dir, "core.db"))
			if err != nil {
				b.Fatalf("open core: %v", err)
			}
			defer cs.Close()

			tss, err := ts.Open(filepath.Join(dir, "ts.db"))
			if err != nil {
				b.Fatalf("open ts: %v", err)
			}
			defer tss.Close()

			_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
				Username: "admin",
				Password: "password123",
				SiteName: "Bench Beacon",
			}, sessionTTL)
			if err != nil {
				b.Fatalf("setup: %v", err)
			}

			for i := 0; i < numNodes; i++ {
				_, _, err := cs.EnrollNode(protocol.AgentHello{
					Name:      fmt.Sprintf("prom-node-%04d", i),
					Group:     "prod",
					Region:    "us-east",
					OS:        "linux",
					Arch:      "amd64",
					CPUCores:  4,
					MemTotal:  8 << 30,
					DiskTotal: 100 << 30,
				}, fmt.Sprintf("10.0.%d.%d", i/250, (i%250)+1))
				if err != nil {
					b.Fatalf("enroll node %d: %v", i, err)
				}
			}

			h := hub.New(cs, tss)
			defer h.Close()
			srv := NewServer(cs, tss, h, "")
			defer srv.Close()

			// Warm nodes cache in hub.
			if _, err := h.SnapshotNodes(false, false, false); err != nil {
				b.Fatalf("warm snapshot: %v", err)
			}

			req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				rec := httptest.NewRecorder()
				srv.handlePrometheusMetrics(rec, req)
				if rec.Code != http.StatusOK {
					b.Fatalf("status %d", rec.Code)
				}
			}
		})
	}
}

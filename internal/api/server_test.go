package api

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/hub"
	"beacon/internal/netutil"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newTestControlPlane(t *testing.T) (*Server, *httptest.Server, func()) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		_ = cs.Close()
		t.Fatalf("open ts.db: %v", err)
	}
	h := hub.New(cs, tsStore)
	emb := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>Beacon Embedded SPA</title>")},
	}
	apiSrv := NewServer(cs, tsStore, h, "", emb)
	httpSrv := httptest.NewServer(apiSrv.Handler())

	cleanup := func() {
		httpSrv.Close()
		apiSrv.Close()
		h.Close()
		_ = tsStore.Close()
		_ = cs.Close()
	}
	return apiSrv, httpSrv, cleanup
}

func TestSetupOriginSecurityRateLimitAndAgentEnrollment(t *testing.T) {
	_, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	client := &http.Client{Timeout: 5 * time.Second}

	// 1. 初始化前：业务 API 必须返回 503 NOT_INITIALIZED，而内嵌 SPA 正常可访问
	resp, err := client.Get(httpSrv.URL + "/api/v1/nodes")
	if err != nil {
		t.Fatalf("GET /api/v1/nodes: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 before setup, got %d", resp.StatusCode)
	}

	spaResp, err := client.Get(httpSrv.URL + "/setup")
	if err != nil {
		t.Fatalf("GET /setup: %v", err)
	}
	_ = spaResp.Body.Close()
	if spaResp.StatusCode != http.StatusOK {
		t.Fatalf("expected embedded SPA 200 on /setup, got %d", spaResp.StatusCode)
	}

	// 2. 跨站 Origin 写请求必须被 403 拦截
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon Prod",
		PublicViewMode: "spatial",
	})
	csrfReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/setup", bytes.NewReader(setupBody))
	csrfReq.Header.Set("Origin", "https://evil.attacker.example")
	csrfReq.Header.Set("Content-Type", "application/json")
	csrfResp, err := client.Do(csrfReq)
	if err != nil {
		t.Fatalf("csrf setup req: %v", err)
	}
	_ = csrfResp.Body.Close()
	if csrfResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin POST, got %d", csrfResp.StatusCode)
	}

	// 3. 合法同源首次初始化 /api/v1/setup
	setupReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/setup", bytes.NewReader(setupBody))
	setupReq.Header.Set("Origin", httpSrv.URL)
	setupReq.Header.Set("Content-Type", "application/json")
	setupResp, err := client.Do(setupReq)
	if err != nil {
		t.Fatalf("setup req: %v", err)
	}
	if setupResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 on initial setup, got %d", setupResp.StatusCode)
	}
	var setupEnv protocol.ApiResponse[struct {
		EnrollToken string `json:"enroll_token"`
	}]
	if err := json.NewDecoder(setupResp.Body).Decode(&setupEnv); err != nil {
		t.Fatalf("decode setup: %v", err)
	}
	cookies := setupResp.Cookies()
	_ = setupResp.Body.Close()
	if setupEnv.Data.EnrollToken == "" || len(cookies) == 0 {
		t.Fatalf("expected enroll_token and session cookie")
	}

	// 重复调用 /api/v1/setup 必须返回 409 CONFLICT
	dupResp, err := client.Post(httpSrv.URL+"/api/v1/setup", "application/json", bytes.NewReader(setupBody))
	if err != nil {
		t.Fatalf("dup setup: %v", err)
	}
	_ = dupResp.Body.Close()
	if dupResp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate setup, got %d", dupResp.StatusCode)
	}

	// 4. 验证 /ws/stream 权限隔离：匿名访客连接不得收到后台操作审计事件，已认证管理员连接必须收到
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	pubStream, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/stream", http.Header{"Origin": []string{httpSrv.URL}})
	if err != nil {
		t.Fatalf("dial public stream: %v", err)
	}
	defer pubStream.Close()

	adminHeader := http.Header{
		"Origin": []string{httpSrv.URL},
		"Cookie": []string{cookies[0].Name + "=" + cookies[0].Value},
	}
	adminStream, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/stream", adminHeader)
	if err != nil {
		t.Fatalf("dial admin stream: %v", err)
	}
	defer adminStream.Close()

	// 5. Agent 通过 /ws/agent 携带动态 enroll_token 自注册并上报遥测（触发 node.enroll 审计日志）
	agentWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial agent ws: %v", err)
	}
	defer agentWS.Close()

	if err := agentWS.WriteJSON(protocol.AgentHello{
		Type:        "agent.hello",
		EnrollToken: setupEnv.Data.EnrollToken,
		Name:        "tokyo-edge-01",
		Group:       "prod",
		Tags:        []string{"asia", "edge"},
		Region:      "JP",
		OS:          "linux",
		Arch:        "amd64",
		CPUCores:    4,
		MemTotal:    8 * 1024 * 1024 * 1024,
		DiskTotal:   80 * 1024 * 1024 * 1024,
		IPv4:        "203.0.113.42",
	}); err != nil {
		t.Fatalf("write hello: %v", err)
	}

	var welcome protocol.AgentWelcome
	if err := agentWS.ReadJSON(&welcome); err != nil {
		t.Fatalf("read welcome: %v", err)
	}
	if welcome.NodeID == "" || welcome.NodeToken == "" {
		t.Fatalf("expected issued node_id & node_token: %+v", welcome)
	}

	// 读取立即下发的 config.sync
	var syncMsg protocol.ConfigSyncMessage
	if err := agentWS.ReadJSON(&syncMsg); err != nil || syncMsg.Type != "config.sync" {
		t.Fatalf("expected config.sync, got err=%v msg=%+v", err, syncMsg)
	}

	// 上报两次遥测，验证月度流量账本累加与公开页 IP 脱敏
	_ = agentWS.WriteJSON(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: syncMsg.ConfigVersion,
		Live:          protocol.LiveSnapshot{CPU: 22.5, NetTotalIn: 1000, NetTotalOut: 2000},
	})
	_ = agentWS.WriteJSON(protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: syncMsg.ConfigVersion,
		Live:          protocol.LiveSnapshot{CPU: 24.0, NetTotalIn: 2500, NetTotalOut: 4000},
	})
	time.Sleep(50 * time.Millisecond)

	// 管理员 stream 应能读到 audit 消息；公开 stream 在短超时内绝不应收到 audit 消息
	_ = adminStream.SetReadDeadline(time.Now().Add(1 * time.Second))
	gotAdminAudit := false
	for i := 0; i < 4; i++ {
		var sm protocol.StreamMessage
		if err := adminStream.ReadJSON(&sm); err != nil {
			break
		}
		if sm.Type == "audit" {
			gotAdminAudit = true
			break
		}
	}
	if !gotAdminAudit {
		t.Fatalf("expected authenticated stream client to receive audit frame")
	}

	_ = pubStream.SetReadDeadline(time.Now().Add(120 * time.Millisecond))
	for {
		var sm protocol.StreamMessage
		if err := pubStream.ReadJSON(&sm); err != nil {
			break
		}
		if sm.Type == "audit" {
			t.Fatalf("SECURITY LEAK: unauthenticated public stream received audit log!")
		}
	}

	// 公开访客请求 GET /api/v1/nodes 应看到脱敏 IP (203.xx.xx.42) 与开机累计流量 (2500 + 4000 = 6500)
	pubNodesResp, err := client.Get(httpSrv.URL + "/api/v1/nodes")
	if err != nil {
		t.Fatalf("public list nodes: %v", err)
	}
	var pubNodes protocol.ApiResponse[[]protocol.NodeItem]
	_ = json.NewDecoder(pubNodesResp.Body).Decode(&pubNodes)
	_ = pubNodesResp.Body.Close()
	if len(pubNodes.Data) != 1 {
		t.Fatalf("expected 1 node, got %d", len(pubNodes.Data))
	}
	if pubNodes.Data[0].IPv4 != "203.xx.xx.42" {
		t.Fatalf("expected masked IP 203.xx.xx.42, got %s", pubNodes.Data[0].IPv4)
	}
	if pubNodes.Data[0].QuotaUsed != 6500 {
		t.Fatalf("expected monthly ledger QuotaUsed=6500, got %d", pubNodes.Data[0].QuotaUsed)
	}

	// 6. 登录防爆破限流验证：连续 5 次错误密码后第 6 次必须返回 429
	badBody := []byte(`{"username":"admin","password":"wrongpassword"}`)
	for i := 0; i < 5; i++ {
		r, err := client.Post(httpSrv.URL+"/api/v1/auth/login", "application/json", bytes.NewReader(badBody))
		if err != nil {
			t.Fatalf("bad login %d: %v", i, err)
		}
		_ = r.Body.Close()
	}
	lockedResp, err := client.Post(httpSrv.URL+"/api/v1/auth/login", "application/json", bytes.NewReader(badBody))
	if err != nil {
		t.Fatalf("locked login: %v", err)
	}
	_ = lockedResp.Body.Close()
	if lockedResp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after 5 failed logins, got %d", lockedResp.StatusCode)
	}
}

func TestTrustedProxiesClientIPAndHTTPS(t *testing.T) {
	apiSrv, _, cleanup := newTestControlPlane(t)
	defer cleanup()

	// Without trusted proxies, spoofed XFF / X-Forwarded-Proto are ignored
	req := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
	req.RemoteAddr = "198.51.100.2:4321"
	req.Header.Set("X-Forwarded-For", "1.2.3.4")
	req.Header.Set("X-Real-IP", "5.6.7.8")
	req.Header.Set("X-Forwarded-Proto", "https")
	if got := apiSrv.clientIP(req); got != "198.51.100.2" {
		t.Fatalf("expected RemoteAddr when untrusted, got %s", got)
	}
	if apiSrv.isHTTPSRequest(req) {
		t.Fatalf("expected X-Forwarded-Proto ignored when untrusted")
	}

	// Configure trusted proxies CIDR
	if err := apiSrv.SetTrustedProxies([]string{"10.0.0.0/8", "127.0.0.1"}); err != nil {
		t.Fatalf("SetTrustedProxies: %v", err)
	}
	if err := apiSrv.SetTrustedProxies([]string{"invalid-cidr"}); err == nil {
		t.Fatalf("expected error on invalid trusted proxy")
	}
	_ = apiSrv.SetTrustedProxies([]string{"10.0.0.0/8", "127.0.0.1/32"})

	// Request from trusted proxy extracts real client IP (skipping trusted hops from right) and honors X-Forwarded-Proto
	req2 := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
	req2.RemoteAddr = "10.0.0.5:9999"
	req2.Header.Set("X-Forwarded-For", "203.0.113.9, 10.0.0.2")
	req2.Header.Set("X-Forwarded-Proto", "https")
	if got := apiSrv.clientIP(req2); got != "203.0.113.9" {
		t.Fatalf("expected 203.0.113.9 from XFF, got %s", got)
	}
	if !apiSrv.isHTTPSRequest(req2) {
		t.Fatalf("expected HTTPS=true from trusted proxy")
	}

	// X-Real-IP fallback from trusted proxy
	req3 := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
	req3.RemoteAddr = "127.0.0.1:8080"
	req3.Header.Set("X-Real-IP", "198.51.100.77")
	if got := apiSrv.clientIP(req3); got != "198.51.100.77" {
		t.Fatalf("expected X-Real-IP 198.51.100.77, got %s", got)
	}

	// Untrusted source still ignored even after configuring trustedProxies
	req4 := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
	req4.RemoteAddr = "203.0.113.200:1234"
	req4.Header.Set("X-Forwarded-For", "1.1.1.1")
	req4.Header.Set("X-Forwarded-Proto", "https")
	if got := apiSrv.clientIP(req4); got != "203.0.113.200" {
		t.Fatalf("expected spoofed XFF ignored from untrusted IP, got %s", got)
	}
	if apiSrv.isHTTPSRequest(req4) {
		t.Fatalf("expected spoofed X-Forwarded-Proto ignored from untrusted IP")
	}
}

func TestLoginRateLimiterEvictionAndCap(t *testing.T) {
	limiter := newLoginRateLimiter(50)
	base := time.Now()
	for i := 0; i < 200; i++ {
		ip := "192.0.2." + string(rune('a'+(i%26))) + string(rune('0'+(i/26)))
		limiter.recordFailure(ip, base.Add(time.Duration(i)*time.Millisecond))
	}
	if sz := limiter.size(); sz > 50 {
		t.Fatalf("expected limiter size <= 50, got %d", sz)
	}
	removed := limiter.evictExpired(base.Add(2 * time.Minute))
	if removed == 0 || limiter.size() != 0 {
		t.Fatalf("expected all expired entries evicted, removed=%d size=%d", removed, limiter.size())
	}
}

func TestStreamDisconnectOnLogoutAndM5M6APIs(t *testing.T) {
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	client := &http.Client{Timeout: 5 * time.Second}

	// Setup
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon M6",
	})
	setupResp, err := client.Post(httpSrv.URL+"/api/v1/setup", "application/json", bytes.NewReader(setupBody))
	if err != nil || setupResp.StatusCode != http.StatusCreated {
		t.Fatalf("setup failed: resp=%v err=%v", setupResp, err)
	}
	var setupEnv protocol.ApiResponse[struct {
		EnrollToken string `json:"enroll_token"`
		CSRFToken   string `json:"csrf_token"`
	}]
	_ = json.NewDecoder(setupResp.Body).Decode(&setupEnv)
	cookies := setupResp.Cookies()
	csrfToken := setupEnv.Data.CSRFToken
	_ = setupResp.Body.Close()

	doAuthReq := func(method, path string, body any) *http.Response {
		t.Helper()
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, httpSrv.URL+path, rdr)
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("X-Beacon-Request", "1")
		if isMutatingMethod(method) {
			req.Header.Set(csrfHeaderName, csrfToken)
		}
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(cookies[0])
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// M5 E4: GET /install.sh (valid flags, release asset naming, and Host header sanitization)
	instResp, err := client.Get(httpSrv.URL + "/install.sh")
	if err != nil || instResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /install.sh failed: %v", err)
	}
	var instBuf bytes.Buffer
	_, _ = instBuf.ReadFrom(instResp.Body)
	_ = instResp.Body.Close()
	scriptText := instBuf.String()
	if !strings.Contains(scriptText, "#!/bin/sh") ||
		!strings.Contains(scriptText, `ASSET_NAME="beacon-agent-${OS}-${ARCH}"`) ||
		!strings.Contains(scriptText, `-token ${TOKEN}`) ||
		!strings.Contains(scriptText, `-state ${DATA_DIR}/agent.json`) {
		t.Fatalf("unexpected /install.sh content")
	}
	// Crafted Host header must not inject shell metacharacters into SERVER="..."
	badHostReq := httptest.NewRequest(http.MethodGet, "http://example.com/install.sh", nil)
	badHostReq.Host = `evil.com";id;#`
	badHostRec := httptest.NewRecorder()
	apiSrv.Handler().ServeHTTP(badHostRec, badHostReq)
	if !strings.Contains(badHostRec.Body.String(), `SERVER=""`) {
		t.Fatalf("expected crafted Host header to be sanitized to empty SERVER, got: %s", badHostRec.Body.String()[:120])
	}

	// Connect an agent with version "v1.1.0"
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	agentWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial agent ws: %v", err)
	}
	defer agentWS.Close()
	_ = agentWS.WriteJSON(protocol.AgentHello{
		Type:        "agent.hello",
		EnrollToken: setupEnv.Data.EnrollToken,
		Name:        "edge-sg-1",
		Group:       "prod",
		Region:      "SG",
		Version:     "v1.1.0",
	})
	var welcome protocol.AgentWelcome
	_ = agentWS.ReadJSON(&welcome)
	var syncMsg protocol.ConfigSyncMessage
	_ = agentWS.ReadJSON(&syncMsg)

	// Verify agent_version appears in GET /api/v1/nodes
	nodesResp := doAuthReq(http.MethodGet, "/api/v1/nodes", nil)
	var nodesEnv protocol.ApiResponse[[]protocol.NodeItem]
	_ = json.NewDecoder(nodesResp.Body).Decode(&nodesEnv)
	_ = nodesResp.Body.Close()
	if len(nodesEnv.Data) != 1 || nodesEnv.Data[0].AgentVersion != "v1.1.0" {
		t.Fatalf("expected AgentVersion=v1.1.0, got %+v", nodesEnv.Data)
	}
	nodeID := welcome.NodeID

	// M6 F1: PUT /api/v1/nodes/{id}
	putNodeResp := doAuthReq(http.MethodPut, "/api/v1/nodes/"+nodeID, map[string]any{
		"name":              "edge-sg-renamed",
		"region":            "SG-1",
		"price":             19.9,
		"currency":          "USD",
		"billing_cycle":     30,
		"expired_at":        time.Now().Add(15 * 24 * time.Hour).Unix(),
		"traffic_limit":     1073741824,
		"traffic_limit_type": "sum",
		"traffic_reset_day": 10,
	})
	if putNodeResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/v1/nodes/{id} status=%d", putNodeResp.StatusCode)
	}
	_ = putNodeResp.Body.Close()

	// M4 P4 + M6 F4: Create probe, PUT probe, enqueue probe point, GET /api/v1/probes/{id}/matrix
	createProbeResp := doAuthReq(http.MethodPost, "/api/v1/probes", map[string]any{
		"name": "SG TCP", "kind": "tcp", "target": "1.1.1.1:443", "interval_sec": 30, "timeout_ms": 2000,
		"selector": map[string]any{"groups": []string{"prod"}, "tags": []string{}},
	})
	var createdProbe protocol.ApiResponse[protocol.ProbeTask]
	_ = json.NewDecoder(createProbeResp.Body).Decode(&createdProbe)
	_ = createProbeResp.Body.Close()
	probeID := createdProbe.Data.ID

	putProbeResp := doAuthReq(http.MethodPut, "/api/v1/probes/"+probeID, map[string]any{
		"name": "SG TCP v2", "kind": "tcp", "target": "8.8.8.8:443", "interval_sec": 45, "timeout_ms": 2500,
		"selector": map[string]any{"groups": []string{"prod"}, "tags": []string{}}, "enabled": true,
	})
	if putProbeResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/v1/probes/{id} status=%d", putProbeResp.StatusCode)
	}
	_ = putProbeResp.Body.Close()

	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: probeID, TS: time.Now().Unix(), LatencyMs: 18.5})
	matrixResp := doAuthReq(http.MethodGet, "/api/v1/probes/"+probeID+"/matrix", nil)
	var matrixEnv protocol.ApiResponse[[]protocol.ProbeMatrixItem]
	_ = json.NewDecoder(matrixResp.Body).Decode(&matrixEnv)
	_ = matrixResp.Body.Close()
	if len(matrixEnv.Data) != 1 || matrixEnv.Data[0].NodeID != nodeID || matrixEnv.Data[0].AvgMs != 18.5 {
		t.Fatalf("unexpected probe matrix: %+v", matrixEnv.Data)
	}

	// M6 F2/F3/F4: Create + PUT alert rule with expire_days & probe_task_id
	createRuleResp := doAuthReq(http.MethodPost, "/api/v1/alerts/rules", map[string]any{
		"name": "Expiry", "metric": "expire_days", "operator": "lte", "threshold": 7, "duration_sec": 0,
		"selector": map[string]any{"groups": []string{"prod"}, "tags": []string{}}, "channel_ids": []string{},
	})
	if createRuleResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST alert rule status=%d", createRuleResp.StatusCode)
	}
	var createdRule protocol.ApiResponse[protocol.AlertRule]
	_ = json.NewDecoder(createRuleResp.Body).Decode(&createdRule)
	_ = createRuleResp.Body.Close()

	putRuleResp := doAuthReq(http.MethodPut, "/api/v1/alerts/rules/"+createdRule.Data.ID, map[string]any{
		"name": "Expiry v2", "metric": "expire_days", "operator": "lte", "threshold": 14, "duration_sec": 0,
		"selector": map[string]any{"groups": []string{"prod"}, "tags": []string{}}, "channel_ids": []string{"ch-1"},
		"probe_task_id": probeID, "notify_recovery": true, "enabled": true,
	})
	if putRuleResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT alert rule status=%d", putRuleResp.StatusCode)
	}
	_ = putRuleResp.Body.Close()

	// M6 F6: Create + PUT channel (blank secret keeps existing)
	createChResp := doAuthReq(http.MethodPost, "/api/v1/alerts/channels", map[string]any{
		"name": "Hook", "kind": "webhook",
		"config": map[string]any{"webhook_url": "https://example.com/hook", "webhook_secret": "keep-me"},
	})
	var createdCh protocol.ApiResponse[protocol.NotificationChannel]
	_ = json.NewDecoder(createChResp.Body).Decode(&createdCh)
	_ = createChResp.Body.Close()

	putChResp := doAuthReq(http.MethodPut, "/api/v1/alerts/channels/"+createdCh.Data.ID, map[string]any{
		"name": "Hook v2",
		"config": map[string]any{"webhook_url": "https://example.com/hook2", "webhook_secret": ""},
	})
	if putChResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT channel status=%d", putChResp.StatusCode)
	}
	_ = putChResp.Body.Close()
	rec, _ := apiSrv.core.GetChannelWithConfig(createdCh.Data.ID)
	if rec == nil || rec.Config.WebhookSecret != "keep-me" {
		t.Fatalf("expected blank secret to preserve keep-me, got %+v", rec)
	}

	// M6 A2: POST /api/v1/nodes/{id}/upgrade sends agent.upgrade frame to connected agent
	validSHA := strings.Repeat("a", 64)
	upgResp := doAuthReq(http.MethodPost, "/api/v1/nodes/"+nodeID+"/upgrade", map[string]any{
		"version": "v1.2.0", "url": "https://example.com/beacon-agent", "sha256": validSHA,
	})
	if upgResp.StatusCode != http.StatusOK {
		t.Fatalf("POST upgrade status=%d", upgResp.StatusCode)
	}
	_ = upgResp.Body.Close()

	_ = agentWS.SetReadDeadline(time.Now().Add(2 * time.Second))
	var gotUpgrade bool
	for i := 0; i < 6; i++ {
		var upgMsg protocol.AgentUpgradeMessage
		if err := agentWS.ReadJSON(&upgMsg); err != nil {
			t.Fatalf("read agent ws frame %d: %v", i, err)
		}
		if upgMsg.Type == "agent.upgrade" {
			if upgMsg.Version != "v1.2.0" || upgMsg.SHA256 != validSHA {
				t.Fatalf("unexpected agent.upgrade payload: %+v", upgMsg)
			}
			gotUpgrade = true
			break
		}
	}
	if !gotUpgrade {
		t.Fatalf("did not receive agent.upgrade over WS")
	}

	// M6 F7: GET /api/v1/audit-logs cursor pagination + CSV export
	auditResp := doAuthReq(http.MethodGet, "/api/v1/audit-logs?limit=2&actor=admin", nil)
	var auditPage protocol.ApiResponse[protocol.AuditLogPage]
	_ = json.NewDecoder(auditResp.Body).Decode(&auditPage)
	_ = auditResp.Body.Close()
	if len(auditPage.Data.Items) != 2 || !auditPage.Data.HasMore || auditPage.Data.NextCursor == 0 {
		t.Fatalf("unexpected audit page: %+v", auditPage.Data)
	}
	csvResp := doAuthReq(http.MethodGet, "/api/v1/audit-logs?format=csv", nil)
	var csvBuf bytes.Buffer
	_, _ = csvBuf.ReadFrom(csvResp.Body)
	_ = csvResp.Body.Close()
	if csvResp.StatusCode != http.StatusOK || !strings.Contains(csvResp.Header.Get("Content-Type"), "text/csv") || !strings.Contains(csvBuf.String(), "id,created_at,actor,action") {
		t.Fatalf("unexpected CSV response: status=%d ct=%s", csvResp.StatusCode, csvResp.Header.Get("Content-Type"))
	}

	// M4 S6: Logout closes matching /ws/stream connection
	streamWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/stream", http.Header{
		"Origin": []string{httpSrv.URL},
		"Cookie": []string{cookies[0].Name + "=" + cookies[0].Value},
	})
	if err != nil {
		t.Fatalf("dial admin stream: %v", err)
	}
	defer streamWS.Close()
	time.Sleep(30 * time.Millisecond)

	logoutResp := doAuthReq(http.MethodPost, "/api/v1/auth/logout", nil)
	_ = logoutResp.Body.Close()
	if logoutResp.StatusCode != http.StatusOK {
		t.Fatalf("logout status=%d", logoutResp.StatusCode)
	}

	_ = streamWS.SetReadDeadline(time.Now().Add(1 * time.Second))
	if _, _, err := streamWS.ReadMessage(); err == nil {
		t.Fatalf("expected /ws/stream to be closed on logout")
	}
}

func TestEmailChannelValidationAndTestErrorSanitization(t *testing.T) {
	srv, _, sessToken := newM13TestServer(t)
	csrfToken := fetchTestCSRFToken(t, srv.Handler(), sessToken)

	doReq := func(method, path string, payload any) *httptest.ResponseRecorder {
		var body bytes.Buffer
		if payload != nil {
			_ = json.NewEncoder(&body).Encode(payload)
		}
		req := httptest.NewRequest(method, "http://localhost:8080"+path, &body)
		req.Host = "localhost:8080"
		req.Header.Set("Origin", "http://localhost:8080")
		req.Header.Set("X-Beacon-Request", "1")
		req.Header.Set(csrfHeaderName, csrfToken)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessToken})
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}

	// 1. Create email channel rejects CRLF, control chars, and invalid email addresses
	invalidCreates := []struct {
		name string
		cfg  map[string]any
	}{
		{"CRLF in smtp_host", map[string]any{"smtp_host": "smtp.example.com\r\n", "to_addr": "ops@example.com"}},
		{"CRLF in from_addr", map[string]any{"smtp_host": "smtp.example.com", "from_addr": "a@example.com\r\nBcc: b@example.com", "to_addr": "ops@example.com"}},
		{"invalid from_addr", map[string]any{"smtp_host": "smtp.example.com", "from_addr": "not-an-email", "to_addr": "ops@example.com"}},
		{"CRLF in to_addr", map[string]any{"smtp_host": "smtp.example.com", "to_addr": "ops@example.com\nBcc: evil@example.com"}},
		{"invalid address in multi-recipient to_addr", map[string]any{"smtp_host": "smtp.example.com", "to_addr": "ops@example.com, bad-email"}},
		{"LF in smtp_user", map[string]any{"smtp_host": "smtp.example.com", "smtp_user": "user\n@example.com", "to_addr": "ops@example.com"}},
	}
	for _, tc := range invalidCreates {
		rec := doReq(http.MethodPost, "/api/v1/alerts/channels", map[string]any{
			"name":   "Email-" + tc.name,
			"kind":   "email",
			"config": tc.cfg,
		})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("create (%s): expected 400, got %d: %s", tc.name, rec.Code, rec.Body.String())
		}
	}

	// 2. Create valid multi-recipient email channel succeeds
	createRec := doReq(http.MethodPost, "/api/v1/alerts/channels", map[string]any{
		"name": "Ops Mail",
		"kind": "email",
		"config": map[string]any{
			"smtp_host": "127.0.0.1",
			"smtp_port": 2525,
			"from_addr": "alerts@example.com",
			"to_addr":   "ops@example.com, oncall@example.com",
		},
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for valid email channel, got %d: %s", createRec.Code, createRec.Body.String())
	}
	var created protocol.ApiResponse[protocol.NotificationChannel]
	if err := json.NewDecoder(createRec.Body).Decode(&created); err != nil {
		t.Fatalf("decode created channel: %v", err)
	}
	chID := created.Data.ID

	// 3. Update email channel (with kind omitted) rejects CRLF / invalid email, allows valid partial update
	badPut := doReq(http.MethodPut, "/api/v1/alerts/channels/"+chID, map[string]any{
		"name": "Ops Mail",
		"config": map[string]any{
			"to_addr": "ops@example.com\r\nBcc: evil@example.com",
		},
	})
	if badPut.Code != http.StatusBadRequest {
		t.Fatalf("PUT with CRLF to_addr: expected 400, got %d: %s", badPut.Code, badPut.Body.String())
	}

	badPutEmail := doReq(http.MethodPut, "/api/v1/alerts/channels/"+chID, map[string]any{
		"name": "Ops Mail",
		"config": map[string]any{
			"from_addr": "invalid-email",
		},
	})
	if badPutEmail.Code != http.StatusBadRequest {
		t.Fatalf("PUT with invalid from_addr: expected 400, got %d: %s", badPutEmail.Code, badPutEmail.Body.String())
	}

	okPartialPut := doReq(http.MethodPut, "/api/v1/alerts/channels/"+chID, map[string]any{
		"name": "Ops Mail Renamed",
		"config": map[string]any{
			"smtp_host": "127.0.0.1",
			"smtp_port": 2525,
			"from_addr": "alerts@example.com",
			"to_addr":   "ops@example.com, oncall@example.com",
		},
	})
	if okPartialPut.Code != http.StatusOK {
		t.Fatalf("valid PUT email channel: expected 200, got %d: %s", okPartialPut.Code, okPartialPut.Body.String())
	}

	// 4. Test channel against loopback IP when private webhooks are disallowed -> 400 SSRF category, no IP leak
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prevAllow := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(false)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prevAllow) })

	ssrfTestRec := doReq(http.MethodPost, "/api/v1/alerts/channels/"+chID+"/test", nil)
	if ssrfTestRec.Code != http.StatusBadRequest {
		t.Fatalf("SSRF test channel: expected 400, got %d: %s", ssrfTestRec.Code, ssrfTestRec.Body.String())
	}
	ssrfBody := ssrfTestRec.Body.String()
	if !strings.Contains(ssrfBody, "安全策略拦截") {
		t.Fatalf("expected SSRF safe category message, got: %s", ssrfBody)
	}
	if strings.Contains(ssrfBody, "127.0.0.1") {
		t.Fatalf("response must not leak internal target IP: %s", ssrfBody)
	}

	// 5. Test channel against local TCP listener returning secret banner + 550 error -> no banner leak
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen fake smtp: %v", err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		_, _ = conn.Write([]byte("220 internal-secret-banner-XYZ123 ESMTP\r\n"))
		r := bufio.NewReader(conn)
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			upper := strings.ToUpper(strings.TrimSpace(line))
			if strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO") {
				_, _ = conn.Write([]byte("250-internal-secret-banner-XYZ123\r\n250 OK\r\n"))
			} else {
				_, _ = conn.Write([]byte("550 5.1.1 SECRET-REMOTE-BANNER-LEAK\r\n"))
				return
			}
		}
	}()
	tcpPort := ln.Addr().(*net.TCPAddr).Port

	netutil.SetAllowPrivateWebhooks(true)
	updPort := doReq(http.MethodPut, "/api/v1/alerts/channels/"+chID, map[string]any{
		"name": "Ops Mail Banner Test",
		"config": map[string]any{
			"smtp_host": "127.0.0.1",
			"smtp_port": tcpPort,
			"from_addr": "alerts@example.com",
			"to_addr":   "ops@example.com",
		},
	})
	if updPort.Code != http.StatusOK {
		t.Fatalf("update port: expected 200, got %d: %s", updPort.Code, updPort.Body.String())
	}

	bannerTestRec := doReq(http.MethodPost, "/api/v1/alerts/channels/"+chID+"/test", nil)
	if bannerTestRec.Code != http.StatusBadRequest {
		t.Fatalf("banner test channel: expected 400, got %d: %s", bannerTestRec.Code, bannerTestRec.Body.String())
	}
	bannerBody := bannerTestRec.Body.String()
	if strings.Contains(bannerBody, "internal-secret-banner-XYZ123") || strings.Contains(bannerBody, "SECRET-REMOTE-BANNER-LEAK") {
		t.Fatalf("handleTestChannel leaked raw remote SMTP banner: %s", bannerBody)
	}
	if !strings.Contains(bannerBody, "SMTP 服务器拒绝请求") {
		t.Fatalf("expected safe SMTP rejection category message, got: %s", bannerBody)
	}
}

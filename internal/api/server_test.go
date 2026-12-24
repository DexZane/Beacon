package api

import (
	"bufio"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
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

func waitForPreAuthTotal(t *testing.T, tracker *wsConnTracker, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		tracker.mu.Lock()
		got := tracker.total
		tracker.mu.Unlock()
		if got == want {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	tracker.mu.Lock()
	got := tracker.total
	tracker.mu.Unlock()
	t.Fatalf("timed out waiting for agentPreAuthTracker.total=%d, got %d", want, got)
}

func setupTestServerForAgentWS(t *testing.T) (*Server, *httptest.Server, string, func()) {
	t.Helper()
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon PreAuth Test",
		PublicViewMode: "spatial",
	})
	setupReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/setup", bytes.NewReader(setupBody))
	setupReq.Header.Set("Origin", httpSrv.URL)
	setupReq.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 5 * time.Second}
	setupResp, err := client.Do(setupReq)
	if err != nil {
		cleanup()
		t.Fatalf("setup req: %v", err)
	}
	defer setupResp.Body.Close()
	if setupResp.StatusCode != http.StatusCreated {
		cleanup()
		t.Fatalf("expected 201 on setup, got %d", setupResp.StatusCode)
	}
	var setupEnv protocol.ApiResponse[struct {
		EnrollToken string `json:"enroll_token"`
	}]
	if err := json.NewDecoder(setupResp.Body).Decode(&setupEnv); err != nil || setupEnv.Data.EnrollToken == "" {
		cleanup()
		t.Fatalf("decode setup response: err=%v token=%q", err, setupEnv.Data.EnrollToken)
	}
	return apiSrv, httpSrv, setupEnv.Data.EnrollToken, cleanup
}

func TestAgentWSPreAuthRateLimitAndSlotRelease(t *testing.T) {
	apiSrv, httpSrv, enrollToken, cleanup := setupTestServerForAgentWS(t)
	defer cleanup()

	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")

	// 1. Open defaultAgentPreAuthMaxPerIP idle unauthenticated /ws/agent connections.
	idleConns := make([]*websocket.Conn, 0, defaultAgentPreAuthMaxPerIP)
	for i := 0; i < defaultAgentPreAuthMaxPerIP; i++ {
		c, resp, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
		if err != nil {
			status := 0
			if resp != nil {
				status = resp.StatusCode
			}
			t.Fatalf("idle dial #%d failed (status=%d): %v", i+1, status, err)
		}
		idleConns = append(idleConns, c)
	}
	defer func() {
		for _, c := range idleConns {
			_ = c.Close()
		}
	}()

	// Next connection from the same IP must be rejected with HTTP 429 before upgrade.
	extraConn, extraResp, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err == nil {
		_ = extraConn.Close()
		t.Fatalf("expected 429 when exceeding per-IP pre-auth limit (%d), but upgrade succeeded", defaultAgentPreAuthMaxPerIP)
	}
	if extraResp == nil || extraResp.StatusCode != http.StatusTooManyRequests {
		gotStatus := 0
		if extraResp != nil {
			gotStatus = extraResp.StatusCode
		}
		t.Fatalf("expected HTTP 429, got %d (err=%v)", gotStatus, err)
	}
	var errEnv protocol.ApiResponse[any]
	if decErr := json.NewDecoder(extraResp.Body).Decode(&errEnv); decErr != nil {
		t.Fatalf("decode 429 response: %v", decErr)
	}
	_ = extraResp.Body.Close()
	if errEnv.Error == nil || errEnv.Error.Code != protocol.ErrTooManyRequests {
		t.Fatalf("expected error code %s, got %+v", protocol.ErrTooManyRequests, errEnv.Error)
	}

	// Saturating /ws/agent pre-auth slots must NOT starve /ws/stream (separate wsTracker).
	streamConn, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/stream", http.Header{"Origin": []string{httpSrv.URL}})
	if err != nil {
		t.Fatalf("expected /ws/stream to succeed while /ws/agent pre-auth tracker is full: %v", err)
	}
	_ = streamConn.Close()

	// 2. Closing one idle /ws/agent connection releases its pre-auth slot.
	_ = idleConns[0].Close()
	idleConns = idleConns[1:]
	waitForPreAuthTotal(t, apiSrv.agentPreAuthTracker, defaultAgentPreAuthMaxPerIP-1)

	replacement, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("expected new /ws/agent dial to succeed after closing one idle conn: %v", err)
	}
	idleConns = append(idleConns, replacement)

	// Close all idle connections and verify tracker drains to 0.
	for _, c := range idleConns {
		_ = c.Close()
	}
	idleConns = nil
	waitForPreAuthTotal(t, apiSrv.agentPreAuthTracker, 0)

	// 3. Legitimate agents behind a shared IP release pre-auth slots immediately after
	// enrollment (ConsumeEnrollToken) and reconnect (FindNodeByToken), so more than
	// defaultAgentPreAuthMaxPerIP authenticated agents can stay connected concurrently.
	agentCount := defaultAgentPreAuthMaxPerIP + 2
	authedConns := make([]*websocket.Conn, 0, agentCount)
	nodeTokens := make([]string, 0, agentCount)
	for i := 0; i < agentCount; i++ {
		c, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
		if err != nil {
			t.Fatalf("enroll dial #%d failed: %v", i+1, err)
		}
		if err := c.WriteJSON(protocol.AgentHello{
			Type:        "agent.hello",
			EnrollToken: enrollToken,
			Name:        fmt.Sprintf("nat-node-%02d", i+1),
			Group:       "prod",
			OS:          "linux",
			Arch:        "amd64",
		}); err != nil {
			_ = c.Close()
			t.Fatalf("write enroll hello #%d: %v", i+1, err)
		}
		var welcome protocol.AgentWelcome
		if err := c.ReadJSON(&welcome); err != nil {
			_ = c.Close()
			t.Fatalf("read enroll welcome #%d: %v", i+1, err)
		}
		if welcome.NodeID == "" || welcome.NodeToken == "" {
			_ = c.Close()
			t.Fatalf("expected node_id & node_token on enroll #%d, got %+v", i+1, welcome)
		}
		authedConns = append(authedConns, c)
		nodeTokens = append(nodeTokens, welcome.NodeToken)
	}
	// All enrolled agents are still connected, yet pre-auth slots must all be released.
	waitForPreAuthTotal(t, apiSrv.agentPreAuthTracker, 0)

	// Close all enrolled connections, then reconnect all with their NodeTokens concurrently held open.
	for _, c := range authedConns {
		_ = c.Close()
	}
	reconnected := make([]*websocket.Conn, 0, agentCount)
	defer func() {
		for _, c := range reconnected {
			_ = c.Close()
		}
	}()
	for i, tok := range nodeTokens {
		c, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
		if err != nil {
			t.Fatalf("reconnect dial #%d failed: %v", i+1, err)
		}
		if err := c.WriteJSON(protocol.AgentHello{
			Type:      "agent.hello",
			NodeToken: tok,
			Name:      fmt.Sprintf("nat-node-%02d", i+1),
			Group:     "prod",
			OS:        "linux",
			Arch:      "amd64",
		}); err != nil {
			_ = c.Close()
			t.Fatalf("write reconnect hello #%d: %v", i+1, err)
		}
		var welcome protocol.AgentWelcome
		if err := c.ReadJSON(&welcome); err != nil {
			_ = c.Close()
			t.Fatalf("read reconnect welcome #%d: %v", i+1, err)
		}
		if welcome.NodeID == "" {
			_ = c.Close()
			t.Fatalf("expected node_id on reconnect #%d, got %+v", i+1, welcome)
		}
		reconnected = append(reconnected, c)
	}
	waitForPreAuthTotal(t, apiSrv.agentPreAuthTracker, 0)
}

func TestAgentWSPreAuthGlobalLimitWithTrustedProxy(t *testing.T) {
	apiSrv, httpSrv, _, cleanup := setupTestServerForAgentWS(t)
	defer cleanup()

	if err := apiSrv.SetTrustedProxies([]string{"127.0.0.1/32"}); err != nil {
		t.Fatalf("SetTrustedProxies: %v", err)
	}
	apiSrv.agentPreAuthTracker = newWSConnTracker(2, 3)

	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	dialFromIP := func(ip string) (*websocket.Conn, *http.Response, error) {
		return websocket.DefaultDialer.Dial(wsBase+"/ws/agent", http.Header{
			"X-Forwarded-For": []string{ip},
		})
	}

	c1, _, err := dialFromIP("198.51.100.1")
	if err != nil {
		t.Fatalf("ip1 conn1: %v", err)
	}
	defer c1.Close()

	c2, _, err := dialFromIP("198.51.100.1")
	if err != nil {
		t.Fatalf("ip1 conn2: %v", err)
	}
	defer c2.Close()

	// 3rd from same IP hits per-IP limit (2).
	if c, resp, err := dialFromIP("198.51.100.1"); err == nil {
		_ = c.Close()
		t.Fatalf("expected per-IP 429 for 198.51.100.1")
	} else if resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 for per-IP limit, got resp=%v err=%v", resp, err)
	}

	// 1st from second IP succeeds (global total = 3).
	c3, _, err := dialFromIP("198.51.100.2")
	if err != nil {
		t.Fatalf("ip2 conn1: %v", err)
	}
	defer c3.Close()

	// 1st from third IP hits global limit (3).
	if c, resp, err := dialFromIP("198.51.100.3"); err == nil {
		_ = c.Close()
		t.Fatalf("expected global 429 for 198.51.100.3")
	} else if resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 for global limit, got resp=%v err=%v", resp, err)
	}

	// Releasing one slot frees capacity for another IP.
	_ = c1.Close()
	waitForPreAuthTotal(t, apiSrv.agentPreAuthTracker, 2)

	c4, _, err := dialFromIP("198.51.100.3")
	if err != nil {
		t.Fatalf("expected ip3 conn1 to succeed after releasing a slot: %v", err)
	}
	_ = c4.Close()
}

func setupAdminSessionForTest(t *testing.T, httpURL string) ([]*http.Cookie, string) {
	t.Helper()
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon Probe Test",
		PublicViewMode: "spatial",
	})
	req, _ := http.NewRequest(http.MethodPost, httpURL+"/api/v1/setup", bytes.NewReader(setupBody))
	req.Header.Set("Origin", httpURL)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("setup req: %v", err)
	}
	var setupEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	_ = json.NewDecoder(resp.Body).Decode(&setupEnv)
	cookies := resp.Cookies()
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated || len(cookies) == 0 {
		t.Fatalf("setup failed: status=%d cookies=%d", resp.StatusCode, len(cookies))
	}
	return cookies, setupEnv.Data.CSRFToken
}

func TestHandleNodeProbesBatchingAndQueryCountRegression(t *testing.T) {
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	cookies, csrfToken := setupAdminSessionForTest(t, httpSrv.URL)
	doAuth := func(method, path string, body any) *http.Response {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, httpSrv.URL+path, rdr)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("X-Beacon-Request", "1")
		if isMutatingMethod(method) {
			req.Header.Set(csrfHeaderName, csrfToken)
		}
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// Enroll node in group "prod"
	nodeItem, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:  "node-batch",
		Group: "prod",
		Tags:  []string{"ap"},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	apiSrv.hub.InvalidateNodesCache()
	nodeID := nodeItem.ID

	baseTS := (time.Now().Unix() / 300) * 300
	fromTS := baseTS - 3600
	toTS := baseTS + 300

	// Helper to create a probe task
	createProbe := func(name, group string) string {
		resp := doAuth(http.MethodPost, "/api/v1/probes", map[string]any{
			"name": name, "kind": "tcp", "target": "1.1.1.1:443", "interval_sec": 30, "timeout_ms": 2000,
			"selector": map[string]any{"groups": []string{group}, "tags": []string{}},
		})
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("POST /api/v1/probes status=%d", resp.StatusCode)
		}
		var env protocol.ApiResponse[protocol.ProbeTask]
		_ = json.NewDecoder(resp.Body).Decode(&env)
		_ = resp.Body.Close()
		return env.Data.ID
	}

	// Clear default seeded probes so we can test 0 -> 1 -> 20 matching tasks cleanly.
	if existingProbes, err := apiSrv.core.ListProbes(); err == nil {
		for _, p := range existingProbes {
			_ = apiSrv.core.DeleteProbe(p.ID)
		}
	}

	// 0) With 0 matching probes, no SQLite query is issued.
	before0 := apiSrv.ts.ProbeQueryCount()
	resp0 := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d&step=60", nodeID, fromTS, toTS), nil)
	var env0 protocol.ApiResponse[[]protocol.ProbeSeries]
	_ = json.NewDecoder(resp0.Body).Decode(&env0)
	_ = resp0.Body.Close()
	if got := apiSrv.ts.ProbeQueryCount() - before0; got != 0 || len(env0.Data) != 0 {
		t.Fatalf("expected 0 queries and 0 series when no probes match, got queries=%d len=%d", got, len(env0.Data))
	}

	// 1) Start with 1 matching probe + 1 non-matching probe
	task1 := createProbe("Task-01", "prod")
	_ = createProbe("Other-Group", "staging")
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: task1, TS: baseTS + 10, LatencyMs: 20.0})
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: task1, TS: baseTS + 20, LatencyMs: -1})
	if err := apiSrv.ts.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	before1 := apiSrv.ts.ProbeQueryCount()
	resp1 := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d&step=60", nodeID, fromTS, toTS), nil)
	var env1 protocol.ApiResponse[[]protocol.ProbeSeries]
	_ = json.NewDecoder(resp1.Body).Decode(&env1)
	_ = resp1.Body.Close()
	if got := apiSrv.ts.ProbeQueryCount() - before1; got != 1 {
		t.Fatalf("expected 1 SQLite query for 1 matching task, got %d", got)
	}
	if len(env1.Data) != 1 || env1.Data[0].TaskID != task1 || env1.Data[0].AvgMs != 20.0 || env1.Data[0].LossPct != 50.0 {
		t.Fatalf("unexpected 1-task response: %+v", env1.Data)
	}

	// 2) Grow to 20 matching probes and verify SQLite query count stays constant at 1
	taskIDs := []string{task1}
	for i := 2; i <= 20; i++ {
		tid := createProbe(fmt.Sprintf("Task-%02d", i), "prod")
		taskIDs = append(taskIDs, tid)
		apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: tid, TS: baseTS + 10, LatencyMs: float64(10 * i)})
		apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: tid, TS: baseTS + 70, LatencyMs: -1})
	}
	if err := apiSrv.ts.Flush(); err != nil {
		t.Fatalf("Flush 20 tasks: %v", err)
	}

	// Determine expected ordering from core.ListProbes()
	allProbes, err := apiSrv.core.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes: %v", err)
	}
	wantOrder := make([]string, 0, 20)
	for _, p := range allProbes {
		if len(p.Selector.Groups) == 1 && p.Selector.Groups[0] == "prod" {
			wantOrder = append(wantOrder, p.ID)
		}
	}

	before20 := apiSrv.ts.ProbeQueryCount()
	resp20 := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d&step=60", nodeID, fromTS, toTS), nil)
	var env20 protocol.ApiResponse[[]protocol.ProbeSeries]
	_ = json.NewDecoder(resp20.Body).Decode(&env20)
	_ = resp20.Body.Close()
	if got := apiSrv.ts.ProbeQueryCount() - before20; got != 1 {
		t.Fatalf("regression: expected constant 1 SQLite query for 20 matching tasks, got %d", got)
	}
	if len(env20.Data) != 20 {
		t.Fatalf("expected 20 matching probe series, got %d", len(env20.Data))
	}
	// Verify task order matches ListProbes() and stats match
	for i, s := range env20.Data {
		if s.TaskID != wantOrder[i] {
			t.Fatalf("order mismatch at %d: got %s want %s", i, s.TaskID, wantOrder[i])
		}
		if s.LossPct != 50.0 {
			t.Fatalf("task %s loss_pct=%.1f want 50.0", s.TaskID, s.LossPct)
		}
	}

	// 3) Verify task_id filter still returns only the requested task in 1 query
	beforeFilter := apiSrv.ts.ProbeQueryCount()
	respFilter := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d&task_id=%s", nodeID, fromTS, toTS, taskIDs[5]), nil)
	var envFilter protocol.ApiResponse[[]protocol.ProbeSeries]
	_ = json.NewDecoder(respFilter.Body).Decode(&envFilter)
	_ = respFilter.Body.Close()
	if got := apiSrv.ts.ProbeQueryCount() - beforeFilter; got != 1 {
		t.Fatalf("expected 1 SQLite query for filtered task, got %d", got)
	}
	if len(envFilter.Data) != 1 || envFilter.Data[0].TaskID != taskIDs[5] {
		t.Fatalf("unexpected filtered task response: %+v", envFilter.Data)
	}
}

func TestHandleProbeMatrixJSONAndCSVParity(t *testing.T) {
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	cookies, csrfToken := setupAdminSessionForTest(t, httpSrv.URL)
	doAuth := func(method, path string, body any) *http.Response {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, httpSrv.URL+path, rdr)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("X-Beacon-Request", "1")
		if isMutatingMethod(method) {
			req.Header.Set(csrfHeaderName, csrfToken)
		}
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	enrollNode := func(name, group string) string {
		n, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
			Name:  name,
			Group: group,
		}, "127.0.0.1")
		if err != nil {
			t.Fatalf("EnrollNode %s: %v", name, err)
		}
		return n.ID
	}

	n1 := enrollNode("node-a", "prod")
	n2 := enrollNode("node-b", "prod")
	_ = enrollNode("node-other", "staging")
	apiSrv.hub.InvalidateNodesCache()

	probeResp := doAuth(http.MethodPost, "/api/v1/probes", map[string]any{
		"name": "Matrix TCP", "kind": "tcp", "target": "1.1.1.1:443", "interval_sec": 30, "timeout_ms": 2000,
		"selector": map[string]any{"groups": []string{"prod"}, "tags": []string{}},
	})
	if probeResp.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/v1/probes status=%d", probeResp.StatusCode)
	}
	var probeEnv protocol.ApiResponse[protocol.ProbeTask]
	_ = json.NewDecoder(probeResp.Body).Decode(&probeEnv)
	_ = probeResp.Body.Close()
	probeID := probeEnv.Data.ID

	baseTS := (time.Now().Unix() / 60) * 60
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: n1, TaskID: probeID, TS: baseTS + 5, LatencyMs: 10})
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: n1, TaskID: probeID, TS: baseTS + 25, LatencyMs: 30})
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: n1, TaskID: probeID, TS: baseTS + 65, LatencyMs: -1})
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: n2, TaskID: probeID, TS: baseTS + 10, LatencyMs: 25})
	if err := apiSrv.ts.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	// Unflushed buffered point for n1
	apiSrv.ts.EnqueueProbe(ts.ProbeRow{NodeID: n1, TaskID: probeID, TS: baseTS + 125, LatencyMs: 50})

	fromTS := baseTS
	toTS := baseTS + 180

	// JSON mode with step=60
	jsonResp := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d&step=60", probeID, fromTS, toTS), nil)
	var jsonEnv protocol.ApiResponse[[]protocol.ProbeMatrixItem]
	_ = json.NewDecoder(jsonResp.Body).Decode(&jsonEnv)
	_ = jsonResp.Body.Close()
	if len(jsonEnv.Data) != 2 {
		t.Fatalf("expected 2 matrix items, got %d", len(jsonEnv.Data))
	}
	byID := make(map[string]protocol.ProbeMatrixItem, len(jsonEnv.Data))
	for _, it := range jsonEnv.Data {
		byID[it.NodeID] = it
	}
	it1 := byID[n1]
	// n1 ok=[10,30,50] -> avg=30.0, jitter=(20+20)/2=20.0, p95=50.0, p99=50.0, loss=1/4=25.0, sample_count=4
	if it1.AvgMs != 30.0 || it1.JitterMs != 20.0 || it1.P95Ms != 50.0 || it1.P99Ms != 50.0 || it1.LossPct != 25.0 || it1.SampleCount != 4 {
		t.Fatalf("unexpected n1 JSON matrix stats: %+v", it1)
	}
	if len(it1.Points) != 3 || it1.Points[0].LatencyMs != 20.0 || it1.Points[1].LatencyMs != -1 || it1.Points[2].LatencyMs != 50.0 {
		t.Fatalf("unexpected n1 JSON downsampled points: %+v", it1.Points)
	}

	// CSV mode
	csvResp := doAuth(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d&format=csv", probeID, fromTS, toTS), nil)
	records, err := csv.NewReader(csvResp.Body).ReadAll()
	_ = csvResp.Body.Close()
	if err != nil {
		t.Fatalf("parse CSV: %v", err)
	}
	wantHeader := []string{"node_id", "node_name", "group", "status", "avg_ms", "p95_ms", "p99_ms", "jitter_ms", "loss_pct", "sample_count"}
	if len(records) != 3 || strings.Join(records[0], ",") != strings.Join(wantHeader, ",") {
		t.Fatalf("unexpected CSV records: %+v", records)
	}
	csvByID := make(map[string][]string)
	for _, rec := range records[1:] {
		csvByID[rec[0]] = rec
	}
	rec1 := csvByID[n1]
	if rec1[4] != "30.0" || rec1[5] != "50.0" || rec1[6] != "50.0" || rec1[7] != "20.0" || rec1[8] != "25.0" || rec1[9] != "4" {
		t.Fatalf("unexpected n1 CSV stats row: %+v", rec1)
	}
}

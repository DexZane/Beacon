package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/hub"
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

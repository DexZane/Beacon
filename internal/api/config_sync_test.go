package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

func setupAdminAndAgents(t *testing.T, count int) (*Server, string, []*http.Cookie, []string, []*websocket.Conn, func()) {
	t.Helper()
	apiSrv, httpSrv, cleanup := newTestControlPlane(t)
	client := &http.Client{Timeout: 5 * time.Second}

	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon Sync Test",
		PublicViewMode: "spatial",
	})
	setupReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/setup", bytes.NewReader(setupBody))
	setupReq.Header.Set("Origin", httpSrv.URL)
	setupReq.Header.Set("Content-Type", "application/json")
	setupResp, err := client.Do(setupReq)
	if err != nil {
		cleanup()
		t.Fatalf("setup: %v", err)
	}
	cookies := setupResp.Cookies()
	var setupEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			EnrollToken string `json:"enroll_token"`
		} `json:"data"`
	}
	_ = json.NewDecoder(setupResp.Body).Decode(&setupEnv)
	_ = setupResp.Body.Close()
	if setupResp.StatusCode != http.StatusCreated || !setupEnv.OK || setupEnv.Data.EnrollToken == "" {
		cleanup()
		t.Fatalf("setup status=%d env=%+v", setupResp.StatusCode, setupEnv)
	}
	enrollToken := setupEnv.Data.EnrollToken

	wsURL := "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws/agent"
	nodeIDs := make([]string, 0, count)
	conns := make([]*websocket.Conn, 0, count)
	for i := 0; i < count; i++ {
		ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
		if err != nil {
			for _, c := range conns {
				_ = c.Close()
			}
			cleanup()
			t.Fatalf("dial agent %d: %v", i, err)
		}
		if err := ws.WriteJSON(protocol.AgentHello{
			Type:        "agent.hello",
			EnrollToken: enrollToken,
			Name:        "sync-agent-" + string(rune('a'+i)),
			Group:       "prod",
			Tags:        []string{"asia"},
			OS:          "linux",
			Arch:        "amd64",
		}); err != nil {
			_ = ws.Close()
			for _, c := range conns {
				_ = c.Close()
			}
			cleanup()
			t.Fatalf("hello agent %d: %v", i, err)
		}
		var welcome protocol.AgentWelcome
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		if err := ws.ReadJSON(&welcome); err != nil || welcome.NodeID == "" {
			_ = ws.Close()
			for _, c := range conns {
				_ = c.Close()
			}
			cleanup()
			t.Fatalf("welcome agent %d: err=%v welcome=%+v", i, err, welcome)
		}
		// Drain initial config.sync sent by RegisterAgent.
		var initSync protocol.ConfigSyncMessage
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
		if err := ws.ReadJSON(&initSync); err != nil || initSync.Type != "config.sync" {
			_ = ws.Close()
			for _, c := range conns {
				_ = c.Close()
			}
			cleanup()
			t.Fatalf("initial config.sync agent %d: err=%v msg=%+v", i, err, initSync)
		}
		nodeIDs = append(nodeIDs, welcome.NodeID)
		conns = append(conns, ws)
	}

	fullCleanup := func() {
		for _, c := range conns {
			_ = c.Close()
		}
		cleanup()
	}
	return apiSrv, httpSrv.URL, cookies, nodeIDs, conns, fullCleanup
}

func doAdminJSON(t *testing.T, baseURL string, cookies []*http.Cookie, method, path string, payload any) (*http.Response, []byte) {
	t.Helper()
	var bodyReader *bytes.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal %s %s: %v", method, path, err)
		}
		bodyReader = bytes.NewReader(raw)
	} else {
		bodyReader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, baseURL+path, bodyReader)
	if err != nil {
		t.Fatalf("new req %s %s: %v", method, path, err)
	}
	req.Header.Set("Origin", baseURL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beacon-Request", "1")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	client := &http.Client{Timeout: 5 * time.Second}
	if method != http.MethodGet && method != http.MethodHead {
		csrfReq, err := http.NewRequest(http.MethodGet, baseURL+"/api/v1/auth/csrf", nil)
		if err != nil {
			t.Fatalf("new csrf req: %v", err)
		}
		for _, c := range cookies {
			csrfReq.AddCookie(c)
		}
		csrfResp, err := client.Do(csrfReq)
		if err != nil {
			t.Fatalf("do csrf req: %v", err)
		}
		var csrfEnv protocol.ApiResponse[struct {
			CSRFToken string `json:"csrf_token"`
		}]
		_ = json.NewDecoder(csrfResp.Body).Decode(&csrfEnv)
		_ = csrfResp.Body.Close()
		if csrfEnv.Data.CSRFToken != "" {
			req.Header.Set(csrfHeaderName, csrfEnv.Data.CSRFToken)
		}
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("do %s %s: %v", method, path, err)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	_ = resp.Body.Close()
	return resp, buf.Bytes()
}

func readConfigSyncCh(t *testing.T, ch <-chan protocol.ConfigSyncMessage) protocol.ConfigSyncMessage {
	t.Helper()
	select {
	case msg, ok := <-ch:
		if !ok {
			t.Fatalf("agent channel closed unexpectedly")
		}
		if msg.Type != "config.sync" {
			t.Fatalf("expected config.sync, got %q", msg.Type)
		}
		return msg
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for config.sync")
		return protocol.ConfigSyncMessage{}
	}
}

func startAgentReaders(conns []*websocket.Conn) []chan protocol.ConfigSyncMessage {
	chs := make([]chan protocol.ConfigSyncMessage, len(conns))
	for i, ws := range conns {
		ch := make(chan protocol.ConfigSyncMessage, 16)
		chs[i] = ch
		go func(c *websocket.Conn, out chan protocol.ConfigSyncMessage) {
			defer close(out)
			for {
				var msg protocol.ConfigSyncMessage
				_ = c.SetReadDeadline(time.Time{})
				if err := c.ReadJSON(&msg); err != nil {
					return
				}
				out <- msg
			}
		}(ws, ch)
	}
	return chs
}

func TestAdminConfigSyncEndpointsDeliverBatchedUpdates(t *testing.T) {
	_, baseURL, cookies, nodeIDs, conns, cleanup := setupAdminAndAgents(t, 3)
	defer cleanup()
	agentChs := startAgentReaders(conns)

	// 1. handleCreateProbe -> all 3 agents receive config.sync with new probe
	resp, body := doAdminJSON(t, baseURL, cookies, http.MethodPost, "/api/v1/probes", map[string]any{
		"name":         "Edge TCP",
		"kind":         "tcp",
		"target":       "1.1.1.1:443",
		"interval_sec": 30,
		"timeout_ms":   2000,
		"selector":     map[string]any{"groups": []string{"prod"}},
	})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create probe status=%d body=%s", resp.StatusCode, string(body))
	}
	var createRes struct {
		OK   bool               `json:"ok"`
		Data protocol.ProbeTask `json:"data"`
	}
	if err := json.Unmarshal(body, &createRes); err != nil || !createRes.OK {
		t.Fatalf("decode create probe: err=%v body=%s", err, string(body))
	}
	probeID := createRes.Data.ID
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		found := false
		for _, p := range msg.Probes {
			if p.ID == probeID {
				found = true
			}
		}
		if !found {
			t.Fatalf("agent %d missing created probe %s: %+v", i, probeID, msg.Probes)
		}
	}

	// 2. handleUpdateProbe -> all 3 agents receive updated target
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodPut, "/api/v1/probes/"+probeID, map[string]any{
		"target": "8.8.8.8:443",
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("update probe status=%d body=%s", resp.StatusCode, string(body))
	}
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		matched := false
		for _, p := range msg.Probes {
			if p.ID == probeID && p.Target == "8.8.8.8:443" {
				matched = true
			}
		}
		if !matched {
			t.Fatalf("agent %d missing updated probe target: %+v", i, msg.Probes)
		}
	}

	// 3. handlePatchProbe (disable) -> disabled probe filtered out for all 3 agents
	disabled := false
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodPatch, "/api/v1/probes/"+probeID, map[string]any{
		"enabled": disabled,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("patch probe status=%d body=%s", resp.StatusCode, string(body))
	}
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		for _, p := range msg.Probes {
			if p.ID == probeID {
				t.Fatalf("agent %d still received disabled probe %s", i, probeID)
			}
		}
	}

	// Re-enable probe before testing handleNodesBatch group reassignment.
	enabled := true
	resp, _ = doAdminJSON(t, baseURL, cookies, http.MethodPatch, "/api/v1/probes/"+probeID, map[string]any{
		"enabled": enabled,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("re-enable probe status=%d", resp.StatusCode)
	}
	for _, ch := range agentChs {
		_ = readConfigSyncCh(t, ch)
	}

	// 4. handleNodesBatch -> move only agents 0 and 1 to group "staging";
	//    only agents 0 and 1 should receive config.sync (without prod-only probe).
	newGroup := "staging"
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodPatch, "/api/v1/nodes/batch", core.NodeBatchPatch{
		IDs:   []string{nodeIDs[0], nodeIDs[1]},
		Group: &newGroup,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("nodes batch status=%d body=%s", resp.StatusCode, string(body))
	}
	for i := 0; i < 2; i++ {
		msg := readConfigSyncCh(t, agentChs[i])
		for _, p := range msg.Probes {
			if p.ID == probeID {
				t.Fatalf("reassigned agent %d should no longer match prod probe %s", i, probeID)
			}
		}
	}
	// Agent 2 was not in patch.IDs and must NOT receive a config.sync frame.
	select {
	case unexpected := <-agentChs[2]:
		t.Fatalf("non-targeted agent 2 unexpectedly received config.sync: %+v", unexpected)
	case <-time.After(150 * time.Millisecond):
	}

	// 5. handleDeleteProbe -> all 3 agents receive config.sync without deleted probe
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodDelete, "/api/v1/probes/"+probeID, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete probe status=%d body=%s", resp.StatusCode, string(body))
	}
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		for _, p := range msg.Probes {
			if p.ID == probeID {
				t.Fatalf("agent %d still has deleted probe %s", i, probeID)
			}
		}
	}

	// 6. handlePatchSettings -> all 3 agents receive updated report_interval_ms
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodPatch, "/api/v1/settings", map[string]any{
		"report_interval_ms": 3000,
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("patch settings status=%d body=%s", resp.StatusCode, string(body))
	}
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		if msg.ReportIntervalMs != 3000 {
			t.Fatalf("agent %d expected ReportIntervalMs=3000, got %d", i, msg.ReportIntervalMs)
		}
	}

	// 7. handleImportDeclarative -> all 3 agents receive imported probe
	resp, body = doAdminJSON(t, baseURL, cookies, http.MethodPost, "/api/v1/system/declarative", map[string]any{
		"probes": []map[string]any{
			{
				"id":           "probe-decl-1",
				"name":         "Declarative HTTP",
				"kind":         "http",
				"target":       "https://example.com",
				"interval_sec": 60,
				"timeout_ms":   3000,
				"enabled":      true,
				"selector":     map[string]any{},
			},
		},
	})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("declarative import status=%d body=%s", resp.StatusCode, string(body))
	}
	for i, ch := range agentChs {
		msg := readConfigSyncCh(t, ch)
		found := false
		for _, p := range msg.Probes {
			if p.ID == "probe-decl-1" {
				found = true
			}
		}
		if !found {
			t.Fatalf("agent %d missing declarative probe: %+v", i, msg.Probes)
		}
	}
}

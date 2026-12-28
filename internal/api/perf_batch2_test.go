package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestHandleListAlertEventsAndNodeTimelineLimitClamping(t *testing.T) {
	srv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	node, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:   "Limit Test Node",
		Group:  "edge",
		Region: "us",
		IPv4:   "198.51.100.10",
	}, "198.51.100.10")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	now := time.Now().Unix()
	batch := make([]protocol.AlertEvent, 0, 560)
	for i := 0; i < 560; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID:         fmt.Sprintf("api-ev-%04d", i),
			RuleID:     "rule-1",
			RuleName:   "High CPU",
			NodeID:     node.ID,
			NodeName:   node.Name,
			Status:     "resolved",
			Value:      91.5,
			Message:    "CPU above threshold",
			StartedAt:  now - int64(i),
			ResolvedAt: now - int64(i) + 1,
		})
	}
	if err := srv.core.BatchPersistAlertEvents(batch, nil, 0); err != nil {
		t.Fatalf("BatchPersistAlertEvents: %v", err)
	}

	// 1. GET /api/v1/alerts/events?limit=50000 must clamp to 500.
	resp, err := http.Get(httpSrv.URL + "/api/v1/alerts/events?limit=50000")
	if err != nil {
		t.Fatalf("GET /api/v1/alerts/events: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/alerts/events status = %d", resp.StatusCode)
	}
	var eventsEnv struct {
		OK   bool                  `json:"ok"`
		Data []protocol.AlertEvent `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&eventsEnv); err != nil {
		t.Fatalf("decode alert events: %v", err)
	}
	if !eventsEnv.OK || len(eventsEnv.Data) != 500 {
		t.Fatalf("expected 500 clamped alert events, got ok=%v len=%d", eventsEnv.OK, len(eventsEnv.Data))
	}

	// 2. GET /api/v1/nodes/{id}/timeline?limit=50000 must clamp to 200.
	tlResp := doAuthedJSON(t, http.MethodGet, httpSrv.URL+"/api/v1/nodes/"+node.ID+"/timeline?limit=50000", cookies, "", nil)
	defer tlResp.Body.Close()
	if tlResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/nodes/{id}/timeline status = %d", tlResp.StatusCode)
	}
	var tlEnv struct {
		OK   bool                    `json:"ok"`
		Data []protocol.TimelineItem `json:"data"`
	}
	if err := json.NewDecoder(tlResp.Body).Decode(&tlEnv); err != nil {
		t.Fatalf("decode timeline: %v", err)
	}
	if !tlEnv.OK || len(tlEnv.Data) != 200 {
		t.Fatalf("expected 200 clamped timeline items, got ok=%v len=%d", tlEnv.OK, len(tlEnv.Data))
	}
}

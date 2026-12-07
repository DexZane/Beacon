package alert

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestAlertDebounceWebhookAndRecovery(t *testing.T) {
	var webhookHits int32
	var lastSig string
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastSig = r.Header.Get("X-Beacon-Signature")
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		if json.Unmarshal(body, &payload) == nil {
			atomic.AddInt32(&webhookHits, 1)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	// 清空默认种子规则，精确测试自定义 ping_loss 规则与 Webhook 通知
	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}

	ch, err := cs.CreateChannel("Test Hook", "webhook", protocol.ChannelConfig{
		WebhookURL:    hookSrv.URL,
		WebhookSecret: "topsecret",
	})
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}

	err = cs.CreateAlertRule(protocol.AlertRule{
		ID:             "rule-loss",
		Name:           "高丢包告警",
		Metric:         "ping_loss",
		Operator:       "gte",
		Threshold:      30,
		DurationSec:    0,
		Selector:       protocol.SelectorRule{Groups: []string{"prod"}},
		ChannelIDs:     []string{ch.ID},
		NotifyRecovery: true,
		Enabled:        true,
	})
	if err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	var events []protocol.AlertEvent
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		events = append(events, ev)
	})

	nodes := []protocol.NodeItem{
		{ID: "node-1", Name: "东京-01", Group: "prod", Status: "online"},
	}

	// 1. 触发 firing
	eng.Evaluate(nodes, map[string]ts.NodeProbeWindowStat{
		"node-1": {AvgLatencyMs: 25, LossPct: 50, SampleCount: 4},
	})

	deadline := time.Now().Add(2 * time.Second)
	for atomic.LoadInt32(&webhookHits) < 1 && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
	}
	if atomic.LoadInt32(&webhookHits) != 1 {
		t.Fatalf("expected 1 webhook firing notification, got %d", atomic.LoadInt32(&webhookHits))
	}
	if lastSig == "" {
		t.Fatalf("expected X-Beacon-Signature HMAC header")
	}

	// 2. 模拟服务重启：新 Engine 实例应从数据库恢复 firing 状态，不重复触发新告警
	engReloaded := NewEngine(cs, func(ev protocol.AlertEvent) {
		events = append(events, ev)
	})
	engReloaded.Evaluate(nodes, map[string]ts.NodeProbeWindowStat{
		"node-1": {AvgLatencyMs: 25, LossPct: 60, SampleCount: 4},
	})
	time.Sleep(40 * time.Millisecond)
	if atomic.LoadInt32(&webhookHits) != 1 {
		t.Fatalf("reloaded engine should not duplicate firing notification, hits=%d", atomic.LoadInt32(&webhookHits))
	}

	// 3. 指标恢复正常 -> 发送 resolved 恢复通知
	engReloaded.Evaluate(nodes, map[string]ts.NodeProbeWindowStat{
		"node-1": {AvgLatencyMs: 12, LossPct: 0, SampleCount: 4},
	})
	deadline = time.Now().Add(2 * time.Second)
	for atomic.LoadInt32(&webhookHits) < 2 && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
	}
	if atomic.LoadInt32(&webhookHits) != 2 {
		t.Fatalf("expected recovery webhook notification, hits=%d", atomic.LoadInt32(&webhookHits))
	}
}

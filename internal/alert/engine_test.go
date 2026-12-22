package alert

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestAlertDebounceWebhookAndRecovery(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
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

func TestAlertPerTaskProbeMutedRecoveryExpireDaysAndCache(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	var webhookHits int32
	hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&webhookHits, 1)
		w.WriteHeader(http.StatusOK)
	}))
	defer hookSrv.Close()

	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}
	ch, err := cs.CreateChannel("Hook", "webhook", protocol.ChannelConfig{WebhookURL: hookSrv.URL})
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}

	// M4 L2: two probe-task-scoped rules (task-good vs task-bad)
	_ = cs.CreateAlertRule(protocol.AlertRule{
		ID: "rule-good", Name: "Good Task Loss", Metric: "ping_loss", Operator: "gte", Threshold: 50,
		DurationSec: 0, ProbeTaskID: "task-good", ChannelIDs: []string{ch.ID}, NotifyRecovery: true, Enabled: true,
	})
	_ = cs.CreateAlertRule(protocol.AlertRule{
		ID: "rule-bad", Name: "Bad Task Loss", Metric: "ping_loss", Operator: "gte", Threshold: 50,
		DurationSec: 0, ProbeTaskID: "task-bad", ChannelIDs: []string{ch.ID}, NotifyRecovery: true, Enabled: true,
	})
	// M6 F2: expire_days rule
	_ = cs.CreateAlertRule(protocol.AlertRule{
		ID: "rule-exp", Name: "Expiring Soon", Metric: "expire_days", Operator: "lte", Threshold: 7,
		DurationSec: 0, ChannelIDs: []string{ch.ID}, NotifyRecovery: true, Enabled: true,
	})

	var events []protocol.AlertEvent
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		events = append(events, ev)
	})

	now := time.Now().Unix()
	node := protocol.NodeItem{
		ID:        "node-1",
		Name:      "n1",
		Group:     "prod",
		Status:    "online",
		ExpiredAt: now + 3*86400, // expires in 3 days -> triggers rule-exp
	}
	taskStats := map[ts.NodeTaskKey]ts.NodeProbeWindowStat{
		{NodeID: "node-1", TaskID: "task-good"}: {AvgLatencyMs: 10, LossPct: 0, SampleCount: 5},
		{NodeID: "node-1", TaskID: "task-bad"}:  {AvgLatencyMs: 0, LossPct: 100, SampleCount: 5},
	}
	aggStats := map[string]ts.NodeProbeWindowStat{
		"node-1": {AvgLatencyMs: 10, LossPct: 50, SampleCount: 10},
	}

	eng.EvaluateWithTasks([]protocol.NodeItem{node}, aggStats, taskStats)

	// Expect rule-bad and rule-exp to fire, NOT rule-good
	firedRules := map[string]bool{}
	for _, ev := range events {
		if ev.Status == "firing" {
			firedRules[ev.RuleID] = true
		}
	}
	if !firedRules["rule-bad"] || !firedRules["rule-exp"] || firedRules["rule-good"] {
		t.Fatalf("unexpected fired rules: %+v", firedRules)
	}

	// Wait for 2 firing webhooks
	deadline := time.Now().Add(2 * time.Second)
	for atomic.LoadInt32(&webhookHits) < 2 && time.Now().Before(deadline) {
		time.Sleep(15 * time.Millisecond)
	}
	if atomic.LoadInt32(&webhookHits) != 2 {
		t.Fatalf("expected 2 firing webhooks, got %d", atomic.LoadInt32(&webhookHits))
	}

	// M4 L4: Recovery while node is muted updates status to resolved & emits onEvent, but sends NO webhook
	mutedNode := node
	mutedNode.MutedUntil = now + 3600
	mutedNode.ExpiredAt = now + 30*86400 // renewed
	taskStats[ts.NodeTaskKey{NodeID: "node-1", TaskID: "task-bad"}] = ts.NodeProbeWindowStat{AvgLatencyMs: 12, LossPct: 0, SampleCount: 5}

	eventsBefore := len(events)
	eng.EvaluateWithTasks([]protocol.NodeItem{mutedNode}, aggStats, taskStats)
	time.Sleep(60 * time.Millisecond)

	if len(events) != eventsBefore+2 {
		t.Fatalf("expected 2 resolved onEvent callbacks during mute, got %d", len(events)-eventsBefore)
	}
	if atomic.LoadInt32(&webhookHits) != 2 {
		t.Fatalf("muted recovery must NOT send external webhook, hits=%d", atomic.LoadInt32(&webhookHits))
	}

	// After mute ends, no duplicate/deferred recovery notification is sent
	unmutedNode := mutedNode
	unmutedNode.MutedUntil = 0
	eng.EvaluateWithTasks([]protocol.NodeItem{unmutedNode}, aggStats, taskStats)
	time.Sleep(60 * time.Millisecond)
	if atomic.LoadInt32(&webhookHits) != 2 {
		t.Fatalf("post-mute should not retroactively send recovery webhook, hits=%d", atomic.LoadInt32(&webhookHits))
	}

	// M4 P3: Rules cache invalidation
	_ = cs.CreateAlertRule(protocol.AlertRule{
		ID: "rule-cpu-new", Name: "CPU", Metric: "cpu", Operator: "gte", Threshold: 10,
		DurationSec: 0, Enabled: true,
	})
	unmutedNode.Live.CPU = 50
	eventsBefore = len(events)
	// Without invalidating cache, new rule is not seen yet
	eng.EvaluateWithTasks([]protocol.NodeItem{unmutedNode}, aggStats, taskStats)
	if len(events) != eventsBefore {
		t.Fatalf("expected cached rules to skip newly inserted rule before invalidation")
	}
	eng.InvalidateRulesCache()
	eng.EvaluateWithTasks([]protocol.NodeItem{unmutedNode}, aggStats, taskStats)
	if len(events) != eventsBefore+1 || events[len(events)-1].RuleID != "rule-cpu-new" {
		t.Fatalf("expected new rule to fire after InvalidateRulesCache, events=%+v", events[eventsBefore:])
	}
}

func TestAlertExtCustomMetricFiringAndRecovery(t *testing.T) {
	if !IsValidMetric("ext:gpu_temp") || !IsValidMetric("ext:nvme.0-temp") {
		t.Fatalf("expected valid ext metrics to pass IsValidMetric")
	}
	if IsValidMetric("ext:") || IsValidMetric("ext:bad key!") || IsValidMetric("unknown") {
		t.Fatalf("expected invalid metrics to fail IsValidMetric")
	}

	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:             "rule-gpu-hot",
		Name:           "GPU 温度过高",
		Metric:         "ext:gpu_temp",
		Operator:       "gt",
		Threshold:      80,
		DurationSec:    0,
		NotifyRecovery: true,
		Enabled:        true,
	}); err != nil {
		t.Fatal(err)
	}

	var events []protocol.AlertEvent
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		events = append(events, ev)
	})

	node := protocol.NodeItem{
		ID:     "node-gpu",
		Name:   "gpu-01",
		Group:  "ai",
		Status: "online",
		Live: protocol.LiveSnapshot{
			Ext: map[string]protocol.ExtMetric{
				"gpu_temp": {Value: 86.5, Unit: "C", Label: "GPU Temp", Group: "hardware"},
			},
		},
	}

	// 1. Trigger firing
	eng.Evaluate([]protocol.NodeItem{node}, nil)
	if len(events) != 1 || events[0].Status != "firing" || events[0].Value != 86.5 {
		t.Fatalf("expected ext:gpu_temp firing event, got %+v", events)
	}

	// 2. Recover when value drops below threshold
	node.Live.Ext["gpu_temp"] = protocol.ExtMetric{Value: 62.0, Unit: "C"}
	eng.Evaluate([]protocol.NodeItem{node}, nil)
	if len(events) != 2 || events[1].Status != "resolved" {
		t.Fatalf("expected ext:gpu_temp resolved event, got %+v", events)
	}
}

func TestAlertGroupOfflineStormSuppression(t *testing.T) {
	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}
	ch, err := cs.CreateChannel("InMem Hook", "webhook", protocol.ChannelConfig{
		WebhookURL: "https://example.invalid/hook",
	})
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-offline-storm",
		Name:        "节点离线",
		Metric:      "offline",
		Operator:    "gte",
		Threshold:   1,
		DurationSec: 0,
		ChannelIDs:  []string{ch.ID},
		Enabled:     true,
	}); err != nil {
		t.Fatal(err)
	}

	var sentMu sync.Mutex
	var sentBodies []string
	var events []protocol.AlertEvent
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		events = append(events, ev)
	})
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			sentMu.Lock()
			sentBodies = append(sentBodies, string(b))
			sentMu.Unlock()
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
			}, nil
		}),
	}

	nodes := []protocol.NodeItem{
		{ID: "n1", Name: "HK-1", Group: "asia", Status: "offline"},
		{ID: "n2", Name: "HK-2", Group: "asia", Status: "offline"},
		{ID: "n3", Name: "HK-3", Group: "asia", Status: "offline"},
	}
	eng.Evaluate(nodes, nil)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		sentMu.Lock()
		n := len(sentBodies)
		sentMu.Unlock()
		if n >= 1 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond)

	if len(events) != 3 {
		t.Fatalf("expected 3 individual firing events persisted, got %d", len(events))
	}
	sentMu.Lock()
	defer sentMu.Unlock()
	if len(sentBodies) != 1 {
		t.Fatalf("expected 1 aggregated storm notification, got %d", len(sentBodies))
	}
	if !strings.Contains(sentBodies[0], "分组聚合") || !strings.Contains(sentBodies[0], "asia") {
		t.Fatalf("expected aggregated group summary in notification body, got %s", sentBodies[0])
	}
}

func TestNeedsProbeStatsAndCacheInvalidation(t *testing.T) {
	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}

	eng := NewEngine(cs, nil)

	// No rules -> false
	if eng.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats=false with no rules")
	}

	// Non-ping enabled rule + disabled ping_loss rule -> false
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID: "r-cpu", Name: "High CPU", Metric: "cpu", Operator: "gte", Threshold: 90, Enabled: true,
	}); err != nil {
		t.Fatalf("create cpu rule: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID: "r-loss-disabled", Name: "Disabled Loss", Metric: "ping_loss", Operator: "gte", Threshold: 50, Enabled: false,
	}); err != nil {
		t.Fatalf("create disabled ping_loss rule: %v", err)
	}
	eng.InvalidateRulesCache()
	if eng.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats=false with only non-ping and disabled ping rules")
	}

	// Add enabled ping_loss rule: cached value stays false until InvalidateRulesCache
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID: "r-loss", Name: "Ping Loss", Metric: "ping_loss", Operator: "gte", Threshold: 20, Enabled: true,
	}); err != nil {
		t.Fatalf("create ping_loss rule: %v", err)
	}
	if eng.NeedsProbeStats() {
		t.Fatalf("expected cached NeedsProbeStats=false before InvalidateRulesCache")
	}
	eng.InvalidateRulesCache()
	if !eng.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats=true after InvalidateRulesCache with enabled ping_loss rule")
	}

	// Switch to enabled ping_ms rule
	if err := cs.DeleteAlertRule("r-loss"); err != nil {
		t.Fatalf("delete ping_loss rule: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID: "r-ms", Name: "Ping Latency", Metric: "ping_ms", Operator: "gte", Threshold: 200, Enabled: true,
	}); err != nil {
		t.Fatalf("create ping_ms rule: %v", err)
	}
	eng.InvalidateRulesCache()
	if !eng.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats=true with enabled ping_ms rule")
	}

	// Remove ping_ms rule -> back to false after invalidation
	if err := cs.DeleteAlertRule("r-ms"); err != nil {
		t.Fatalf("delete ping_ms rule: %v", err)
	}
	if !eng.NeedsProbeStats() {
		t.Fatalf("expected cached NeedsProbeStats=true before InvalidateRulesCache")
	}
	eng.InvalidateRulesCache()
	if eng.NeedsProbeStats() {
		t.Fatalf("expected NeedsProbeStats=false after removing ping_ms rule and invalidating cache")
	}
}

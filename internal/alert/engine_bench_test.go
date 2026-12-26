package alert

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func BenchmarkEvaluateAlertStorm(b *testing.B) {
	cs, err := core.Open(filepath.Join(b.TempDir(), "core.db"))
	if err != nil {
		b.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}

	// Create multiple notification channels with encrypted secrets to measure channel loading/decryption overhead.
	channelIDs := make([]string, 0, 4)
	for i := 0; i < 4; i++ {
		ch, err := cs.CreateChannel(fmt.Sprintf("Hook-%d", i), "webhook", protocol.ChannelConfig{
			WebhookURL:    fmt.Sprintf("https://example.invalid/hook-%d", i),
			WebhookSecret: fmt.Sprintf("secret-key-%d", i),
		})
		if err != nil {
			b.Fatalf("CreateChannel: %v", err)
		}
		channelIDs = append(channelIDs, ch.ID)
	}

	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:             "rule-storm-cpu",
		Name:           "High CPU Storm",
		Metric:         "cpu",
		Operator:       "gte",
		Threshold:      80,
		DurationSec:    0,
		ChannelIDs:     channelIDs,
		NotifyRecovery: true,
		Enabled:        true,
	}); err != nil {
		b.Fatalf("CreateAlertRule: %v", err)
	}

	eng := NewEngine(cs, func(ev protocol.AlertEvent) {})
	eng.logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	defer eng.Close()
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
			}, nil
		}),
	}

	// 20 nodes across distinct groups so each fires an individual alert job (no storm suppression collapse).
	const nodeCount = 20
	hotNodes := make([]protocol.NodeItem, nodeCount)
	coolNodes := make([]protocol.NodeItem, nodeCount)
	for i := 0; i < nodeCount; i++ {
		hotNodes[i] = protocol.NodeItem{
			ID:     fmt.Sprintf("node-%02d", i),
			Name:   fmt.Sprintf("Node-%02d", i),
			Group:  fmt.Sprintf("grp-%02d", i),
			Status: "online",
			Live:   protocol.LiveSnapshot{CPU: 95},
		}
		coolNodes[i] = protocol.NodeItem{
			ID:     fmt.Sprintf("node-%02d", i),
			Name:   fmt.Sprintf("Node-%02d", i),
			Group:  fmt.Sprintf("grp-%02d", i),
			Status: "online",
			Live:   protocol.LiveSnapshot{CPU: 10},
		}
	}

	// Warm up rules cache.
	eng.EvaluateWithCerts(coolNodes, nil, nil, nil)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Each iteration fires 20 alerts and then resolves 20 alerts.
		eng.EvaluateWithCerts(hotNodes, nil, nil, nil)
		eng.EvaluateWithCerts(coolNodes, nil, nil, nil)
	}
}

func BenchmarkEvaluateCertDays(b *testing.B) {
	cs, err := core.Open(filepath.Join(b.TempDir(), "core.db"))
	if err != nil {
		b.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}

	for r := 0; r < 5; r++ {
		if err := cs.CreateAlertRule(protocol.AlertRule{
			ID:          fmt.Sprintf("rule-cert-%d", r),
			Name:        fmt.Sprintf("Cert Expiry %d", r),
			Metric:      "cert_days",
			Operator:    "lte",
			Threshold:   7,
			DurationSec: 60,
			Enabled:     true,
		}); err != nil {
			b.Fatalf("CreateAlertRule: %v", err)
		}
	}

	eng := NewEngine(cs, nil)
	defer eng.Close()

	const (
		nodeCount = 100
		taskCount = 20
	)
	nodes := make([]protocol.NodeItem, nodeCount)
	certStats := make(map[ts.NodeTaskKey]int, nodeCount*taskCount)
	for i := 0; i < nodeCount; i++ {
		nid := fmt.Sprintf("node-%03d", i)
		nodes[i] = protocol.NodeItem{
			ID:     nid,
			Name:   nid,
			Group:  "prod",
			Status: "online",
		}
		for t := 0; t < taskCount; t++ {
			certStats[ts.NodeTaskKey{
				NodeID: nid,
				TaskID: fmt.Sprintf("task-%02d", t),
			}] = 30 + (i+t)%60
		}
	}

	// Warm up rules cache.
	eng.EvaluateWithCerts(nodes, nil, nil, certStats)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		eng.EvaluateWithCerts(nodes, nil, nil, certStats)
	}
}

func BenchmarkDispatchNotificationsBurst(b *testing.B) {
	cs, err := core.Open(filepath.Join(b.TempDir(), "core.db"))
	if err != nil {
		b.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	eng := NewEngine(cs, nil)
	eng.logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	defer eng.Close()
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
			}, nil
		}),
	}

	channels := make([]core.ChannelRecord, 4)
	for i := range channels {
		channels[i] = core.ChannelRecord{
			NotificationChannel: protocol.NotificationChannel{
				ID:      fmt.Sprintf("ch-bench-%d", i),
				Name:    fmt.Sprintf("Bench-%d", i),
				Kind:    "webhook",
				Enabled: true,
			},
			Config: protocol.ChannelConfig{
				WebhookURL: fmt.Sprintf("https://example.invalid/bench-%d", i),
			},
		}
	}
	rule := protocol.AlertRule{ID: "rule-bench", Name: "Bench"}
	ev := protocol.AlertEvent{
		ID:        "evt-bench",
		RuleID:    rule.ID,
		RuleName:  rule.Name,
		NodeID:    "node-01",
		NodeName:  "Node-01",
		Status:    "firing",
		StartedAt: time.Now().Unix(),
	}

	// Warm up per-channel worker pools.
	eng.dispatchNotifications(channels, rule, ev)

	peakGoroutines := runtime.NumGoroutine()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		eng.dispatchNotifications(channels, rule, ev)
		if g := runtime.NumGoroutine(); g > peakGoroutines {
			peakGoroutines = g
		}
	}
	b.StopTimer()
	b.ReportMetric(float64(peakGoroutines), "peak_goroutines")
}

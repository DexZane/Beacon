package hub

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestHubCloseDrainsAlertEngineWorkers(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prev := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(true)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prev) })

	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	defer cs.Close()

	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}

	reqStarted := make(chan struct{}, 1)
	unblockSrv := make(chan struct{})
	var reqCanceled atomic.Bool
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case reqStarted <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
			reqCanceled.Store(true)
		case <-unblockSrv:
		}
	}))
	defer func() {
		close(unblockSrv)
		slowSrv.Close()
	}()

	ch, err := cs.CreateChannel("SlowAlertHook", "webhook", protocol.ChannelConfig{
		WebhookURL: slowSrv.URL,
	})
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-hub-close",
		Name:        "CPU High",
		Metric:      "cpu",
		Operator:    "gte",
		Threshold:   80,
		DurationSec: 0,
		ChannelIDs:  []string{ch.ID},
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	baseGoroutines := runtime.NumGoroutine()
	h := New(cs, tsStore)

	h.Alerts().EvaluateWithCerts([]protocol.NodeItem{
		{
			ID:     "node-close-1",
			Name:   "Node Close 1",
			Group:  "g1",
			Status: "online",
			Live:   protocol.LiveSnapshot{CPU: 99},
		},
	}, nil, nil, nil)

	select {
	case <-reqStarted:
	case <-time.After(2 * time.Second):
		h.Close()
		t.Fatal("timed out waiting for alert worker to start outbound webhook request")
	}

	closeDone := make(chan struct{})
	go func() {
		defer close(closeDone)
		h.Close()
	}()

	select {
	case <-closeDone:
	case <-time.After(3 * time.Second):
		t.Fatal("Hub.Close() did not cancel and drain alert workers promptly")
	}

	cancelDeadline := time.Now().Add(1 * time.Second)
	for time.Now().Before(cancelDeadline) && !reqCanceled.Load() {
		time.Sleep(10 * time.Millisecond)
	}
	if !reqCanceled.Load() {
		t.Fatalf("expected Hub.Close() to cancel in-flight alert webhook request via Engine.Close()")
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		runtime.GC()
		if runtime.NumGoroutine() <= baseGoroutines+4 {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("goroutines leaked after Hub.Close(): base=%d after=%d", baseGoroutines, runtime.NumGoroutine())
}

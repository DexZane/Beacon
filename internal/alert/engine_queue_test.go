package alert

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

type syncLogBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncLogBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncLogBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

func waitForGoroutinesAtMost(t *testing.T, maxCount int, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		runtime.GC()
		if runtime.NumGoroutine() <= maxCount {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("goroutine count did not settle to <= %d (got %d)", maxCount, runtime.NumGoroutine())
}

func TestEngineBoundedConcurrency(t *testing.T) {
	cs := openCleanStore(t)
	eng := NewEngine(cs, nil)
	eng.channelWorkers = 3
	eng.queueSize = 128
	defer eng.Close()

	const (
		channelCount = 3
		burstPerChan = 40
	)
	channels := make([]core.ChannelRecord, channelCount)
	inFlight := make([]atomic.Int32, channelCount)
	maxInFlight := make([]atomic.Int32, channelCount)
	delivered := make([]atomic.Int32, channelCount)

	for i := 0; i < channelCount; i++ {
		channels[i] = core.ChannelRecord{
			NotificationChannel: protocol.NotificationChannel{
				ID:      fmt.Sprintf("ch-conc-%d", i),
				Name:    fmt.Sprintf("Channel-%d", i),
				Kind:    "webhook",
				Enabled: true,
			},
			Config: protocol.ChannelConfig{
				WebhookURL: fmt.Sprintf("https://example.invalid/ch-%d", i),
			},
		}
	}

	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			var idx int
			if _, err := fmt.Sscanf(r.URL.Path, "/ch-%d", &idx); err != nil || idx < 0 || idx >= channelCount {
				return &http.Response{StatusCode: http.StatusBadRequest, Body: io.NopCloser(strings.NewReader("bad"))}, nil
			}
			cur := inFlight[idx].Add(1)
			for {
				prev := maxInFlight[idx].Load()
				if cur <= prev || maxInFlight[idx].CompareAndSwap(prev, cur) {
					break
				}
			}
			time.Sleep(8 * time.Millisecond)
			inFlight[idx].Add(-1)
			delivered[idx].Add(1)
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
		}),
	}

	baseGoroutines := runtime.NumGoroutine()
	peakGoroutines := baseGoroutines

	rule := protocol.AlertRule{ID: "rule-conc", Name: "CPU High"}
	for i := 0; i < burstPerChan; i++ {
		ev := protocol.AlertEvent{
			ID:        fmt.Sprintf("evt-%d", i),
			RuleID:    rule.ID,
			RuleName:  rule.Name,
			NodeID:    fmt.Sprintf("node-%d", i),
			NodeName:  fmt.Sprintf("Node-%d", i),
			Status:    "firing",
			StartedAt: time.Now().Unix(),
		}
		eng.dispatchNotifications(channels, rule, ev)
		if g := runtime.NumGoroutine(); g > peakGoroutines {
			peakGoroutines = g
		}
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		allDone := true
		for i := 0; i < channelCount; i++ {
			if delivered[i].Load() < burstPerChan {
				allDone = false
				break
			}
		}
		if allDone {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	for i := 0; i < channelCount; i++ {
		if got := delivered[i].Load(); got != burstPerChan {
			t.Fatalf("channel %d delivered %d/%d alerts", i, got, burstPerChan)
		}
		if peak := maxInFlight[i].Load(); peak > int32(eng.channelWorkers) {
			t.Fatalf("channel %d peak concurrency %d exceeded worker limit %d", i, peak, eng.channelWorkers)
		}
	}
	if eng.DroppedCount() != 0 {
		t.Fatalf("expected 0 dropped notifications, got %d", eng.DroppedCount())
	}

	// Expected worker goroutines: channelCount * channelWorkers (9), well below burstPerChan*channelCount (120).
	maxAllowedDelta := channelCount*eng.channelWorkers + 10
	if delta := peakGoroutines - baseGoroutines; delta > maxAllowedDelta {
		t.Fatalf("peak goroutine delta %d exceeded bounded limit %d (base=%d peak=%d)", delta, maxAllowedDelta, baseGoroutines, peakGoroutines)
	}
}

func TestEngineSlowChannelIsolation(t *testing.T) {
	cs := openCleanStore(t)
	eng := NewEngine(cs, nil)
	eng.channelWorkers = 2
	eng.queueSize = 64
	eng.notifyTimeout = 10 * time.Second
	defer eng.Close()

	blockSlow := make(chan struct{})
	defer close(blockSlow)

	var (
		healthyHits atomic.Int32
		slowEntered atomic.Int32
	)
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path == "/slow" {
				slowEntered.Add(1)
				select {
				case <-blockSlow:
				case <-r.Context().Done():
					return nil, r.Context().Err()
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
			}
			healthyHits.Add(1)
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
		}),
	}

	channels := []core.ChannelRecord{
		{
			NotificationChannel: protocol.NotificationChannel{ID: "ch-slow", Name: "Slow", Kind: "webhook", Enabled: true},
			Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/slow"},
		},
		{
			NotificationChannel: protocol.NotificationChannel{ID: "ch-healthy", Name: "Healthy", Kind: "webhook", Enabled: true},
			Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/healthy"},
		},
	}
	rule := protocol.AlertRule{ID: "rule-iso", Name: "Isolation"}

	const burst = 25
	start := time.Now()
	for i := 0; i < burst; i++ {
		eng.dispatchNotifications(channels, rule, protocol.AlertEvent{
			ID:        fmt.Sprintf("evt-iso-%d", i),
			RuleID:    rule.ID,
			RuleName:  rule.Name,
			NodeID:    fmt.Sprintf("n-%d", i),
			NodeName:  fmt.Sprintf("N-%d", i),
			Status:    "firing",
			StartedAt: start.Unix(),
		})
	}
	dispatchElapsed := time.Since(start)
	if dispatchElapsed > 200*time.Millisecond {
		t.Fatalf("dispatchNotifications took too long (%v); expected non-blocking enqueue", dispatchElapsed)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && healthyHits.Load() < burst {
		time.Sleep(5 * time.Millisecond)
	}
	healthyElapsed := time.Since(start)
	if got := healthyHits.Load(); got != burst {
		t.Fatalf("expected healthy channel to deliver %d/%d alerts, got %d", burst, burst, got)
	}
	if healthyElapsed > 1*time.Second {
		t.Fatalf("healthy channel delivery delayed by blocked slow channel: %v", healthyElapsed)
	}
	if drops := eng.ChannelDroppedCount("ch-healthy"); drops != 0 {
		t.Fatalf("expected 0 drops on healthy channel, got %d", drops)
	}
	if slowEntered.Load() == 0 {
		t.Fatalf("expected slow channel workers to be actively blocked on slow endpoint")
	}
}

func TestEngineQueueSaturationDropsAndWarningLog(t *testing.T) {
	cs := openCleanStore(t)
	logBuf := &syncLogBuffer{}
	eng := NewEngine(cs, nil)
	eng.channelWorkers = 1
	eng.queueSize = 4
	eng.logger = slog.New(slog.NewJSONHandler(logBuf, &slog.HandlerOptions{Level: slog.LevelWarn}))
	defer eng.Close()

	workerStarted := make(chan struct{}, 1)
	releaseWorker := make(chan struct{})
	defer close(releaseWorker)

	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			select {
			case workerStarted <- struct{}{}:
			default:
			}
			select {
			case <-releaseWorker:
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
		}),
	}

	ch := core.ChannelRecord{
		NotificationChannel: protocol.NotificationChannel{ID: "ch-sat", Name: "Saturated Hook", Kind: "webhook", Enabled: true},
		Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/sat"},
	}
	rule := protocol.AlertRule{ID: "rule-sat", Name: "Saturation"}

	// First event occupies the single worker.
	eng.dispatchNotifications([]core.ChannelRecord{ch}, rule, protocol.AlertEvent{ID: "evt-0", Status: "firing"})
	select {
	case <-workerStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for worker to pick up initial alert")
	}

	// Send 12 more events: 4 fit in queue, 8 must drop non-blockingly.
	start := time.Now()
	for i := 1; i <= 12; i++ {
		eng.dispatchNotifications([]core.ChannelRecord{ch}, rule, protocol.AlertEvent{
			ID:     fmt.Sprintf("evt-%d", i),
			Status: "firing",
		})
	}
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("saturated dispatchNotifications blocked for %v", elapsed)
	}

	chDrops := eng.ChannelDroppedCount(ch.ID)
	totalDrops := eng.DroppedCount()
	if chDrops != 8 || totalDrops != 8 {
		t.Fatalf("expected 8 channel drops and 8 total drops, got channel=%d total=%d", chDrops, totalDrops)
	}

	logs := logBuf.String()
	for _, want := range []string{
		"alert channel queue saturated; dropping notification",
		`"channel_id":"ch-sat"`,
		`"channel_name":"Saturated Hook"`,
		`"channel_dropped":8`,
		`"total_dropped":8`,
	} {
		if !strings.Contains(logs, want) {
			t.Fatalf("expected warning log to contain %q, got:\n%s", want, logs)
		}
	}
}

func TestEnginePrunesDisabledAndDeletedChannelQueues(t *testing.T) {
	cs := openCleanStore(t)
	ch1, err := cs.CreateChannel("Hook-1", "webhook", protocol.ChannelConfig{WebhookURL: "https://example.invalid/1"})
	if err != nil {
		t.Fatalf("CreateChannel 1: %v", err)
	}
	ch2, err := cs.CreateChannel("Hook-2", "webhook", protocol.ChannelConfig{WebhookURL: "https://example.invalid/2"})
	if err != nil {
		t.Fatalf("CreateChannel 2: %v", err)
	}
	ch3, err := cs.CreateChannel("Hook-3", "webhook", protocol.ChannelConfig{WebhookURL: "https://example.invalid/3"})
	if err != nil {
		t.Fatalf("CreateChannel 3: %v", err)
	}

	eng := NewEngine(cs, nil)
	eng.channelWorkers = 2
	eng.queueSize = 8
	defer eng.Close()

	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
		}),
	}

	baseGoroutines := runtime.NumGoroutine()

	recs, err := cs.ListChannelsWithConfig()
	if err != nil {
		t.Fatalf("ListChannelsWithConfig: %v", err)
	}
	eng.dispatchNotifications(recs, protocol.AlertRule{ID: "r1"}, protocol.AlertEvent{ID: "e1", Status: "firing"})

	eng.queueMu.RLock()
	qCount := len(eng.queues)
	eng.queueMu.RUnlock()
	if qCount != 3 {
		t.Fatalf("expected 3 active channel queues, got %d", qCount)
	}

	// 1. Disable ch1 via UpdateChannel -> immediately stops workers and removes queue.
	disabled := false
	if _, err := cs.UpdateChannel(ch1.ID, "", "", &disabled, protocol.ChannelConfig{WebhookURL: "https://example.invalid/1"}); err != nil {
		t.Fatalf("UpdateChannel disable: %v", err)
	}
	eng.queueMu.RLock()
	_, ch1Exists := eng.queues[ch1.ID]
	eng.queueMu.RUnlock()
	if ch1Exists {
		t.Fatalf("expected disabled channel %s queue to be removed immediately", ch1.ID)
	}

	// 2. Disable ch2 via SetChannelEnabled -> immediately stops workers and removes queue.
	if err := cs.SetChannelEnabled(ch2.ID, false); err != nil {
		t.Fatalf("SetChannelEnabled: %v", err)
	}
	eng.queueMu.RLock()
	_, ch2Exists := eng.queues[ch2.ID]
	eng.queueMu.RUnlock()
	if ch2Exists {
		t.Fatalf("expected SetChannelEnabled(false) channel %s queue to be removed immediately", ch2.ID)
	}

	// 3. Delete ch3 via DeleteChannel -> immediately stops workers and removes queue.
	if err := cs.DeleteChannel(ch3.ID); err != nil {
		t.Fatalf("DeleteChannel: %v", err)
	}
	eng.queueMu.RLock()
	remaining := len(eng.queues)
	eng.queueMu.RUnlock()
	if remaining != 0 {
		t.Fatalf("expected 0 remaining channel queues after delete, got %d", remaining)
	}

	// All 6 worker goroutines must exit without leaks.
	waitForGoroutinesAtMost(t, baseGoroutines+2, 2*time.Second)

	// 4. Also verify pruneChannelQueues directly stops stale queues if store callbacks were bypassed.
	eng.dispatchNotifications([]core.ChannelRecord{
		{
			NotificationChannel: protocol.NotificationChannel{ID: "ch-manual", Name: "Manual", Kind: "webhook", Enabled: true},
			Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/manual"},
		},
	}, protocol.AlertRule{ID: "r2"}, protocol.AlertEvent{ID: "e2", Status: "firing"})
	eng.pruneChannelQueues(nil)
	eng.queueMu.RLock()
	manualRemaining := len(eng.queues)
	eng.queueMu.RUnlock()
	if manualRemaining != 0 {
		t.Fatalf("expected pruneChannelQueues(nil) to remove all queues, got %d", manualRemaining)
	}
	waitForGoroutinesAtMost(t, baseGoroutines+2, 2*time.Second)
}

func TestEngineCloseCancelsInFlightAndDrainsWorkers(t *testing.T) {
	cs := openCleanStore(t)
	eng := NewEngine(cs, nil)
	eng.channelWorkers = 4
	eng.queueSize = 16

	baseGoroutines := runtime.NumGoroutine()

	started := make(chan struct{}, 4)
	var canceledCount atomic.Int32
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			started <- struct{}{}
			<-r.Context().Done()
			canceledCount.Add(1)
			return nil, r.Context().Err()
		}),
	}

	ch := core.ChannelRecord{
		NotificationChannel: protocol.NotificationChannel{ID: "ch-close", Name: "CloseTest", Kind: "webhook", Enabled: true},
		Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/close"},
	}
	rule := protocol.AlertRule{ID: "rule-close"}

	for i := 0; i < 4; i++ {
		eng.dispatchNotifications([]core.ChannelRecord{ch}, rule, protocol.AlertEvent{
			ID:     fmt.Sprintf("evt-close-%d", i),
			Status: "firing",
		})
	}
	for i := 0; i < 4; i++ {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for worker %d to start in-flight request", i)
		}
	}

	closeDone := make(chan struct{})
	go func() {
		defer close(closeDone)
		eng.Close()
	}()

	select {
	case <-closeDone:
	case <-time.After(2 * time.Second):
		t.Fatal("Engine.Close() did not cancel in-flight workers and return promptly")
	}

	if got := canceledCount.Load(); got != 4 {
		t.Fatalf("expected all 4 in-flight requests to observe context cancellation, got %d", got)
	}

	// Idempotent Close and dispatch after Close must be safe no-ops.
	eng.Close()
	eng.dispatchNotifications([]core.ChannelRecord{ch}, rule, protocol.AlertEvent{ID: "evt-after-close", Status: "firing"})

	waitForGoroutinesAtMost(t, baseGoroutines+2, 2*time.Second)
}

func TestEngineConcurrentDispatchAndClose(t *testing.T) {
	cs := openCleanStore(t)
	eng := NewEngine(cs, nil)
	eng.channelWorkers = 2
	eng.queueSize = 8
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			select {
			case <-r.Context().Done():
				return nil, context.Canceled
			case <-time.After(1 * time.Millisecond):
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok"))}, nil
		}),
	}

	channels := []core.ChannelRecord{
		{
			NotificationChannel: protocol.NotificationChannel{ID: "ch-race-1", Name: "Race1", Kind: "webhook", Enabled: true},
			Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/r1"},
		},
		{
			NotificationChannel: protocol.NotificationChannel{ID: "ch-race-2", Name: "Race2", Kind: "webhook", Enabled: true},
			Config:              protocol.ChannelConfig{WebhookURL: "https://example.invalid/r2"},
		},
	}
	rule := protocol.AlertRule{ID: "rule-race"}

	var wg sync.WaitGroup
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				eng.dispatchNotifications(channels, rule, protocol.AlertEvent{
					ID:     fmt.Sprintf("evt-%d-%d", id, i),
					Status: "firing",
				})
			}
		}(g)
	}

	time.Sleep(5 * time.Millisecond)
	eng.Close()
	wg.Wait()
	eng.Close()
}

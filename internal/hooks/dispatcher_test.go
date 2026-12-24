package hooks

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/store/core"
)

func TestDispatcherHMACRetryAndDeliveryLog(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	secret := "super-secret-hmac-key"
	var callCount int32
	var gotSig, gotEvent, gotDelivery string
	var gotBody []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&callCount, 1)
		body, _ := io.ReadAll(r.Body)
		gotBody = body
		gotSig = r.Header.Get("X-Beacon-Signature")
		gotEvent = r.Header.Get("X-Beacon-Event")
		gotDelivery = r.Header.Get("X-Beacon-Delivery")
		if n < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	h, err := store.CreateEventHook("ops-hook", srv.URL, []string{EventAlertFiring}, secret, true)
	if err != nil {
		t.Fatal(err)
	}
	if !h.HasSecret {
		t.Fatalf("expected HasSecret=true")
	}

	disp := NewDispatcher(store)
	disp.SetBackoff(10 * time.Millisecond)
	defer disp.Close()

	disp.Emit(EventAlertFiring, map[string]any{"node_id": "node-1", "value": 92.5})

	// Wait for async delivery to complete and be logged
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		dlvs, err := store.ListHookDeliveries(h.ID, 10)
		if err == nil && len(dlvs) > 0 {
			d := dlvs[0]
			if !d.Success || d.Attempts != 3 || d.StatusCode != 200 {
				t.Fatalf("unexpected delivery record: %+v", d)
			}
			if gotEvent != EventAlertFiring || gotDelivery != d.ID {
				t.Fatalf("unexpected headers: event=%q delivery=%q want=%q", gotEvent, gotDelivery, d.ID)
			}
			wantSig := SignPayload(secret, gotBody)
			if gotSig != wantSig {
				t.Fatalf("HMAC signature mismatch: got %q want %q", gotSig, wantSig)
			}
			var env Envelope
			if err := json.Unmarshal(gotBody, &env); err != nil {
				t.Fatalf("invalid envelope JSON: %v", err)
			}
			if env.Event != EventAlertFiring || env.ID != d.ID {
				t.Fatalf("unexpected envelope: %+v", env)
			}
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for hook delivery log; callCount=%d", atomic.LoadInt32(&callCount))
}

func TestDispatcherTestDeliveryFailure(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	h, err := store.CreateEventHook("fail-hook", srv.URL, []string{EventNodeEnroll}, "", true)
	if err != nil {
		t.Fatal(err)
	}
	rec, err := store.GetEventHookWithSecret(h.ID)
	if err != nil || rec == nil {
		t.Fatal(err)
	}

	disp := NewDispatcher(store)
	defer disp.Close()

	dlv := disp.DeliverTest(context.Background(), *rec, "admin")
	if dlv.Success || dlv.StatusCode != 500 || dlv.Attempts != 1 {
		t.Fatalf("expected failed test delivery with 500, got %+v", dlv)
	}
}

func TestDispatcherSlowHookIsolation(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	const burstSize = 20
	var (
		healthyMu        sync.Mutex
		healthyLatencies = make([]time.Duration, 0, burstSize)
		slowAttempts     atomic.Int32
	)

	healthySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var env struct {
			Data struct {
				SentUnixNano int64 `json:"sent_ns"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &env); err == nil && env.Data.SentUnixNano > 0 {
			lat := time.Since(time.Unix(0, env.Data.SentUnixNano))
			healthyMu.Lock()
			healthyLatencies = append(healthyLatencies, lat)
			healthyMu.Unlock()
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer healthySrv.Close()

	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		slowAttempts.Add(1)
		select {
		case <-r.Context().Done():
			return
		case <-time.After(120 * time.Millisecond):
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer slowSrv.Close()

	healthyHook, err := store.CreateEventHook("healthy-pagerduty", healthySrv.URL, []string{EventAlertFiring}, "", true)
	if err != nil {
		t.Fatal(err)
	}
	slowHook, err := store.CreateEventHook("slow-slack", slowSrv.URL, []string{EventAlertFiring}, "", true)
	if err != nil {
		t.Fatal(err)
	}

	disp := NewDispatcher(store)
	disp.SetBackoff(50 * time.Millisecond) // 50ms + 200ms retry backoffs
	defer disp.Close()

	// Warm the hook cache so cold-start load doesn't skew latency measurements.
	disp.Emit(EventNodeEnroll, map[string]any{"warmup": true})

	for i := 0; i < burstSize; i++ {
		disp.Emit(EventAlertFiring, map[string]any{
			"seq":     i,
			"sent_ns": time.Now().UnixNano(),
		})
	}

	// Wait for all 20 healthy deliveries.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		healthyMu.Lock()
		n := len(healthyLatencies)
		healthyMu.Unlock()
		if n >= burstSize {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}

	healthyMu.Lock()
	lats := append([]time.Duration(nil), healthyLatencies...)
	healthyMu.Unlock()
	if len(lats) != burstSize {
		t.Fatalf("expected %d healthy deliveries, got %d", burstSize, len(lats))
	}

	sort.Slice(lats, func(i, j int) bool { return lats[i] < lats[j] })
	p95Idx := int(float64(len(lats)-1) * 0.95)
	p95 := lats[p95Idx]
	t.Logf("healthy hook latency under slow-hook burst (n=%d): p50=%v p95=%v max=%v", len(lats), lats[len(lats)/2], p95, lats[len(lats)-1])
	if p95 >= 50*time.Millisecond {
		t.Fatalf("expected healthy hook p95 < 50ms, got %v (all=%v)", p95, lats)
	}

	// Verify slow hook completes all 3 retry attempts for its deliveries.
	// With 4 per-hook workers and 20 events (~610ms each), 5 batches take ~3.1s.
	slowDeadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(slowDeadline) {
		dlvs, err := store.ListHookDeliveries(slowHook.ID, 50)
		if err == nil && len(dlvs) >= burstSize {
			for _, d := range dlvs {
				if d.Success || d.Attempts != 3 || d.StatusCode != 503 {
					t.Fatalf("expected slow hook delivery to exhaust 3 attempts with 503, got %+v", d)
				}
			}
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if got := slowAttempts.Load(); got != burstSize*3 {
		t.Fatalf("expected slow hook to execute %d attempts (3 per event), got %d", burstSize*3, got)
	}

	// Also confirm healthy deliveries were recorded.
	healthyDlvs, err := store.ListHookDeliveries(healthyHook.ID, 50)
	if err != nil || len(healthyDlvs) != burstSize {
		t.Fatalf("expected %d recorded healthy deliveries, got %d (err=%v)", burstSize, len(healthyDlvs), err)
	}
}

func TestDispatcherBurstNoCrossHookDropsAndSaturationLogging(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	var healthyCount atomic.Int32
	healthySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		healthyCount.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer healthySrv.Close()

	blockSlow := make(chan struct{})
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-blockSlow:
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer func() {
		close(blockSlow)
		slowSrv.Close()
	}()

	healthyHook, err := store.CreateEventHook("healthy-burst", healthySrv.URL, []string{EventNodeOffline}, "", true)
	if err != nil {
		t.Fatal(err)
	}
	slowHook, err := store.CreateEventHook("slow-burst", slowSrv.URL, []string{EventNodeOffline}, "", true)
	if err != nil {
		t.Fatal(err)
	}

	var (
		logMu  sync.Mutex
		logBuf bytes.Buffer
	)
	lockedWriter := &syncBuffer{mu: &logMu, buf: &logBuf}

	disp := NewDispatcher(store)
	disp.SetBackoff(10 * time.Millisecond)
	disp.logger = slog.New(slog.NewJSONHandler(lockedWriter, &slog.HandlerOptions{Level: slog.LevelWarn}))
	defer disp.Close()

	// Part 1: 300-event burst must deliver 300/300 to healthy hook with zero drops.
	const burst300 = 300
	for i := 0; i < burst300; i++ {
		disp.Emit(EventNodeOffline, map[string]any{"node_id": fmt.Sprintf("node-%d", i)})
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && healthyCount.Load() < burst300 {
		time.Sleep(10 * time.Millisecond)
	}
	if got := healthyCount.Load(); got != burst300 {
		t.Fatalf("expected healthy hook to receive %d/%d events, got %d", burst300, burst300, got)
	}
	if drops := disp.HookDroppedCount(healthyHook.ID); drops != 0 {
		t.Fatalf("expected 0 drops on healthy hook, got %d", drops)
	}

	// Part 2: Saturate the blocked slow hook's queue beyond defaultHookQueueSize (512).
	// Healthy hook must still receive all events; slow hook drops must increment counters and log warnings.
	const extraBurst = 300
	for i := 0; i < extraBurst; i++ {
		disp.Emit(EventNodeOffline, map[string]any{"node_id": fmt.Sprintf("node-sat-%d", i)})
	}

	deadline2 := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline2) && healthyCount.Load() < burst300+extraBurst {
		time.Sleep(10 * time.Millisecond)
	}
	if got := healthyCount.Load(); got != burst300+extraBurst {
		t.Fatalf("expected healthy hook to receive all %d events during slow-hook saturation, got %d", burst300+extraBurst, got)
	}
	if drops := disp.HookDroppedCount(healthyHook.ID); drops != 0 {
		t.Fatalf("expected 0 drops on healthy hook during slow-hook saturation, got %d", drops)
	}

	slowDrops := disp.HookDroppedCount(slowHook.ID)
	totalDrops := disp.DroppedCount()
	if slowDrops <= 0 || totalDrops != slowDrops {
		t.Fatalf("expected slow hook saturation drops > 0 and totalDrops == slowDrops, got slow=%d total=%d", slowDrops, totalDrops)
	}

	logMu.Lock()
	logs := logBuf.String()
	logMu.Unlock()
	if !strings.Contains(logs, "event hook queue saturated; dropping event") || !strings.Contains(logs, slowHook.ID) {
		t.Fatalf("expected structured warning log mentioning saturation and hook_id %q, got: %s", slowHook.ID, logs)
	}
}

type syncBuffer struct {
	mu  *sync.Mutex
	buf *bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func TestDispatcherHookCacheAndInvalidation(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	var (
		sigMu     sync.Mutex
		lastSig   string
		lastBody  []byte
		recvCount atomic.Int32
	)
	srv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sigMu.Lock()
		lastSig = r.Header.Get("X-Beacon-Signature")
		lastBody = body
		sigMu.Unlock()
		recvCount.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv1.Close()

	var srv2Count atomic.Int32
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		srv2Count.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv2.Close()

	// Seed 20 hooks: 19 subscribed to node.enroll, 1 subscribed to alert.firing.
	for i := 0; i < 19; i++ {
		if _, err := store.CreateEventHook(fmt.Sprintf("hook-%d", i), srv1.URL, []string{EventNodeEnroll}, "secret-old", true); err != nil {
			t.Fatal(err)
		}
	}
	primaryHook, err := store.CreateEventHook("primary", srv1.URL, []string{EventAlertFiring}, "secret-v1", true)
	if err != nil {
		t.Fatal(err)
	}

	disp := NewDispatcher(store)
	defer disp.Close()

	var listCalls atomic.Int32
	origList := disp.listHooksFn
	disp.listHooksFn = func() ([]core.EventHookRecord, error) {
		listCalls.Add(1)
		return origList()
	}

	// Emit 1000 events for an unsubscribed event type (route.downgrade) — should hit DB at most once.
	for i := 0; i < 1000; i++ {
		disp.Emit(EventRouteDowngrade, map[string]any{"i": i})
	}
	if got := listCalls.Load(); got != 1 {
		t.Fatalf("expected ListEventHooksWithSecret to run exactly once for 1000 events, got %d", got)
	}

	// 1. CreateEventHook must invalidate cache immediately.
	createdHook, err := store.CreateEventHook("dynamic-hook", srv2.URL, []string{EventRouteDowngrade}, "", true)
	if err != nil {
		t.Fatal(err)
	}
	disp.Emit(EventRouteDowngrade, map[string]any{"after": "create"})
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && srv2Count.Load() < 1 {
		time.Sleep(10 * time.Millisecond)
	}
	if srv2Count.Load() != 1 {
		t.Fatalf("expected newly created hook to receive event immediately, got %d", srv2Count.Load())
	}
	if got := listCalls.Load(); got != 2 {
		t.Fatalf("expected 2 ListEventHooksWithSecret calls after CreateEventHook, got %d", got)
	}

	// 2. UpdateEventHook (secret rotation) must invalidate cache immediately.
	if _, err := store.UpdateEventHook(primaryHook.ID, "", "", nil, "secret-v2", nil); err != nil {
		t.Fatal(err)
	}
	disp.Emit(EventAlertFiring, map[string]any{"after": "secret-rotate"})
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && recvCount.Load() < 1 {
		time.Sleep(10 * time.Millisecond)
	}
	sigMu.Lock()
	gotSig, gotBody := lastSig, append([]byte(nil), lastBody...)
	sigMu.Unlock()
	if wantSig := SignPayload("secret-v2", gotBody); gotSig != wantSig {
		t.Fatalf("expected rotated secret signature %q, got %q", wantSig, gotSig)
	}

	// 3. Disabling a hook via UpdateEventHook must remove its per-hook queue immediately.
	disabled := false
	if _, err := store.UpdateEventHook(createdHook.ID, "", "", nil, "", &disabled); err != nil {
		t.Fatal(err)
	}
	disp.mu.RLock()
	_, stillQueued := disp.queues[createdHook.ID]
	disp.mu.RUnlock()
	if stillQueued {
		t.Fatalf("expected disabled hook %q queue to be removed immediately", createdHook.ID)
	}

	// 4. DeleteEventHook must remove its per-hook queue immediately and stop deliveries.
	if err := store.DeleteEventHook(primaryHook.ID); err != nil {
		t.Fatal(err)
	}
	disp.mu.RLock()
	_, primaryStillQueued := disp.queues[primaryHook.ID]
	disp.mu.RUnlock()
	if primaryStillQueued {
		t.Fatalf("expected deleted hook %q queue to be removed immediately", primaryHook.ID)
	}
	beforeDeleteCount := recvCount.Load()
	disp.Emit(EventAlertFiring, map[string]any{"after": "delete"})
	time.Sleep(50 * time.Millisecond)
	if recvCount.Load() != beforeDeleteCount {
		t.Fatalf("expected no deliveries to deleted hook, count changed from %d to %d", beforeDeleteCount, recvCount.Load())
	}
}

func TestDispatcherConcurrentEmitAndClose(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "1")
	store, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	h, err := store.CreateEventHook("race-hook", srv.URL, []string{EventAlertFiring}, "sec", true)
	if err != nil {
		t.Fatal(err)
	}

	disp := NewDispatcher(store)
	disp.SetBackoff(5 * time.Millisecond)

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				disp.Emit(EventAlertFiring, map[string]any{"g": id, "i": i})
			}
		}(g)
	}

	// Concurrently mutate hook and close dispatcher.
	time.Sleep(5 * time.Millisecond)
	_, _ = store.UpdateEventHook(h.ID, "race-hook-v2", "", nil, "", nil)
	disp.Close()
	wg.Wait()
	// Calling Close again and Emit after Close must be safe no-ops.
	disp.Close()
	disp.Emit(EventAlertFiring, map[string]any{"after": "close"})
}

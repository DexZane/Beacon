package alert

import (
	"errors"
	"fmt"
	"io"
	"net/http"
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

type spyAlertStore struct {
	*core.Store
	engine *Engine

	listChannelsCalls atomic.Int32
	batchPersistCalls atomic.Int32
	lastCreatedCount  atomic.Int32
	lastResolvedCount atomic.Int32
	lockHeldInStore   atomic.Bool

	mu              sync.Mutex
	persistErr      error
	onBatchPersist  func(created []protocol.AlertEvent, resolvedIDs []string)
}

func (s *spyAlertStore) checkUnlocked() {
	if s.engine == nil {
		return
	}
	if s.engine.mu.TryLock() {
		s.engine.mu.Unlock()
	} else {
		s.lockHeldInStore.Store(true)
	}
}

func (s *spyAlertStore) ListChannelsWithConfig() ([]core.ChannelRecord, error) {
	s.checkUnlocked()
	s.listChannelsCalls.Add(1)
	return s.Store.ListChannelsWithConfig()
}

func (s *spyAlertStore) BatchPersistAlertEvents(created []protocol.AlertEvent, resolvedIDs []string, resolvedAt int64) error {
	s.checkUnlocked()
	s.batchPersistCalls.Add(1)
	s.lastCreatedCount.Store(int32(len(created)))
	s.lastResolvedCount.Store(int32(len(resolvedIDs)))

	s.mu.Lock()
	hook := s.onBatchPersist
	err := s.persistErr
	s.mu.Unlock()

	if hook != nil {
		hook(created, resolvedIDs)
	}
	if err != nil {
		return err
	}
	return s.Store.BatchPersistAlertEvents(created, resolvedIDs, resolvedAt)
}

func openCleanStore(t *testing.T) *core.Store {
	t.Helper()
	cs, err := core.Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	existing, _ := cs.ListAlertRules()
	for _, r := range existing {
		_ = cs.DeleteAlertRule(r.ID)
	}
	return cs
}

func TestEvaluateBurstSingleTransactionAndSingleChannelLoad(t *testing.T) {
	cs := openCleanStore(t)

	// Create 3 enabled channels to verify channel loading/decryption runs once per cycle.
	for i := 0; i < 3; i++ {
		if _, err := cs.CreateChannel(fmt.Sprintf("Hook-%d", i), "webhook", protocol.ChannelConfig{
			WebhookURL:    fmt.Sprintf("https://example.invalid/hook-%d", i),
			WebhookSecret: fmt.Sprintf("sec-%d", i),
		}); err != nil {
			t.Fatalf("CreateChannel: %v", err)
		}
	}

	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:             "rule-burst-cpu",
		Name:           "CPU Burst",
		Metric:         "cpu",
		Operator:       "gte",
		Threshold:      80,
		DurationSec:    0,
		NotifyRecovery: false, // Also verifies deferred onEvent on non-recovery resolve runs outside e.mu
		Enabled:        true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	var onEventLockHeld atomic.Bool
	var onEventCount atomic.Int32
	var eng *Engine
	eng = NewEngine(cs, func(ev protocol.AlertEvent) {
		onEventCount.Add(1)
		if eng.mu.TryLock() {
			eng.mu.Unlock()
		} else {
			onEventLockHeld.Store(true)
		}
	})

	spy := &spyAlertStore{Store: cs, engine: eng}
	eng.core = spy

	var webhookHits atomic.Int32
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			webhookHits.Add(1)
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
			}, nil
		}),
	}

	// 5 nodes in distinct groups -> 5 firing alerts, 5 unsuppressed jobs, 3 channels -> 15 webhook deliveries.
	nodes := make([]protocol.NodeItem, 5)
	for i := 0; i < 5; i++ {
		nodes[i] = protocol.NodeItem{
			ID:     fmt.Sprintf("n-%d", i),
			Name:   fmt.Sprintf("Node-%d", i),
			Group:  fmt.Sprintf("grp-%d", i),
			Status: "online",
			Live:   protocol.LiveSnapshot{CPU: 95},
		}
	}

	eng.EvaluateWithCerts(nodes, nil, nil, nil)

	if spy.batchPersistCalls.Load() != 1 {
		t.Fatalf("expected 1 batched persist call, got %d", spy.batchPersistCalls.Load())
	}
	if spy.lastCreatedCount.Load() != 5 || spy.lastResolvedCount.Load() != 0 {
		t.Fatalf("expected 5 created / 0 resolved in batch, got %d / %d", spy.lastCreatedCount.Load(), spy.lastResolvedCount.Load())
	}
	if spy.listChannelsCalls.Load() != 1 {
		t.Fatalf("expected ListChannelsWithConfig called once per cycle, got %d", spy.listChannelsCalls.Load())
	}
	if spy.lockHeldInStore.Load() {
		t.Fatalf("e.mu must not be held during store persistence or channel loading")
	}
	if onEventLockHeld.Load() {
		t.Fatalf("e.mu must not be held during onEvent callback")
	}
	if onEventCount.Load() != 5 {
		t.Fatalf("expected 5 firing onEvent callbacks, got %d", onEventCount.Load())
	}

	deadline := time.Now().Add(2 * time.Second)
	for webhookHits.Load() < 15 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if webhookHits.Load() != 15 {
		t.Fatalf("expected 15 webhook deliveries (5 jobs * 3 channels), got %d", webhookHits.Load())
	}

	firingInDB, err := cs.ListFiringAlertEvents()
	if err != nil || len(firingInDB) != 5 {
		t.Fatalf("expected 5 firing events persisted in SQLite, got len=%d err=%v", len(firingInDB), err)
	}

	// Recover all 5 nodes (NotifyRecovery is false):
	// Should batch-resolve in 1 transaction, invoke 5 deferred onEvent callbacks outside e.mu,
	// and skip ListChannelsWithConfig completely.
	for i := range nodes {
		nodes[i].Live.CPU = 10
	}
	eng.EvaluateWithCerts(nodes, nil, nil, nil)

	if spy.batchPersistCalls.Load() != 2 {
		t.Fatalf("expected 2nd batched persist call on recovery, got %d", spy.batchPersistCalls.Load())
	}
	if spy.lastCreatedCount.Load() != 0 || spy.lastResolvedCount.Load() != 5 {
		t.Fatalf("expected 0 created / 5 resolved in recovery batch, got %d / %d", spy.lastCreatedCount.Load(), spy.lastResolvedCount.Load())
	}
	if spy.listChannelsCalls.Load() != 1 {
		t.Fatalf("expected no ListChannelsWithConfig call when NotifyRecovery=false, got %d", spy.listChannelsCalls.Load())
	}
	if onEventCount.Load() != 10 {
		t.Fatalf("expected 5 additional resolved onEvent callbacks, got total %d", onEventCount.Load())
	}
	if spy.lockHeldInStore.Load() || onEventLockHeld.Load() {
		t.Fatalf("e.mu must never be held during store calls or deferred onEvent callbacks")
	}
}

func TestEvaluatePersistFailureRollback(t *testing.T) {
	cs := openCleanStore(t)
	if _, err := cs.CreateChannel("Hook", "webhook", protocol.ChannelConfig{
		WebhookURL: "https://example.invalid/hook",
	}); err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-fail-test",
		Name:        "CPU High",
		Metric:      "cpu",
		Operator:    "gte",
		Threshold:   80,
		DurationSec: 0,
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	var onEventCalls atomic.Int32
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		onEventCalls.Add(1)
	})
	spy := &spyAlertStore{Store: cs, engine: eng}
	spy.persistErr = errors.New("sqlite busy")
	eng.core = spy

	var webhookHits atomic.Int32
	eng.notifier.client = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			webhookHits.Add(1)
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
			}, nil
		}),
	}

	nodes := []protocol.NodeItem{
		{ID: "n1", Name: "N1", Group: "g1", Status: "online", Live: protocol.LiveSnapshot{CPU: 95}},
	}
	eng.EvaluateWithCerts(nodes, nil, nil, nil)

	if onEventCalls.Load() != 0 {
		t.Fatalf("failed batch persist must not invoke onEvent, got %d", onEventCalls.Load())
	}
	if spy.listChannelsCalls.Load() != 0 {
		t.Fatalf("failed batch persist must not load notification channels, got %d", spy.listChannelsCalls.Load())
	}
	eng.mu.Lock()
	st := eng.states[key{ruleID: "rule-fail-test", nodeID: "n1"}]
	if st != nil && st.firingEvent != nil {
		eng.mu.Unlock()
		t.Fatalf("failed firing event must not remain active in e.states")
	}
	eng.mu.Unlock()

	// Clear error and re-evaluate -> should now succeed, commit firing state, and emit onEvent.
	spy.mu.Lock()
	spy.persistErr = nil
	spy.mu.Unlock()

	eng.EvaluateWithCerts(nodes, nil, nil, nil)
	if onEventCalls.Load() != 1 {
		t.Fatalf("expected 1 onEvent after retry succeeds, got %d", onEventCalls.Load())
	}
	eng.mu.Lock()
	st = eng.states[key{ruleID: "rule-fail-test", nodeID: "n1"}]
	if st == nil || st.firingEvent == nil {
		eng.mu.Unlock()
		t.Fatalf("expected firing state committed after successful persist")
	}
	eng.mu.Unlock()
}

func TestEvaluateCertDaysIndexAccuracy(t *testing.T) {
	cs := openCleanStore(t)
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-cert-min",
		Name:        "Any Cert Expiring",
		Metric:      "cert_days",
		Operator:    "lte",
		Threshold:   10,
		DurationSec: 0,
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-cert-task",
		Name:        "Specific Task Cert Expiring",
		Metric:      "cert_days",
		ProbeTaskID: "task-b",
		Operator:    "lte",
		Threshold:   10,
		DurationSec: 0,
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	var mu sync.Mutex
	var events []protocol.AlertEvent
	eng := NewEngine(cs, func(ev protocol.AlertEvent) {
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
	})

	certStats := map[ts.NodeTaskKey]int{
		{NodeID: "n1", TaskID: "task-a"}: 45,
		{NodeID: "n1", TaskID: "task-b"}: 12,
		{NodeID: "n1", TaskID: "task-c"}: 5, // min for n1 is 5 -> triggers rule-cert-min, NOT rule-cert-task
		{NodeID: "n2", TaskID: "task-a"}: 30,
		{NodeID: "n2", TaskID: "task-b"}: -2, // expired cert (-2 days) -> triggers both rules
		{NodeID: "n3", TaskID: "task-a"}: 20, // above threshold -> triggers neither
	}
	certMin := buildCertMinByNode(certStats)
	if certMin["n1"] != 5 || certMin["n2"] != -2 || certMin["n3"] != 20 {
		t.Fatalf("unexpected certMinByNode: %+v", certMin)
	}
	if _, ok := certMin["n4"]; ok {
		t.Fatalf("expected missing node n4 not to exist in certMinByNode")
	}

	nodes := []protocol.NodeItem{
		{ID: "n1", Name: "N1", Status: "online"},
		{ID: "n2", Name: "N2", Status: "online"},
		{ID: "n3", Name: "N3", Status: "online"},
		{ID: "n4", Name: "N4", Status: "online"}, // no cert stats
	}

	eng.EvaluateWithCerts(nodes, nil, nil, certStats)

	byKey := map[key]float64{}
	for _, ev := range events {
		byKey[key{ruleID: ev.RuleID, nodeID: ev.NodeID}] = ev.Value
	}
	if len(byKey) != 3 {
		t.Fatalf("expected 3 cert_days firing events, got %+v", byKey)
	}
	if v, ok := byKey[key{ruleID: "rule-cert-min", nodeID: "n1"}]; !ok || v != 5 {
		t.Fatalf("expected rule-cert-min on n1 with value 5, got ok=%v v=%v", ok, v)
	}
	if v, ok := byKey[key{ruleID: "rule-cert-min", nodeID: "n2"}]; !ok || v != -2 {
		t.Fatalf("expected rule-cert-min on n2 with value -2, got ok=%v v=%v", ok, v)
	}
	if v, ok := byKey[key{ruleID: "rule-cert-task", nodeID: "n2"}]; !ok || v != -2 {
		t.Fatalf("expected rule-cert-task on n2 with value -2, got ok=%v v=%v", ok, v)
	}
}

func TestEvaluateConcurrentManualResolveAndInvalidate(t *testing.T) {
	cs := openCleanStore(t)
	if err := cs.CreateAlertRule(protocol.AlertRule{
		ID:          "rule-conc",
		Name:        "CPU Conc",
		Metric:      "cpu",
		Operator:    "gte",
		Threshold:   80,
		DurationSec: 0,
		Enabled:     true,
	}); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	eng := NewEngine(cs, func(ev protocol.AlertEvent) {})
	spy := &spyAlertStore{Store: cs, engine: eng}
	eng.core = spy

	// Step 1: Fire an alert on n1 so it is already firing.
	n1Hot := protocol.NodeItem{ID: "n1", Name: "N1", Status: "online", Live: protocol.LiveSnapshot{CPU: 95}}
	n2Hot := protocol.NodeItem{ID: "n2", Name: "N2", Status: "online", Live: protocol.LiveSnapshot{CPU: 95}}
	eng.EvaluateWithCerts([]protocol.NodeItem{n1Hot}, nil, nil, nil)

	eng.mu.Lock()
	n1EventID := eng.states[key{ruleID: "rule-conc", nodeID: "n1"}].firingEvent.ID
	eng.mu.Unlock()

	// Step 2: Trigger a new firing alert on n2 while pausing BatchPersistAlertEvents mid-flight.
	inPersist := make(chan string, 1)
	releasePersist := make(chan struct{})
	spy.mu.Lock()
	spy.onBatchPersist = func(created []protocol.AlertEvent, resolvedIDs []string) {
		if len(created) > 0 {
			inPersist <- created[0].ID
		} else {
			inPersist <- ""
		}
		<-releasePersist
	}
	spy.mu.Unlock()

	evalDone := make(chan struct{})
	go func() {
		defer close(evalDone)
		eng.EvaluateWithCerts([]protocol.NodeItem{n1Hot, n2Hot}, nil, nil, nil)
	}()

	var n2EventID string
	select {
	case n2EventID = <-inPersist:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for BatchPersistAlertEvents to start")
	}
	if n2EventID == "" {
		t.Fatal("expected n2 event ID in flight")
	}

	// While DB persistence is blocked, InvalidateRulesCache and AcknowledgeManualResolve MUST NOT block or deadlock.
	adminDone := make(chan struct{})
	go func() {
		defer close(adminDone)
		eng.InvalidateRulesCache()
		eng.AcknowledgeManualResolve(n1EventID)
		eng.AcknowledgeManualResolve(n2EventID)
	}()

	select {
	case <-adminDone:
	case <-time.After(1 * time.Second):
		close(releasePersist)
		t.Fatal("InvalidateRulesCache or AcknowledgeManualResolve blocked while persistence was in flight")
	}

	close(releasePersist)
	select {
	case <-evalDone:
	case <-time.After(2 * time.Second):
		t.Fatal("EvaluateWithCerts did not finish after persistence resumed")
	}

	// Both manual resolutions must be preserved after Phase 3 commits.
	eng.mu.Lock()
	st1 := eng.states[key{ruleID: "rule-conc", nodeID: "n1"}]
	st2 := eng.states[key{ruleID: "rule-conc", nodeID: "n2"}]
	eng.mu.Unlock()
	if st1 != nil && st1.firingEvent != nil {
		t.Fatalf("expected manual resolve for pre-existing n1 event to be preserved, got %+v", st1.firingEvent)
	}
	if st2 != nil && st2.firingEvent != nil {
		t.Fatalf("expected manual resolve for in-flight n2 event to be preserved, got %+v", st2.firingEvent)
	}

	// Step 3: Race-detector stress loop with concurrent EvaluateWithCerts, InvalidateRulesCache, and AcknowledgeManualResolve.
	spy.mu.Lock()
	spy.onBatchPersist = nil
	spy.mu.Unlock()

	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(2)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
				eng.InvalidateRulesCache()
			}
		}
	}()
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
				eng.AcknowledgeManualResolve(n1EventID)
				eng.AcknowledgeManualResolve(n2EventID)
			}
		}
	}()

	n1Cool := n1Hot
	n1Cool.Live.CPU = 10
	for i := 0; i < 15; i++ {
		if i%2 == 0 {
			eng.EvaluateWithCerts([]protocol.NodeItem{n1Hot}, nil, nil, nil)
		} else {
			eng.EvaluateWithCerts([]protocol.NodeItem{n1Cool}, nil, nil, nil)
		}
	}
	close(stop)
	wg.Wait()
}

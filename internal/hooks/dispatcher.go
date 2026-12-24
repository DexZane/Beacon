package hooks

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

const (
	EventNodeEnroll           = "node.enroll"
	EventNodeOffline          = "node.offline"
	EventAlertFiring          = "alert.firing"
	EventAlertResolved        = "alert.resolved"
	EventTrafficQuotaExceeded = "traffic.quota_exceeded"
	EventRouteDowngrade       = "route.downgrade"
	EventHookTest             = "hook.test"

	defaultHookQueueSize         = 512
	defaultPerHookWorkers        = 4
	defaultDeliveryQueueSize     = 1024
	defaultDeliveryBatchSize     = 64
	defaultDeliveryFlushInterval = 20 * time.Millisecond
)

var ValidSubscribableEvents = []string{
	EventNodeEnroll,
	EventNodeOffline,
	EventAlertFiring,
	EventAlertResolved,
	EventTrafficQuotaExceeded,
	EventRouteDowngrade,
}

func IsValidEvent(ev string) bool {
	for _, v := range ValidSubscribableEvents {
		if v == ev {
			return true
		}
	}
	return false
}

type Envelope struct {
	ID        string `json:"id"`
	Event     string `json:"event"`
	Timestamp int64  `json:"timestamp"`
	Data      any    `json:"data"`
}

func SignPayload(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

type hookJob struct {
	rec   core.EventHookRecord
	event string
	data  any
}

type hookQueue struct {
	hookID   string
	ch       chan hookJob
	ctx      context.Context
	cancel   context.CancelFunc
	stopOnce sync.Once
	dropped  atomic.Int64
}

func (hq *hookQueue) stop() {
	hq.stopOnce.Do(func() {
		hq.cancel()
	})
}

type deliveryTarget struct {
	rec core.EventHookRecord
	hq  *hookQueue
}

type Dispatcher struct {
	core        *core.Store
	client      *http.Client
	maxAttempts int
	baseBackoff atomic.Int64 // nanoseconds

	queueSize   int
	hookWorkers int
	listHooksFn func() ([]core.EventHookRecord, error)
	logger      *slog.Logger

	mu             sync.RWMutex
	closed         bool
	cachedHooks    []core.EventHookRecord
	cacheLoaded    bool
	cachedVersion  uint64
	queues         map[string]*hookQueue
	unsubHookEvent func()

	ctx        context.Context
	cancel     context.CancelFunc
	stopCh     chan struct{}
	stopOnce   sync.Once
	workersWg  sync.WaitGroup
	deliveryCh chan protocol.HookDelivery
	recorderWg sync.WaitGroup

	droppedTotal atomic.Int64
}

func NewDispatcher(c *core.Store) *Dispatcher {
	ctx, cancel := context.WithCancel(context.Background())
	d := &Dispatcher{
		core:        c,
		client:      netutil.NewSafeHTTPClient(8 * time.Second),
		maxAttempts: 3,
		queueSize:   defaultHookQueueSize,
		hookWorkers: defaultPerHookWorkers,
		queues:      make(map[string]*hookQueue),
		ctx:         ctx,
		cancel:      cancel,
		stopCh:      make(chan struct{}),
		deliveryCh:  make(chan protocol.HookDelivery, defaultDeliveryQueueSize),
	}
	d.baseBackoff.Store(int64(1 * time.Second))
	if c != nil {
		d.listHooksFn = c.ListEventHooksWithSecret
		d.unsubHookEvent = c.OnEventHooksChanged(d.onHookChanged)
	}
	d.recorderWg.Add(1)
	go d.deliveryRecorder()
	return d
}

// SetBackoff overrides the base retry backoff duration (useful in tests).
func (d *Dispatcher) SetBackoff(base time.Duration) {
	d.baseBackoff.Store(int64(base))
}

func (d *Dispatcher) getBaseBackoff() time.Duration {
	return time.Duration(d.baseBackoff.Load())
}

func (d *Dispatcher) log() *slog.Logger {
	if d.logger != nil {
		return d.logger
	}
	return slog.Default()
}

// InvalidateCache marks the in-memory hook cache stale so the next Emit reloads from store.
func (d *Dispatcher) InvalidateCache() {
	if d == nil {
		return
	}
	d.mu.Lock()
	d.cacheLoaded = false
	d.mu.Unlock()
}

// DroppedCount returns the total number of events dropped across all per-hook queues due to saturation.
func (d *Dispatcher) DroppedCount() int64 {
	if d == nil {
		return 0
	}
	return d.droppedTotal.Load()
}

// HookDroppedCount returns the number of events dropped for the specified hook ID.
func (d *Dispatcher) HookDroppedCount(hookID string) int64 {
	if d == nil {
		return 0
	}
	d.mu.RLock()
	hq := d.queues[hookID]
	d.mu.RUnlock()
	if hq == nil {
		return 0
	}
	return hq.dropped.Load()
}

func (d *Dispatcher) onHookChanged(hookID string, removed bool) {
	d.mu.Lock()
	d.cacheLoaded = false
	if removed && hookID != "" {
		if hq, ok := d.queues[hookID]; ok {
			hq.stop()
			delete(d.queues, hookID)
		}
	}
	d.mu.Unlock()
}

func (d *Dispatcher) Close() {
	if d == nil {
		return
	}
	d.stopOnce.Do(func() {
		d.mu.Lock()
		d.closed = true
		unsub := d.unsubHookEvent
		d.unsubHookEvent = nil
		for id, hq := range d.queues {
			hq.stop()
			delete(d.queues, id)
		}
		d.mu.Unlock()

		if unsub != nil {
			unsub()
		}
		d.cancel()
		close(d.stopCh)
		d.workersWg.Wait()
		close(d.deliveryCh)
		d.recorderWg.Wait()
	})
}

// Emit asynchronously enqueues an event for delivery to all enabled subscribed hooks.
func (d *Dispatcher) Emit(event string, data any) {
	if d == nil {
		return
	}
	select {
	case <-d.stopCh:
		return
	default:
	}

	var currentVersion uint64
	if d.core != nil {
		currentVersion = d.core.EventHooksVersion()
	}

	var targets []deliveryTarget
	needsRefresh := false

	d.mu.RLock()
	if d.closed {
		d.mu.RUnlock()
		return
	}
	if !d.cacheLoaded || (d.core != nil && d.cachedVersion != currentVersion) {
		needsRefresh = true
	} else {
		for _, rec := range d.cachedHooks {
			if !rec.Enabled || !hookSubscribes(rec.Events, event) {
				continue
			}
			hq := d.queues[rec.ID]
			if hq == nil {
				needsRefresh = true
				break
			}
			targets = append(targets, deliveryTarget{rec: rec, hq: hq})
		}
	}
	d.mu.RUnlock()

	if needsRefresh {
		targets = d.refreshAndMatch(event)
	}

	for _, target := range targets {
		job := hookJob{
			rec:   target.rec,
			event: event,
			data:  data,
		}
		select {
		case <-d.stopCh:
			return
		case <-target.hq.ctx.Done():
			continue
		case target.hq.ch <- job:
		default:
			hookDrops := target.hq.dropped.Add(1)
			totalDrops := d.droppedTotal.Add(1)
			d.log().Warn("event hook queue saturated; dropping event",
				"hook_id", target.rec.ID,
				"hook_name", target.rec.Name,
				"event", event,
				"queue_cap", cap(target.hq.ch),
				"hook_dropped", hookDrops,
				"total_dropped", totalDrops,
			)
		}
	}
}

func (d *Dispatcher) refreshAndMatch(event string) []deliveryTarget {
	d.mu.Lock()
	defer d.mu.Unlock()

	if d.closed {
		return nil
	}

	var currentVersion uint64
	if d.core != nil {
		currentVersion = d.core.EventHooksVersion()
	}

	if !d.cacheLoaded || (d.core != nil && d.cachedVersion != currentVersion) {
		if d.listHooksFn == nil {
			return nil
		}
		recs, err := d.listHooksFn()
		if err != nil {
			d.log().Warn("failed to load event hooks for dispatch", "err", err)
			return nil
		}

		activeIDs := make(map[string]struct{}, len(recs))
		for _, rec := range recs {
			if rec.Enabled {
				activeIDs[rec.ID] = struct{}{}
			}
		}
		for id, hq := range d.queues {
			if _, ok := activeIDs[id]; !ok {
				hq.stop()
				delete(d.queues, id)
			}
		}
		for _, rec := range recs {
			if !rec.Enabled {
				continue
			}
			if _, ok := d.queues[rec.ID]; !ok {
				d.startHookQueueLocked(rec.ID)
			}
		}

		d.cachedHooks = recs
		d.cacheLoaded = true
		d.cachedVersion = currentVersion
	}

	var targets []deliveryTarget
	for _, rec := range d.cachedHooks {
		if !rec.Enabled || !hookSubscribes(rec.Events, event) {
			continue
		}
		hq, ok := d.queues[rec.ID]
		if !ok {
			hq = d.startHookQueueLocked(rec.ID)
		}
		targets = append(targets, deliveryTarget{rec: rec, hq: hq})
	}
	return targets
}

func (d *Dispatcher) startHookQueueLocked(hookID string) *hookQueue {
	qSize := d.queueSize
	if qSize <= 0 {
		qSize = defaultHookQueueSize
	}
	workers := d.hookWorkers
	if workers <= 0 {
		workers = defaultPerHookWorkers
	}
	qCtx, qCancel := context.WithCancel(d.ctx)
	hq := &hookQueue{
		hookID: hookID,
		ch:     make(chan hookJob, qSize),
		ctx:    qCtx,
		cancel: qCancel,
	}
	d.queues[hookID] = hq
	for i := 0; i < workers; i++ {
		d.workersWg.Add(1)
		go d.hookWorker(hq)
	}
	return hq
}

func (d *Dispatcher) hookWorker(hq *hookQueue) {
	defer d.workersWg.Done()
	for {
		select {
		case <-hq.ctx.Done():
			return
		case <-d.stopCh:
			return
		default:
		}
		select {
		case <-hq.ctx.Done():
			return
		case <-d.stopCh:
			return
		case job := <-hq.ch:
			ctx, cancel := context.WithTimeout(hq.ctx, 30*time.Second)
			dlv := d.deliver(ctx, job.rec, job.event, job.data, d.maxAttempts)
			cancel()
			d.enqueueDeliveryRecord(dlv)
		}
	}
}

func (d *Dispatcher) enqueueDeliveryRecord(dlv protocol.HookDelivery) {
	select {
	case d.deliveryCh <- dlv:
	case <-d.stopCh:
	}
}

func (d *Dispatcher) deliveryRecorder() {
	defer d.recorderWg.Done()
	batch := make([]protocol.HookDelivery, 0, defaultDeliveryBatchSize)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		if d.core != nil {
			_ = d.core.RecordHookDeliveries(batch)
		}
		batch = batch[:0]
	}

	var timer *time.Timer
	var timerCh <-chan time.Time
	stopTimer := func() {
		if timer != nil {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timerCh = nil
		}
	}

	for {
		select {
		case dlv, ok := <-d.deliveryCh:
			if !ok {
				stopTimer()
				flush()
				return
			}
			batch = append(batch, dlv)
			if len(batch) >= defaultDeliveryBatchSize {
				stopTimer()
				flush()
			} else if timerCh == nil {
				if timer == nil {
					timer = time.NewTimer(defaultDeliveryFlushInterval)
				} else {
					timer.Reset(defaultDeliveryFlushInterval)
				}
				timerCh = timer.C
			}
		case <-timerCh:
			timerCh = nil
			flush()
		}
	}
}

func hookSubscribes(events []string, event string) bool {
	for _, e := range events {
		if e == event || e == "*" {
			return true
		}
	}
	return false
}

// DeliverTest sends a single synchronous test event to the specified hook and records the delivery.
func (d *Dispatcher) DeliverTest(ctx context.Context, rec core.EventHookRecord, actor string) protocol.HookDelivery {
	data := map[string]any{
		"message": fmt.Sprintf("Beacon event hook test triggered by %s", actor),
		"hook_id": rec.ID,
		"name":    rec.Name,
	}
	dlv := d.deliver(ctx, rec, EventHookTest, data, 1)
	if d.core != nil {
		_ = d.core.RecordHookDelivery(dlv)
	}
	return dlv
}

func (d *Dispatcher) deliver(ctx context.Context, rec core.EventHookRecord, event string, data any, maxAttempts int) protocol.HookDelivery {
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	deliveryID := "dlv-" + core.RandomHex(6)
	now := time.Now()
	env := Envelope{
		ID:        deliveryID,
		Event:     event,
		Timestamp: now.Unix(),
		Data:      data,
	}
	body, err := json.Marshal(env)
	if err != nil {
		return protocol.HookDelivery{
			ID:        deliveryID,
			HookID:    rec.ID,
			Event:     event,
			Success:   false,
			Attempts:  1,
			Error:     err.Error(),
			CreatedAt: now.Unix(),
		}
	}

	var lastStatus int
	var lastErr string
	attempts := 0
	start := time.Now()

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		attempts = attempt
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, rec.URL, bytes.NewReader(body))
		if reqErr != nil {
			lastErr = reqErr.Error()
			break
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Beacon-Hook/2.0")
		req.Header.Set("X-Beacon-Event", event)
		req.Header.Set("X-Beacon-Delivery", deliveryID)
		if strings.TrimSpace(rec.Secret) != "" {
			req.Header.Set("X-Beacon-Signature", SignPayload(rec.Secret, body))
		}

		resp, doErr := d.client.Do(req)
		if doErr != nil {
			lastStatus = 0
			lastErr = doErr.Error()
		} else {
			lastStatus = resp.StatusCode
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				return protocol.HookDelivery{
					ID:         deliveryID,
					HookID:     rec.ID,
					Event:      event,
					StatusCode: resp.StatusCode,
					Success:    true,
					Attempts:   attempts,
					DurationMs: time.Since(start).Milliseconds(),
					CreatedAt:  now.Unix(),
				}
			}
			lastErr = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}

		if attempt < maxAttempts {
			baseBackoff := d.getBaseBackoff()
			wait := baseBackoff * time.Duration(1<<uint(attempt-1))
			if attempt >= 2 {
				wait = baseBackoff * 4
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				lastErr = ctx.Err().Error()
				attempt = maxAttempts
			case <-d.stopCh:
				timer.Stop()
				attempt = maxAttempts
			case <-timer.C:
			}
		}
	}

	return protocol.HookDelivery{
		ID:         deliveryID,
		HookID:     rec.ID,
		Event:      event,
		StatusCode: lastStatus,
		Success:    false,
		Attempts:   attempts,
		Error:      lastErr,
		DurationMs: time.Since(start).Milliseconds(),
		CreatedAt:  now.Unix(),
	}
}

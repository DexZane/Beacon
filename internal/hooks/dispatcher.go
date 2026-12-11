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
	"net/http"
	"strings"
	"sync"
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

type dispatchJob struct {
	event string
	data  any
}

type Dispatcher struct {
	core        *core.Store
	client      *http.Client
	maxAttempts int
	baseBackoff time.Duration

	queue    chan dispatchJob
	stopCh   chan struct{}
	stopOnce sync.Once
	wg       sync.WaitGroup
}

func NewDispatcher(c *core.Store) *Dispatcher {
	d := &Dispatcher{
		core:        c,
		client:      netutil.NewSafeHTTPClient(8 * time.Second),
		maxAttempts: 3,
		baseBackoff: 1 * time.Second,
		queue:       make(chan dispatchJob, 256),
		stopCh:      make(chan struct{}),
	}
	for i := 0; i < 2; i++ {
		d.wg.Add(1)
		go d.worker()
	}
	return d
}

// SetBackoff overrides the base retry backoff duration (useful in tests).
func (d *Dispatcher) SetBackoff(base time.Duration) {
	d.baseBackoff = base
}

func (d *Dispatcher) Close() {
	d.stopOnce.Do(func() {
		close(d.stopCh)
		d.wg.Wait()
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
	select {
	case d.queue <- dispatchJob{event: event, data: data}:
	default:
		// Drop if queue is saturated to avoid blocking hot telemetry/alert paths
	}
}

func (d *Dispatcher) worker() {
	defer d.wg.Done()
	for {
		select {
		case <-d.stopCh:
			return
		case job := <-d.queue:
			d.handleJob(job)
		}
	}
}

func (d *Dispatcher) handleJob(job dispatchJob) {
	recs, err := d.core.ListEventHooksWithSecret()
	if err != nil || len(recs) == 0 {
		return
	}
	for _, rec := range recs {
		if !rec.Enabled || !hookSubscribes(rec.Events, job.event) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		dlv := d.deliver(ctx, rec, job.event, job.data, d.maxAttempts)
		cancel()
		_ = d.core.RecordHookDelivery(dlv)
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
	_ = d.core.RecordHookDelivery(dlv)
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
			wait := d.baseBackoff * time.Duration(1<<uint(attempt-1))
			if attempt >= 2 {
				wait = d.baseBackoff * 4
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

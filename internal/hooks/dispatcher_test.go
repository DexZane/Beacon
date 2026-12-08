package hooks

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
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

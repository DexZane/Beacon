package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/protocol"
)

func TestTelemetryRingBufferRetainsScalarsAndEvictsOldest(t *testing.T) {
	buf := newTelemetryRingBuffer(3)
	for i := 0; i < 5; i++ {
		snap := protocol.LiveSnapshot{
			TS:          int64(1000 + i*2),
			CPU:         float64(10 + i),
			NetTotalIn:  int64(100 * (i + 1)),
			NetTotalOut: int64(200 * (i + 1)),
			Uptime:      int64(500 + i*2),
			TCPConns:    1,
			UDPConns:    1,
			NetConns: &protocol.NetConnStat{
				TCPEstablished: 50 + i,
				UDPActive:      10 + i,
			},
			NICs: []protocol.NICStat{{Name: "eth0", RxBps: 999}},
		}
		buf.Push(snap.BackfillPoint())
	}

	got := buf.Drain()
	if len(got) != 3 {
		t.Fatalf("expected 3 buffered points, got %d", len(got))
	}
	if got[0].TS != 1004 || got[1].TS != 1006 || got[2].TS != 1008 {
		t.Fatalf("unexpected timestamps after eviction: %+v", got)
	}
	if got[2].TCPConns != 54 || got[2].UDPConns != 14 {
		t.Fatalf("expected NetConns TCPEstablished/UDPActive copied, got tcp=%d udp=%d", got[2].TCPConns, got[2].UDPConns)
	}
	if again := buf.Drain(); len(again) != 0 {
		t.Fatalf("expected empty ring buffer after Drain, got %d", len(again))
	}
}

func TestFlushTelemetryBackfillRestoresOnWriteFailure(t *testing.T) {
	pts := []protocol.TelemetryBackfillPoint{
		{TS: 1000, CPU: 10, NetTotalIn: 100},
		{TS: 1002, CPU: 20, NetTotalIn: 200},
		{TS: 1004, CPU: 30, NetTotalIn: 300},
		{TS: 1006, CPU: 40, NetTotalIn: 400},
	}

	// 1. Batch mode write failure restores all unsent points in order.
	batchBuf := newTelemetryRingBuffer(150)
	for _, p := range pts {
		batchBuf.Push(p)
	}
	errWrite := errors.New("broken pipe")
	err := flushTelemetryBackfill(batchBuf, true, 4, func(v any) error {
		return errWrite
	})
	if !errors.Is(err, errWrite) {
		t.Fatalf("expected write error, got %v", err)
	}
	restored := batchBuf.Drain()
	if !reflect.DeepEqual(restored, pts) {
		t.Fatalf("batch restore mismatch:\n  got:  %+v\n  want: %+v", restored, pts)
	}

	// 2. Fallback mode write failure on 2nd frame restores remaining 3 points in order.
	fallbackBuf := newTelemetryRingBuffer(150)
	for _, p := range pts {
		fallbackBuf.Push(p)
	}
	calls := 0
	err = flushTelemetryBackfill(fallbackBuf, false, 4, func(v any) error {
		calls++
		if calls == 2 {
			return errWrite
		}
		return nil
	})
	if !errors.Is(err, errWrite) {
		t.Fatalf("expected write error on 2nd fallback frame, got %v", err)
	}
	restoredFallback := fallbackBuf.Drain()
	if !reflect.DeepEqual(restoredFallback, pts[1:]) {
		t.Fatalf("fallback restore mismatch:\n  got:  %+v\n  want: %+v", restoredFallback, pts[1:])
	}
}

func TestRunSessionBackfillWithCapabilityAndFallback(t *testing.T) {
	samplePts := []protocol.TelemetryBackfillPoint{
		{TS: 1700000000, CPU: 11.5, RAMUsed: 1024, DiskUsed: 2048, NetInBps: 100, NetOutBps: 200, NetTotalIn: 1000, NetTotalOut: 2000, Load1: 0.2, Uptime: 300, TCPConns: 12, UDPConns: 3},
		{TS: 1700000002, CPU: 12.5, RAMUsed: 1024, DiskUsed: 2048, NetInBps: 110, NetOutBps: 210, NetTotalIn: 1220, NetTotalOut: 2420, Load1: 0.3, Uptime: 302, TCPConns: 13, UDPConns: 4},
		{TS: 1700000004, CPU: 13.5, RAMUsed: 1024, DiskUsed: 2048, NetInBps: 120, NetOutBps: 220, NetTotalIn: 1460, NetTotalOut: 2860, Load1: 0.4, Uptime: 304, TCPConns: 14, UDPConns: 5},
	}

	t.Run("AdvertisesCapabilitySendsSingleBackfillThenLiveReport", func(t *testing.T) {
		var (
			mu        sync.Mutex
			rawFrames [][]byte
		)
		receivedAll := make(chan struct{})

		upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()

			var hello protocol.AgentHello
			if err := conn.ReadJSON(&hello); err != nil {
				return
			}
			_ = conn.WriteJSON(protocol.AgentWelcome{
				Type:         "agent.welcome",
				NodeID:       "node-cap",
				NodeToken:    "tok-cap",
				Capabilities: []string{protocol.CapabilityTelemetryBackfill},
			})

			// Expect 1 telemetry.backfill + 1 full telemetry.report
			for i := 0; i < 2; i++ {
				_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
				_, raw, err := conn.ReadMessage()
				if err != nil {
					return
				}
				mu.Lock()
				rawFrames = append(rawFrames, append([]byte(nil), raw...))
				mu.Unlock()
			}
			close(receivedAll)
			_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "done"))
		}))
		defer srv.Close()

		wsURL, err := toAgentWSURL(srv.URL)
		if err != nil {
			t.Fatalf("toAgentWSURL: %v", err)
		}

		ringBuf := newTelemetryRingBuffer(150)
		for _, pt := range samplePts {
			ringBuf.Push(pt)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()

		doneCh := make(chan error, 1)
		go func() {
			doneCh <- runSession(ctx, collector.New(), sessionConfig{
				WSURL:       wsURL,
				EnrollToken: "enroll-test",
				Name:        "agent-cap",
				Group:       "prod",
				Region:      "LOCAL",
				StatePath:   filepath.Join(t.TempDir(), "state.json"),
				DetectIP:    false,
				NoGeo:       true,
			}, ringBuf)
		}()

		select {
		case <-receivedAll:
		case <-time.After(4 * time.Second):
			t.Fatalf("timed out waiting for backfill + live report frames")
		}
		cancel()
		<-doneCh

		mu.Lock()
		defer mu.Unlock()
		if len(rawFrames) != 2 {
			t.Fatalf("expected 2 frames (1 backfill + 1 live report), got %d", len(rawFrames))
		}

		// Frame 0: telemetry.backfill containing all 3 scalar points with no nested fields.
		for _, forbidden := range []string{`"net_conns"`, `"nics"`, `"disks"`, `"gpus"`, `"ext"`} {
			if bytes.Contains(rawFrames[0], []byte(forbidden)) {
				t.Fatalf("backfill frame leaked nested field %s: %s", forbidden, string(rawFrames[0]))
			}
		}
		var batch protocol.TelemetryBackfill
		if err := json.Unmarshal(rawFrames[0], &batch); err != nil {
			t.Fatalf("unmarshal frame 0: %v", err)
		}
		if batch.Type != protocol.CapabilityTelemetryBackfill || !reflect.DeepEqual(batch.Points, samplePts) {
			t.Fatalf("unexpected backfill batch: %+v", batch)
		}

		// Frame 1: full telemetry.report.
		var liveRep protocol.TelemetryReport
		if err := json.Unmarshal(rawFrames[1], &liveRep); err != nil {
			t.Fatalf("unmarshal frame 1: %v", err)
		}
		if liveRep.Type != "telemetry.report" || liveRep.Live.TS == 0 {
			t.Fatalf("expected full live telemetry.report as 2nd frame, got %+v", liveRep)
		}
	})

	t.Run("OlderServerWithoutCapabilityFallsBackToScalarTelemetryReports", func(t *testing.T) {
		var (
			mu        sync.Mutex
			rawFrames [][]byte
		)
		receivedAll := make(chan struct{})

		upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()

			var hello protocol.AgentHello
			if err := conn.ReadJSON(&hello); err != nil {
				return
			}
			// Older server omits Capabilities.
			_ = conn.WriteJSON(protocol.AgentWelcome{
				Type:      "agent.welcome",
				NodeID:    "node-old",
				NodeToken: "tok-old",
			})

			// Expect 3 scalar-only telemetry.report frames + 1 full telemetry.report.
			for i := 0; i < len(samplePts)+1; i++ {
				_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
				_, raw, err := conn.ReadMessage()
				if err != nil {
					return
				}
				mu.Lock()
				rawFrames = append(rawFrames, append([]byte(nil), raw...))
				mu.Unlock()
			}
			close(receivedAll)
			_ = conn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "done"))
		}))
		defer srv.Close()

		wsURL, err := toAgentWSURL(srv.URL)
		if err != nil {
			t.Fatalf("toAgentWSURL: %v", err)
		}

		ringBuf := newTelemetryRingBuffer(150)
		for _, pt := range samplePts {
			ringBuf.Push(pt)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()

		doneCh := make(chan error, 1)
		go func() {
			doneCh <- runSession(ctx, collector.New(), sessionConfig{
				WSURL:       wsURL,
				EnrollToken: "enroll-test",
				Name:        "agent-old",
				Group:       "prod",
				Region:      "LOCAL",
				StatePath:   filepath.Join(t.TempDir(), "state.json"),
				DetectIP:    false,
				NoGeo:       true,
			}, ringBuf)
		}()

		select {
		case <-receivedAll:
		case <-time.After(4 * time.Second):
			t.Fatalf("timed out waiting for fallback reports + live report")
		}
		cancel()
		<-doneCh

		mu.Lock()
		defer mu.Unlock()
		if len(rawFrames) != len(samplePts)+1 {
			t.Fatalf("expected %d frames, got %d", len(samplePts)+1, len(rawFrames))
		}

		for i, pt := range samplePts {
			for _, forbidden := range []string{`"net_conns"`, `"nics"`, `"disks"`, `"gpus"`, `"ext"`} {
				if bytes.Contains(rawFrames[i], []byte(forbidden)) {
					t.Fatalf("fallback frame %d leaked nested field %s: %s", i, forbidden, string(rawFrames[i]))
				}
			}
			var rep protocol.TelemetryReport
			if err := json.Unmarshal(rawFrames[i], &rep); err != nil {
				t.Fatalf("unmarshal fallback frame %d: %v", i, err)
			}
			if rep.Type != "telemetry.report" || !reflect.DeepEqual(rep.Live, pt.ToLiveSnapshot()) {
				t.Fatalf("fallback frame %d mismatch: got %+v, want live=%+v", i, rep, pt.ToLiveSnapshot())
			}
		}

		var liveRep protocol.TelemetryReport
		if err := json.Unmarshal(rawFrames[len(samplePts)], &liveRep); err != nil {
			t.Fatalf("unmarshal live frame: %v", err)
		}
		if liveRep.Type != "telemetry.report" || liveRep.Live.TS == 0 {
			t.Fatalf("expected final full live telemetry.report, got %+v", liveRep)
		}
	})
}

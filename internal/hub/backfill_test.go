package hub

import (
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/ts"
)

func TestHandleTelemetryBackfillMatchesSequentialHandleTelemetry(t *testing.T) {
	hSeq, csSeq, tsSeq := newTestHub(t)
	hBatch, csBatch, tsBatch := newTestHub(t)

	nSeq, _, err := csSeq.EnrollNode(protocol.AgentHello{Name: "node-seq", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode seq: %v", err)
	}
	nBatch, _, err := csBatch.EnrollNode(protocol.AgentHello{Name: "node-batch", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode batch: %v", err)
	}
	hSeq.InvalidateNodesCache()
	hBatch.InvalidateNodesCache()

	var seqLocks, batchLocks atomic.Int64
	hSeq.onTelemetryLock = func() { seqLocks.Add(1) }
	hBatch.onTelemetryLock = func() { batchLocks.Add(1) }

	const n = 150
	baseTS := time.Now().Unix() - int64(n*2) - 10
	snaps := make([]protocol.LiveSnapshot, n)
	points := make([]protocol.TelemetryBackfillPoint, n)

	var netIn, netOut int64 = 10_000_000, 5_000_000
	var uptime int64 = 1000
	for i := 0; i < n; i++ {
		if i == 75 {
			// Simulate a host reboot mid-disconnect so AdvanceWithUptime reboot branch is exercised.
			uptime = 10
			netIn = 200_000
			netOut = 100_000
		} else {
			uptime += 2
			netIn += 50_000 + int64(i*10)
			netOut += 25_000 + int64(i*5)
		}
		snaps[i] = protocol.LiveSnapshot{
			TS:          baseTS + int64(i*2),
			CPU:         10.0 + float64(i%40),
			RAMUsed:     1_000_000_000 + int64(i*1024),
			DiskUsed:    20_000_000_000 + int64(i*2048),
			NetInBps:    25_000,
			NetOutBps:   12_500,
			NetTotalIn:  netIn,
			NetTotalOut: netOut,
			Load1:       0.75 + float64(i%5)*0.1,
			Uptime:      uptime,
			TCPConns:    1,
			UDPConns:    1,
			NetConns: &protocol.NetConnStat{
				TCPEstablished: 40 + i%10,
				UDPActive:      8 + i%4,
			},
			NICs: []protocol.NICStat{{Name: "eth0", RxBps: 25_000, TxBps: 12_500}},
		}
		points[i] = snaps[i].BackfillPoint()
	}

	// 1. Replay via individual HandleTelemetry calls.
	for _, snap := range snaps {
		hSeq.HandleTelemetry(nSeq.ID, protocol.TelemetryReport{
			Type:          "telemetry.report",
			SyncedVersion: 9,
			Live:          snap,
		})
	}

	// 2. Replay via single HandleTelemetryBackfill call (intentionally pass out-of-order slice to verify chronological sorting).
	shuffled := make([]protocol.TelemetryBackfillPoint, n)
	for i := 0; i < n; i++ {
		shuffled[i] = points[n-1-i]
	}
	hBatch.HandleTelemetryBackfill(nBatch.ID, protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 9,
		Points:        shuffled,
	})

	// Lock count check: N locks vs 1 lock.
	if got := seqLocks.Load(); got != n {
		t.Fatalf("sequential HandleTelemetry lock count = %d, want %d", got, n)
	}
	if got := batchLocks.Load(); got != 1 {
		t.Fatalf("HandleTelemetryBackfill lock count = %d, want 1", got)
	}

	// Traffic ledgers must be identical.
	hSeq.mu.RLock()
	seqLedger := hSeq.ledgers[nSeq.ID]
	hSeq.mu.RUnlock()

	hBatch.mu.RLock()
	batchLedger := hBatch.ledgers[nBatch.ID]
	batchHot := hBatch.hot[nBatch.ID]
	_, hasDirtySync := hBatch.dirtySync[nBatch.ID]
	_, hasDirtyLedger := hBatch.dirtyLedgers[nBatch.ID]
	hBatch.mu.RUnlock()

	if seqLedger != batchLedger {
		t.Fatalf("ledger mismatch:\n  seq:   %+v\n  batch: %+v", seqLedger, batchLedger)
	}
	if batchHot == nil || batchHot.syncedVersion != 9 || batchHot.lastSeenAt == 0 {
		t.Fatalf("unexpected hot node state after backfill: %+v", batchHot)
	}
	if !hasDirtySync || !hasDirtyLedger {
		t.Fatalf("expected dirtySync=%v and dirtyLedgers=%v to both be true", hasDirtySync, hasDirtyLedger)
	}

	// Flush both ts stores and verify persisted metric series are identical.
	if err := tsSeq.Flush(); err != nil {
		t.Fatalf("flush tsSeq: %v", err)
	}
	if err := tsBatch.Flush(); err != nil {
		t.Fatalf("flush tsBatch: %v", err)
	}

	fromTS := baseTS - 10
	toTS := baseTS + int64(n*2) + 10
	seqPts, err := tsSeq.QueryMetrics(nSeq.ID, 10_000_000_000, 100_000_000_000, fromTS, toTS, 1)
	if err != nil {
		t.Fatalf("QueryMetrics seq: %v", err)
	}
	batchPts, err := tsBatch.QueryMetrics(nBatch.ID, 10_000_000_000, 100_000_000_000, fromTS, toTS, 1)
	if err != nil {
		t.Fatalf("QueryMetrics batch: %v", err)
	}
	if len(seqPts) != n || len(batchPts) != n {
		t.Fatalf("expected %d persisted points, got seq=%d batch=%d", n, len(seqPts), len(batchPts))
	}
	if !reflect.DeepEqual(seqPts, batchPts) {
		t.Fatalf("persisted metric points differ between sequential HandleTelemetry and HandleTelemetryBackfill")
	}
}

func TestHandleTelemetryBackfillGuardrailsAndLiveNonRegression(t *testing.T) {
	h, cs, tsStore := newTestHub(t)

	node, _, err := cs.EnrollNode(protocol.AgentHello{Name: "node-guard", Group: "prod"}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	h.InvalidateNodesCache()

	var lockCalls atomic.Int64
	h.onTelemetryLock = func() { lockCalls.Add(1) }

	// 1. Empty batch must be a no-op.
	h.HandleTelemetryBackfill(node.ID, protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 1,
		Points:        nil,
	})
	if lockCalls.Load() != 0 {
		t.Fatalf("empty batch should not acquire Hub.mu, got %d locks", lockCalls.Load())
	}

	// 2. Oversized batch (> MaxTelemetryBackfillPoints) must be rejected without locking or enqueuing.
	oversized := make([]protocol.TelemetryBackfillPoint, protocol.MaxTelemetryBackfillPoints+1)
	for i := range oversized {
		oversized[i] = protocol.TelemetryBackfillPoint{TS: int64(1000 + i), CPU: 10}
	}
	h.HandleTelemetryBackfill(node.ID, protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 2,
		Points:        oversized,
	})
	if lockCalls.Load() != 0 {
		t.Fatalf("oversized batch should not acquire Hub.mu, got %d locks", lockCalls.Load())
	}
	if tsStore.BufferLen() != 0 {
		t.Fatalf("oversized batch should not enqueue ts rows, got buffer len %d", tsStore.BufferLen())
	}

	// 3. Existing newer hn.live snapshot (with nested NICs/Disks/GPUs/NetConns/Ext) must not be cleared or regressed.
	newerLive := protocol.LiveSnapshot{
		TS:          time.Now().Unix(),
		CPU:         55.5,
		RAMUsed:     2_000_000_000,
		NetTotalIn:  900_000,
		NetTotalOut: 400_000,
		Uptime:      5000,
		TCPConns:    77,
		UDPConns:    12,
		NetConns:    &protocol.NetConnStat{TCPEstablished: 77, UDPActive: 12, TCPTotal: 150},
		NICs:        []protocol.NICStat{{Name: "eth0", RxBps: 1234}},
		Disks:       []protocol.DiskStat{{Mount: "/", Total: 100, Used: 40, Pct: 40}},
		GPUs:        []protocol.GPUStat{{Index: 0, Name: "RTX"}},
		Ext:         map[string]protocol.ExtMetric{"temp": {Value: 42.0, Unit: "C"}},
	}
	h.HandleTelemetry(node.ID, protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 5,
		Live:          newerLive,
	})

	olderBackfill := []protocol.TelemetryBackfillPoint{
		{TS: newerLive.TS - 10, CPU: 12.0, NetTotalIn: 910_000, NetTotalOut: 410_000, Uptime: 5002, TCPConns: 10, UDPConns: 2},
		{TS: newerLive.TS - 8, CPU: 15.0, NetTotalIn: 920_000, NetTotalOut: 420_000, Uptime: 5004, TCPConns: 11, UDPConns: 3},
	}
	h.HandleTelemetryBackfill(node.ID, protocol.TelemetryBackfill{
		Type:          protocol.CapabilityTelemetryBackfill,
		SyncedVersion: 6,
		Points:        olderBackfill,
	})

	h.mu.RLock()
	gotLive := h.hot[node.ID].live
	gotSyncVer := h.hot[node.ID].syncedVersion
	h.mu.RUnlock()

	if !reflect.DeepEqual(gotLive, newerLive) {
		t.Fatalf("HandleTelemetryBackfill mutated or regressed hn.live:\n  got:  %+v\n  want: %+v", gotLive, newerLive)
	}
	if gotSyncVer != 6 {
		t.Fatalf("expected syncedVersion=6 after backfill, got %d", gotSyncVer)
	}

	// Verify tsStore enqueued both backfill rows plus the initial live row.
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("flush tsStore: %v", err)
	}
	pts, err := tsStore.QueryMetrics(node.ID, 4_000_000_000, 100_000_000_000, newerLive.TS-20, newerLive.TS+20, 1)
	if err != nil {
		t.Fatalf("QueryMetrics: %v", err)
	}
	if len(pts) != 3 {
		t.Fatalf("expected 3 persisted metric points (2 backfill + 1 live), got %d", len(pts))
	}
	_ = ts.MetricRow{}
}

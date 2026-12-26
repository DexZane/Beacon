package api

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"beacon/internal/collector"
	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newConfiguredTestServer(t *testing.T, preSeed func(cs *core.Store), cfg serverMaintenanceConfig) (*Server, func()) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core.db: %v", err)
	}
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		_ = cs.Close()
		t.Fatalf("open ts.db: %v", err)
	}
	if preSeed != nil {
		preSeed(cs)
	}
	h := hub.New(cs, tsStore)
	emb := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>Beacon</title>")},
	}
	srv := newServerWithConfig(cs, tsStore, h, "", emb, cfg)
	cleanup := func() {
		srv.Close()
		h.Close()
		_ = tsStore.Close()
		_ = cs.Close()
	}
	return srv, cleanup
}

func TestMaintenanceEvictionNotBlockedBySlowIO(t *testing.T) {
	geoStarted := make(chan struct{})
	var geoStartedOnce sync.Once
	backupStarted := make(chan struct{})
	var backupStartedOnce sync.Once
	digestStarted := make(chan struct{})
	var digestStartedOnce sync.Once

	var evictCount atomic.Int32
	evictedEnough := make(chan struct{})
	var evictedOnce sync.Once

	var srvRef atomic.Pointer[Server]
	blockUntilClose := func() {
		srv := srvRef.Load()
		if srv == nil {
			time.Sleep(50 * time.Millisecond)
			return
		}
		<-srv.baseContext().Done()
	}

	srv, cleanup := newConfiguredTestServer(t, func(cs *core.Store) {
		_, _, err := cs.EnrollNode(protocol.AgentHello{
			Name: "slow-geo-node",
			IPv4: "203.0.113.10",
		}, "203.0.113.10")
		if err != nil {
			t.Fatalf("EnrollNode: %v", err)
		}
	}, serverMaintenanceConfig{
		evictInterval:     15 * time.Millisecond,
		scheduledInterval: 25 * time.Millisecond,
		geoLookupFn: func(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo {
			geoStartedOnce.Do(func() { close(geoStarted) })
			<-ctx.Done()
			return collector.GeoInfo{}
		},
		scheduledBackupFn: func() {
			backupStartedOnce.Do(func() { close(backupStarted) })
			blockUntilClose()
		},
		scheduledDigestFn: func() {
			digestStartedOnce.Do(func() { close(digestStarted) })
			blockUntilClose()
		},
		onEvict: func(now time.Time) {
			if evictCount.Add(1) >= 3 {
				evictedOnce.Do(func() { close(evictedEnough) })
			}
		},
	})
	srvRef.Store(srv)
	defer cleanup()

	// Seed an expired login failure entry so we also verify real cache eviction occurs.
	srv.loginLimiter.recordFailure("198.51.100.1", time.Now().Add(-2*time.Minute))

	// Wait for all three slow I/O jobs to be actively blocked.
	for name, ch := range map[string]chan struct{}{
		"startup geo backfill": geoStarted,
		"scheduled backup":     backupStarted,
		"scheduled digest":     digestStarted,
	} {
		select {
		case <-ch:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for %s to start", name)
		}
	}

	// Eviction must keep firing while all three I/O jobs remain blocked.
	select {
	case <-evictedEnough:
	case <-time.After(2 * time.Second):
		t.Fatalf("eviction ticks did not fire while slow I/O jobs were blocked (count=%d)", evictCount.Load())
	}

	if size := srv.loginLimiter.size(); size != 0 {
		t.Fatalf("expected expired loginLimiter entry to be evicted, got size=%d", size)
	}

	// Server.Close() must cancel blocked background contexts and return promptly.
	closeDone := make(chan struct{})
	go func() {
		srv.Close()
		close(closeDone)
	}()
	select {
	case <-closeDone:
	case <-time.After(1 * time.Second):
		t.Fatalf("Server.Close() hung waiting for blocked background goroutines")
	}
}

func TestEnrichSingleNodeGeoUsesUpdateCachedNode(t *testing.T) {
	srv, cleanup := newConfiguredTestServer(t, nil, serverMaintenanceConfig{
		geoLookupFn: func(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo {
			return collector.GeoInfo{
				CountryCode: "JP",
				City:        "Tokyo",
				Lat:         35.6762,
				Lon:         139.6503,
				ASN:         "AS24940",
				ISP:         "ExampleISP",
			}
		},
	})
	defer cleanup()

	n1, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name: "geo-node-1",
		IPv4: "203.0.113.21",
	}, "203.0.113.21")
	if err != nil {
		t.Fatalf("EnrollNode n1: %v", err)
	}
	_, _, err = srv.core.EnrollNode(protocol.AgentHello{
		Name: "geo-node-2",
		IPv4: "203.0.113.22",
	}, "203.0.113.22")
	if err != nil {
		t.Fatalf("EnrollNode n2: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	// Warm hub's node cache.
	if _, err := srv.hub.SnapshotNodes(false, false, false); err != nil {
		t.Fatalf("warm SnapshotNodes: %v", err)
	}
	queriesBefore := srv.core.NodeListQueryCount()

	// Enrich n1 via enrichSingleNodeGeo; SortOrder is unchanged so hub should update in place.
	srv.enrichSingleNodeGeo(context.Background(), n1.ID, "203.0.113.21")

	// Read nodes back from hub and verify no full ListNodes reload occurred.
	nodes, err := srv.hub.SnapshotNodes(false, false, false)
	if err != nil {
		t.Fatalf("SnapshotNodes after enrich: %v", err)
	}
	queriesAfter := srv.core.NodeListQueryCount()
	if queriesAfter != queriesBefore {
		t.Fatalf("expected no full core.ListNodes reload after enrichSingleNodeGeo, query count went %d -> %d", queriesBefore, queriesAfter)
	}

	var found *protocol.NodeItem
	for i := range nodes {
		if nodes[i].ID == n1.ID {
			found = &nodes[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("node %s not found in snapshot", n1.ID)
	}
	if found.GeoCity != "Tokyo" || found.GeoLat != 35.6762 || found.GeoLon != 139.6503 || found.Region != "JP" {
		t.Fatalf("unexpected enriched node fields in hub cache: %+v", *found)
	}
}

func TestEnrichNodeGeoAsyncBoundedWorkersAndIPDedup(t *testing.T) {
	const (
		totalNodes    = 100
		uniqueIPs     = 10
		workerLimit   = 4
		lookupLatency = 25 * time.Millisecond
	)

	var active atomic.Int32
	var maxActive atomic.Int32
	var totalLookups atomic.Int32
	var mu sync.Mutex
	perIPLookups := make(map[string]int)

	srv, cleanup := newConfiguredTestServer(t, nil, serverMaintenanceConfig{
		geoWorkers:   workerLimit,
		geoQueueSize: 256,
		geoLookupFn: func(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo {
			cur := active.Add(1)
			for {
				prev := maxActive.Load()
				if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
					break
				}
			}
			defer active.Add(-1)

			totalLookups.Add(1)
			mu.Lock()
			perIPLookups[ip]++
			mu.Unlock()

			select {
			case <-time.After(lookupLatency):
			case <-ctx.Done():
				return collector.GeoInfo{}
			}
			return collector.GeoInfo{
				CountryCode: "SG",
				City:        "Singapore",
				Lat:         1.3521,
				Lon:         103.8198,
			}
		},
	})
	defer cleanup()

	nodeIDs := make([]string, totalNodes)
	nodeIPs := make([]string, totalNodes)
	for i := 0; i < totalNodes; i++ {
		ip := fmt.Sprintf("203.0.113.%d", (i%uniqueIPs)+1)
		n, _, err := srv.core.EnrollNode(protocol.AgentHello{
			Name: fmt.Sprintf("burst-node-%03d", i),
			IPv4: ip,
		}, ip)
		if err != nil {
			t.Fatalf("EnrollNode %d: %v", i, err)
		}
		nodeIDs[i] = n.ID
		nodeIPs[i] = ip
	}

	// Fire 100 simultaneous enrichNodeGeoAsync calls.
	var fireWG sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < totalNodes; i++ {
		id := nodeIDs[i]
		ip := nodeIPs[i]
		fireWG.Add(1)
		go func() {
			defer fireWG.Done()
			<-start
			srv.enrichNodeGeoAsync(id, ip, "")
		}()
	}
	close(start)
	fireWG.Wait()

	// Wait until all 100 nodes are enriched in core.db.
	deadline := time.Now().Add(5 * time.Second)
	for {
		enriched := 0
		nodes, err := srv.core.ListNodes()
		if err != nil {
			t.Fatalf("ListNodes: %v", err)
		}
		for _, n := range nodes {
			if n.GeoLat != 0 && n.GeoLon != 0 {
				enriched++
			}
		}
		if enriched == totalNodes {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for enrichment: %d/%d enriched", enriched, totalNodes)
		}
		time.Sleep(20 * time.Millisecond)
	}

	if gotMax := maxActive.Load(); gotMax > workerLimit {
		t.Fatalf("max concurrent GeoIP lookups = %d, exceeded worker bound %d", gotMax, workerLimit)
	}
	if gotTotal := totalLookups.Load(); gotTotal != uniqueIPs {
		t.Fatalf("total GeoIP lookups = %d, want %d (one per unique IP)", gotTotal, uniqueIPs)
	}
	mu.Lock()
	defer mu.Unlock()
	for ip, cnt := range perIPLookups {
		if cnt != 1 {
			t.Fatalf("IP %s was looked up %d times, want 1", ip, cnt)
		}
	}
}

func TestScheduledBackupAndDigestSkipOverlappingRuns(t *testing.T) {
	backupEntered := make(chan struct{}, 4)
	backupRelease := make(chan struct{})
	var backupRuns atomic.Int32

	digestEntered := make(chan struct{}, 4)
	digestRelease := make(chan struct{})
	var digestRuns atomic.Int32

	srv, cleanup := newConfiguredTestServer(t, nil, serverMaintenanceConfig{
		scheduledBackupFn: func() {
			backupRuns.Add(1)
			backupEntered <- struct{}{}
			<-backupRelease
		},
		scheduledDigestFn: func() {
			digestRuns.Add(1)
			digestEntered <- struct{}{}
			<-digestRelease
		},
	})
	defer cleanup()

	// Trigger first backup run and wait for it to enter.
	srv.maybeRunScheduledBackup()
	select {
	case <-backupEntered:
	case <-time.After(1 * time.Second):
		t.Fatalf("first scheduled backup did not start")
	}

	// Overlapping calls while first backup is active must be skipped.
	for i := 0; i < 5; i++ {
		if started := srv.startScheduledBackup(); started {
			t.Fatalf("expected overlapping backup call %d to be skipped", i)
		}
		srv.maybeRunScheduledBackup()
	}

	// Trigger first digest run and wait for it to enter.
	srv.maybeRunScheduledDigest()
	select {
	case <-digestEntered:
	case <-time.After(1 * time.Second):
		t.Fatalf("first scheduled digest did not start")
	}

	// Overlapping calls while first digest is active must be skipped.
	for i := 0; i < 5; i++ {
		if started := srv.startScheduledDigest(); started {
			t.Fatalf("expected overlapping digest call %d to be skipped", i)
		}
		srv.maybeRunScheduledDigest()
	}

	// Release both active runs.
	close(backupRelease)
	close(digestRelease)

	// Wait until flags clear, then verify a subsequent run is permitted.
	deadline := time.Now().Add(1 * time.Second)
	for {
		srv.backupMu.Lock()
		bRunning := srv.backupRunning
		srv.backupMu.Unlock()
		srv.digestMu.Lock()
		dRunning := srv.digestRunning
		srv.digestMu.Unlock()
		if !bRunning && !dRunning {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for running flags to reset")
		}
		time.Sleep(5 * time.Millisecond)
	}

	if got := backupRuns.Load(); got != 1 {
		t.Fatalf("backupRuns = %d while overlapping, want 1", got)
	}
	if got := digestRuns.Load(); got != 1 {
		t.Fatalf("digestRuns = %d while overlapping, want 1", got)
	}

	// Subsequent non-overlapping runs should succeed immediately (channels are already closed).
	if !srv.startScheduledBackup() {
		t.Fatalf("expected backup to start after prior run finished")
	}
	if !srv.startScheduledDigest() {
		t.Fatalf("expected digest to start after prior run finished")
	}
	select {
	case <-backupEntered:
	case <-time.After(1 * time.Second):
		t.Fatalf("second scheduled backup did not run")
	}
	select {
	case <-digestEntered:
	case <-time.After(1 * time.Second):
		t.Fatalf("second scheduled digest did not run")
	}
}

func TestSendDigestToChannelsParallelWithSlowChannel(t *testing.T) {
	var fastDelivered atomic.Int32
	var slowEntered atomic.Int32
	var active atomic.Int32
	var maxActive atomic.Int32

	srv, cleanup := newConfiguredTestServer(t, nil, serverMaintenanceConfig{
		digestSendFn: func(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error {
			cur := active.Add(1)
			for {
				prev := maxActive.Load()
				if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
					break
				}
			}
			defer active.Add(-1)

			if ch.Name == "slow-channel" {
				slowEntered.Add(1)
				timer := time.NewTimer(8 * time.Second)
				defer timer.Stop()
				select {
				case <-timer.C:
					return errors.New("slow channel timed out")
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			time.Sleep(15 * time.Millisecond)
			fastDelivered.Add(1)
			return nil
		},
	})
	defer cleanup()

	// Create 1 slow channel and 5 fast channels (> digestSendConcurrency to also verify concurrency bound).
	names := []string{"slow-channel", "fast-1", "fast-2", "fast-3", "fast-4", "fast-5"}
	for _, name := range names {
		if _, err := srv.core.CreateChannel(name, "webhook", protocol.ChannelConfig{
			WebhookURL: "https://example.com/" + name,
		}); err != nil {
			t.Fatalf("CreateChannel %s: %v", name, err)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()

	start := time.Now()
	sent, err := srv.sendDigestToChannels(ctx, "周报", nil)
	elapsed := time.Since(start)

	if err != nil {
		t.Fatalf("sendDigestToChannels returned unexpected error: %v", err)
	}
	if sent != 5 {
		t.Fatalf("sent = %d, want 5 fast channels delivered", sent)
	}
	if fastDelivered.Load() != 5 {
		t.Fatalf("fastDelivered = %d, want 5", fastDelivered.Load())
	}
	if slowEntered.Load() != 1 {
		t.Fatalf("slowEntered = %d, want 1", slowEntered.Load())
	}
	if gotMax := maxActive.Load(); gotMax > digestSendConcurrency {
		t.Fatalf("max concurrent digest sends = %d, exceeded limit %d", gotMax, digestSendConcurrency)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("sendDigestToChannels took %v, expected completion near 500ms context deadline", elapsed)
	}
}

func TestSendDigestToChannelsAggregatesErrorWhenAllFail(t *testing.T) {
	wantErr := errors.New("channel delivery failed")
	srv, cleanup := newConfiguredTestServer(t, nil, serverMaintenanceConfig{
		digestSendFn: func(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error {
			return wantErr
		},
	})
	defer cleanup()

	for _, name := range []string{"fail-1", "fail-2"} {
		if _, err := srv.core.CreateChannel(name, "webhook", protocol.ChannelConfig{
			WebhookURL: "https://example.com/" + name,
		}); err != nil {
			t.Fatalf("CreateChannel %s: %v", name, err)
		}
	}

	sent, err := srv.sendDigestToChannels(context.Background(), "周报", nil)
	if sent != 0 {
		t.Fatalf("sent = %d, want 0", sent)
	}
	if !errors.Is(err, wantErr) {
		t.Fatalf("err = %v, want %v", err, wantErr)
	}
}

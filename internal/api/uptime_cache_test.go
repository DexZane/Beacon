package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func setupInitializedTestServer(t *testing.T) (*Server, *http.Cookie, func()) {
	t.Helper()
	srv, cleanup := newTestServerWithEmbed(t)

	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Beacon Test",
		PublicViewMode: "spatial",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewReader(setupBody))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		cleanup()
		t.Fatalf("expected 201 on setup, got %d body=%s", rec.Code, rec.Body.String())
	}
	var sessionCookie *http.Cookie
	for _, ck := range rec.Result().Cookies() {
		if ck.Name == sessionCookieName {
			sessionCookie = ck
			break
		}
	}
	if sessionCookie == nil {
		cleanup()
		t.Fatalf("expected session cookie from setup")
	}
	return srv, sessionCookie, cleanup
}

func TestNodesUptimeConcurrentCoalescing(t *testing.T) {
	srv, _, cleanup := setupInitializedTestServer(t)
	defer cleanup()

	now := time.Now().UTC()
	tStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	srv.ts.EnqueueMetric(ts.MetricRow{NodeID: "node-1", TS: tStart.Unix() + 300, CPU: 15})
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	const workers = 20
	var calls atomic.Int32
	queryStarted := make(chan struct{})
	releaseQuery := make(chan struct{})

	origLoader := srv.queryNodesUptime
	srv.queryNodesUptime = func(days int) (map[string]protocol.NodeUptimeSummary, error) {
		if calls.Add(1) == 1 {
			close(queryStarted)
			<-releaseQuery
		}
		return origLoader(days)
	}

	var wg sync.WaitGroup
	codes := make([]int, workers)
	bodies := make([][]byte, workers)

	// Launch first request and wait until it enters the singleflight loader.
	wg.Add(1)
	go func() {
		defer wg.Done()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		codes[0] = rec.Code
		bodies[0] = rec.Body.Bytes()
	}()
	<-queryStarted

	// Launch remaining 19 concurrent requests while the first query is in flight.
	for i := 1; i < workers; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			codes[idx] = rec.Code
			bodies[idx] = rec.Body.Bytes()
		}()
	}

	// Give the 19 goroutines a moment to queue onto the in-flight singleflight call.
	time.Sleep(30 * time.Millisecond)
	close(releaseQuery)
	wg.Wait()

	if got := calls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 underlying QueryNodesUptime call for %d concurrent requests, got %d", workers, got)
	}
	for i := 0; i < workers; i++ {
		if codes[i] != http.StatusOK {
			t.Fatalf("worker %d: expected status 200, got %d body=%s", i, codes[i], string(bodies[i]))
		}
		if !bytes.Equal(bodies[i], bodies[0]) {
			t.Fatalf("worker %d: payload mismatch:\ngot:  %s\nwant: %s", i, string(bodies[i]), string(bodies[0]))
		}
	}

	var env protocol.ApiResponse[map[string]protocol.NodeUptimeSummary]
	if err := json.Unmarshal(bodies[0], &env); err != nil {
		t.Fatalf("decode uptime response: %v", err)
	}
	if !env.OK || env.Data["node-1"].NodeID != "node-1" {
		t.Fatalf("unexpected uptime response envelope: %+v", env)
	}
}

func TestNodesUptimeCacheInvalidatedOnMigrate(t *testing.T) {
	srv, sessionCookie, cleanup := setupInitializedTestServer(t)
	defer cleanup()

	srcNode, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name: "Source Node",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("enroll src node: %v", err)
	}
	dstNode, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name: "Target Node",
	}, "127.0.0.2")
	if err != nil {
		t.Fatalf("enroll dst node: %v", err)
	}

	now := time.Now().UTC()
	tStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	srv.ts.EnqueueMetric(ts.MetricRow{NodeID: srcNode.ID, TS: tStart.Unix(), CPU: 12})
	if err := srv.ts.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	// 1. Warm the cache: only srcNode should be present.
	req1 := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("initial uptime GET failed: %d body=%s", rec1.Code, rec1.Body.String())
	}
	var env1 protocol.ApiResponse[map[string]protocol.NodeUptimeSummary]
	if err := json.Unmarshal(rec1.Body.Bytes(), &env1); err != nil {
		t.Fatalf("decode initial uptime: %v", err)
	}
	if _, ok := env1.Data[srcNode.ID]; !ok {
		t.Fatalf("expected %s in initial uptime response", srcNode.ID)
	}
	if _, ok := env1.Data[dstNode.ID]; ok {
		t.Fatalf("did not expect %s before migration", dstNode.ID)
	}

	// 2. Migrate history from srcNode to dstNode via handleMigrateNode.
	csrfTok := fetchTestCSRFToken(t, srv.Handler(), sessionCookie.Value)
	migBody, _ := json.Marshal(map[string]any{
		"source_id":     srcNode.ID,
		"delete_source": false,
	})
	migReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+dstNode.ID+"/migrate", bytes.NewReader(migBody))
	migReq.Header.Set("Content-Type", "application/json")
	migReq.Header.Set(csrfHeaderName, csrfTok)
	migReq.AddCookie(sessionCookie)
	migRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(migRec, migReq)
	if migRec.Code != http.StatusOK {
		t.Fatalf("migrate failed: %d body=%s", migRec.Code, migRec.Body.String())
	}

	// 3. Immediately query uptime again (still within TTL): cache must be invalidated so dstNode appears.
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("post-migrate uptime GET failed: %d body=%s", rec2.Code, rec2.Body.String())
	}
	var env2 protocol.ApiResponse[map[string]protocol.NodeUptimeSummary]
	if err := json.Unmarshal(rec2.Body.Bytes(), &env2); err != nil {
		t.Fatalf("decode post-migrate uptime: %v", err)
	}
	if _, ok := env2.Data[dstNode.ID]; !ok {
		t.Fatalf("expected %s in uptime response immediately after migrate, got keys=%v", dstNode.ID, env2.Data)
	}
}

func TestNodesUptimeCacheNormalizationTTLAndErrors(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	cache := newUptimeCache(30 * time.Second)
	cache.now = func() time.Time { return now }

	var calls int
	loader := func(days int) (map[string]protocol.NodeUptimeSummary, error) {
		calls++
		return map[string]protocol.NodeUptimeSummary{
			"n1": {NodeID: "n1", Uptime7d: float64(days)},
		}, nil
	}

	// Default / <=0 days normalize to 30 and share a single cache entry.
	for _, d := range []int{-5, 0, 30} {
		if _, err := cache.getOrLoad(d, loader); err != nil {
			t.Fatalf("getOrLoad(%d): %v", d, err)
		}
	}
	if calls != 1 {
		t.Fatalf("expected 1 loader call for normalized days=30, got %d", calls)
	}

	// >=90 days normalize to 90 and share a single cache entry.
	for _, d := range []int{90, 120, 999} {
		if _, err := cache.getOrLoad(d, loader); err != nil {
			t.Fatalf("getOrLoad(%d): %v", d, err)
		}
	}
	if calls != 2 {
		t.Fatalf("expected 2 loader calls after days=90, got %d", calls)
	}

	// Advance past TTL: entry expires and reloads.
	now = now.Add(31 * time.Second)
	if evicted := cache.evictExpired(now); evicted != 2 {
		t.Fatalf("expected 2 expired entries evicted, got %d", evicted)
	}
	if _, err := cache.getOrLoad(30, loader); err != nil {
		t.Fatalf("getOrLoad after TTL: %v", err)
	}
	if calls != 3 {
		t.Fatalf("expected 3 loader calls after TTL expiry, got %d", calls)
	}

	// Errors must not be cached.
	errBoom := errors.New("boom")
	_, err := cache.getOrLoad(7, func(int) (map[string]protocol.NodeUptimeSummary, error) {
		return nil, errBoom
	})
	if !errors.Is(err, errBoom) {
		t.Fatalf("expected errBoom, got %v", err)
	}
	if _, err := cache.getOrLoad(7, loader); err != nil {
		t.Fatalf("expected retry after error to succeed, got %v", err)
	}
	if calls != 4 {
		t.Fatalf("expected 4 loader calls after error retry, got %d", calls)
	}
}

func BenchmarkHandleNodesUptimeCached(b *testing.B) {
	dir := b.TempDir()
	coreStore, err := core.OpenWithOptions(filepath.Join(dir, "core.db"), core.Options{LowMemory: true})
	if err != nil {
		b.Fatalf("open core: %v", err)
	}
	defer coreStore.Close()
	tsStore, err := ts.OpenWithOptions(filepath.Join(dir, "ts.db"), ts.Options{LowMemory: true})
	if err != nil {
		b.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	// Seed 20 nodes with recent data and warm the uptime cache.
	now := time.Now().UTC()
	tStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	for n := 0; n < 20; n++ {
		nid := fmt.Sprintf("node-%02d", n)
		for i := 0; i < 24; i++ {
			tsStore.EnqueueMetric(ts.MetricRow{NodeID: nid, TS: tStart.Unix() + int64(i*300), CPU: 10})
		}
	}
	if err := tsStore.Flush(); err != nil {
		b.Fatalf("flush: %v", err)
	}

	srv := &Server{
		core:             coreStore,
		ts:               tsStore,
		uptimeCache:      newUptimeCache(defaultUptimeCacheTTL),
		queryNodesUptime: tsStore.QueryNodesUptime,
	}

	// Warm the cache once before timing.
	warmReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
	warmRec := httptest.NewRecorder()
	srv.handleNodesUptime(warmRec, warmReq)
	if warmRec.Code != http.StatusOK {
		b.Fatalf("warm request failed: %d", warmRec.Code)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/uptime?days=30", nil)
		rec := httptest.NewRecorder()
		srv.handleNodesUptime(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("cached request failed: %d", rec.Code)
		}
	}
}

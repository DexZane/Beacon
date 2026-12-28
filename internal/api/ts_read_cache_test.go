package api

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestTTLResponseCacheBoundsAndInvalidation(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	// Max 3 entries, max 100 bytes total (single entry cap = 50 bytes).
	c := newTTLResponseCache[string](10*time.Second, 3, 100)
	c.now = func() time.Time { return now }

	// 1. Entry count bound (LRU eviction)
	for i, k := range []string{"k1", "k2", "k3"} {
		now = now.Add(time.Second)
		payload := []byte(fmt.Sprintf("payload-%d", i))
		got, err := c.getOrLoad(k, func() ([]byte, error) { return payload, nil })
		if err != nil || !bytes.Equal(got, payload) {
			t.Fatalf("load %s: got=%q err=%v", k, got, err)
		}
	}
	// Touch k1 so k2 becomes LRU.
	now = now.Add(time.Second)
	if _, err := c.getOrLoad("k1", func() ([]byte, error) {
		t.Fatalf("expected k1 cache hit")
		return nil, nil
	}); err != nil {
		t.Fatalf("k1 hit: %v", err)
	}
	now = now.Add(time.Second)
	if _, err := c.getOrLoad("k4", func() ([]byte, error) { return []byte("payload-3"), nil }); err != nil {
		t.Fatalf("k4 load: %v", err)
	}
	if c.len() != 3 {
		t.Fatalf("expected cache len capped at 3, got %d", c.len())
	}
	// k2 should have been evicted.
	k2Reloaded := false
	if _, err := c.getOrLoad("k2", func() ([]byte, error) {
		k2Reloaded = true
		return []byte("payload-1-new"), nil
	}); err != nil {
		t.Fatalf("k2 reload: %v", err)
	}
	if !k2Reloaded {
		t.Fatalf("expected LRU entry k2 to have been evicted")
	}

	// 2. Byte budget bound + oversized single entry bypass
	c.Invalidate()
	if c.len() != 0 || c.bytes() != 0 {
		t.Fatalf("expected empty cache after Invalidate, got len=%d bytes=%d", c.len(), c.bytes())
	}
	oversized := bytes.Repeat([]byte("x"), 60) // > 100/2
	var oversizedLoads atomic.Int32
	for i := 0; i < 2; i++ {
		got, err := c.getOrLoad("big", func() ([]byte, error) {
			oversizedLoads.Add(1)
			return oversized, nil
		})
		if err != nil || len(got) != 60 {
			t.Fatalf("oversized load %d: len=%d err=%v", i, len(got), err)
		}
	}
	if oversizedLoads.Load() != 2 || c.len() != 0 {
		t.Fatalf("expected oversized payload not to be cached: loads=%d len=%d", oversizedLoads.Load(), c.len())
	}

	// Three 40-byte entries cannot all fit in 100-byte budget; at most 2 fit.
	p40 := bytes.Repeat([]byte("a"), 40)
	for _, k := range []string{"b1", "b2", "b3"} {
		now = now.Add(time.Second)
		if _, err := c.getOrLoad(k, func() ([]byte, error) { return p40, nil }); err != nil {
			t.Fatalf("load %s: %v", k, err)
		}
	}
	if c.bytes() > 100 || c.len() > 2 {
		t.Fatalf("expected byte cap <=100 and len <=2, got bytes=%d len=%d", c.bytes(), c.len())
	}

	// 3. Invalidate during in-flight load prevents stale repopulation
	c.Invalidate()
	started := make(chan struct{})
	release := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = c.getOrLoad("race", func() ([]byte, error) {
			close(started)
			<-release
			return []byte("stale"), nil
		})
	}()
	<-started
	c.Invalidate()
	close(release)
	wg.Wait()
	if c.len() != 0 {
		t.Fatalf("expected invalidated in-flight load not to populate cache, got len=%d", c.len())
	}

	// 4. evictExpired clears expired entries and updates byte count
	if _, err := c.getOrLoad("exp", func() ([]byte, error) { return []byte("hello"), nil }); err != nil {
		t.Fatalf("load exp: %v", err)
	}
	removed := c.evictExpired(now.Add(11 * time.Second))
	if removed != 1 || c.len() != 0 || c.bytes() != 0 {
		t.Fatalf("expected 1 expired entry evicted, got removed=%d len=%d bytes=%d", removed, c.len(), c.bytes())
	}
}

func newTSReadCacheTestEnv(t *testing.T, lowMemory bool) (*Server, *core.Store, *ts.Store, *hub.Hub, string, string) {
	t.Helper()
	dir := t.TempDir()
	cs, err := core.OpenWithOptions(filepath.Join(dir, "core.db"), core.Options{LowMemory: lowMemory})
	if err != nil {
		t.Fatalf("open core db: %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })

	tsStore, err := ts.OpenWithOptions(filepath.Join(dir, "ts.db"), ts.Options{LowMemory: lowMemory})
	if err != nil {
		t.Fatalf("open ts db: %v", err)
	}
	t.Cleanup(func() { _ = tsStore.Close() })

	sessionTok, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "password123",
		SiteName:       "Beacon Cache Test",
		PublicViewMode: "minimal",
	}, time.Hour)
	if err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	h := hub.New(cs, tsStore)
	t.Cleanup(func() { h.Close() })

	node, _, err := cs.EnrollNode(protocol.AgentHello{
		Type:     "agent.hello",
		Name:     "cache-node-01",
		Group:    "prod",
		OS:       "linux",
		Arch:     "amd64",
		MemTotal: 8 << 30,
	}, "203.0.113.50")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	h.InvalidateNodesCache()

	srv := NewServer(cs, tsStore, h, "")
	t.Cleanup(func() { srv.Close() })
	return srv, cs, tsStore, h, node.ID, sessionTok
}

func TestHandleNodeMetricsCacheCoalesceAndMaskIsolation(t *testing.T) {
	srv, cs, tsStore, h, nodeID, sessionTok := newTSReadCacheTestEnv(t, true)

	// Verify LowMemory preset applies tighter cache bounds.
	if srv.nodeMetricsCache.maxEntries != lowMemNodeMetricsCacheMaxEntries ||
		srv.nodeMetricsCache.maxBytes != lowMemNodeMetricsCacheMaxBytes ||
		srv.nodeProbesCache.maxEntries != lowMemNodeProbesCacheMaxEntries ||
		srv.probeMatrixCache.maxEntries != lowMemProbeMatrixCacheMaxEntries {
		t.Fatalf("expected LowMemory cache bounds, got metrics=(%d,%d) probes=(%d,%d) matrix=(%d,%d)",
			srv.nodeMetricsCache.maxEntries, srv.nodeMetricsCache.maxBytes,
			srv.nodeProbesCache.maxEntries, srv.nodeProbesCache.maxBytes,
			srv.probeMatrixCache.maxEntries, srv.probeMatrixCache.maxBytes)
	}

	site, err := cs.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	site.MaskConnsOnPublic = true
	if err := cs.SaveSettings(site); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}

	toTS := (time.Now().Unix() / 300) * 300
	fromTS := toTS - 3600
	tsStore.EnqueueMetric(ts.MetricRow{
		NodeID:   nodeID,
		TS:       toTS - 60,
		CPU:      33.5,
		RAMUsed:  2 << 30,
		TCPConns: 77,
		UDPConns: 12,
	})
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	fakeNow := time.Unix(1_700_000_000, 0)
	var nowMu sync.Mutex
	srv.nodeMetricsCache.now = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return fakeNow
	}

	var calls atomic.Int32
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	srv.queryNodeMetrics = func(id string, memTotal, diskTotal, f, tt, step int64) ([]protocol.MetricPoint, error) {
		if calls.Add(1) == 1 {
			started <- struct{}{}
			<-release
		}
		return tsStore.QueryMetrics(id, memTotal, diskTotal, f, tt, step)
	}

	// 1. Concurrent public requests with slightly offset timestamps (same 30s bucket) coalesce into 1 query.
	const workers = 6
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		offset := int64(i % 5) // 0..4s offset inside same 30s quantization bucket
		go func(off int64) {
			defer wg.Done()
			u := fmt.Sprintf("/api/v1/nodes/%s/metrics?from=%d&to=%d", nodeID, fromTS+off, toTS-off)
			req := httptest.NewRequest(http.MethodGet, u, nil)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				errs <- fmt.Errorf("status=%d body=%s", rec.Code, rec.Body.String())
				return
			}
			var resp protocol.ApiResponse[[]protocol.MetricPoint]
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				errs <- err
				return
			}
			if len(resp.Data) == 0 || resp.Data[0].TCPConns != 0 || resp.Data[0].UDPConns != 0 {
				errs <- fmt.Errorf("expected masked public conns, got %+v", resp.Data)
			}
		}(offset)
	}
	<-started
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("expected singleflight to coalesce %d concurrent requests into 1 query, got %d", workers, got)
	}

	// Warm hub cache should have loaded nodes at most once.
	loadsAfterPublic := h.NodesDBLoadCount()
	if loadsAfterPublic > 1 {
		t.Fatalf("expected Hub.CachedNode to avoid repeated core.db loads, got %d", loadsAfterPublic)
	}

	// 2. Subsequent public request within TTL hits cache (0 new queries).
	req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/metrics?from=%d&to=%d", nodeID, fromTS+1, toTS-1), nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || calls.Load() != 1 {
		t.Fatalf("expected cache hit: status=%d calls=%d", rec.Code, calls.Load())
	}

	// 3. Authenticated admin request uses separate maskConns=false key and receives unmasked TCP/UDP conns.
	adminReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/metrics?from=%d&to=%d", nodeID, fromTS, toTS), nil)
	adminReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessionTok})
	adminRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(adminRec, adminReq)
	if adminRec.Code != http.StatusOK {
		t.Fatalf("admin status=%d", adminRec.Code)
	}
	var adminResp protocol.ApiResponse[[]protocol.MetricPoint]
	if err := json.Unmarshal(adminRec.Body.Bytes(), &adminResp); err != nil {
		t.Fatalf("decode admin resp: %v", err)
	}
	if len(adminResp.Data) == 0 || adminResp.Data[0].TCPConns != 77 || adminResp.Data[0].UDPConns != 12 {
		t.Fatalf("expected unmasked admin conns (77,12), got %+v", adminResp.Data)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected 2 total queries (public + admin), got %d", calls.Load())
	}

	// 4. Advance clock past TTL -> cache miss triggers fresh query.
	nowMu.Lock()
	fakeNow = fakeNow.Add(defaultTSReadCacheTTL + time.Second)
	nowMu.Unlock()

	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/metrics?from=%d&to=%d", nodeID, fromTS, toTS), nil))
	if rec2.Code != http.StatusOK || calls.Load() != 3 {
		t.Fatalf("expected TTL expiry reload: status=%d calls=%d", rec2.Code, calls.Load())
	}
}

func TestHandleNodeProbesBoundsCacheCoalesceAndInvalidation(t *testing.T) {
	srv, cs, tsStore, _, nodeID, _ := newTSReadCacheTestEnv(t, false)

	probe := protocol.ProbeTask{
		ID:          "probe-cache-1",
		Name:        "Cloudflare TCP",
		Kind:        "tcp",
		Target:      "1.1.1.1:443",
		IntervalSec: 30,
		TimeoutMs:   2000,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
		Enabled:     true,
		CreatedAt:   time.Now().Unix(),
	}
	if err := cs.CreateProbe(probe); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}

	const daySec = int64(86400)
	toTS := (time.Now().Unix() / 3600) * 3600
	// Seed a point older than 90d (must be excluded by clamp) and one inside 90d.
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: probe.ID, TS: toTS - 100*daySec, LatencyMs: 999.0})
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: probe.ID, TS: toTS - 120, LatencyMs: 22.5})
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// 1. fromTS > toTS returns 200 with [] and issues 0 ts.db queries.
	beforeInv := tsStore.ProbeQueryCount()
	recInv := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recInv, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d", nodeID, toTS+60, toTS), nil))
	if recInv.Code != http.StatusOK || !strings.Contains(recInv.Body.String(), `"data":[]`) {
		t.Fatalf("expected 200 empty array for from>to, got code=%d body=%s", recInv.Code, recInv.Body.String())
	}
	if tsStore.ProbeQueryCount() != beforeInv {
		t.Fatalf("expected 0 ts.db queries for from>to, got %d", tsStore.ProbeQueryCount()-beforeInv)
	}

	// 2. 180-day window is clamped to 90 days (100d-old 999ms sample excluded).
	recClamp := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recClamp, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d&task_id=%s", nodeID, toTS-180*daySec, toTS, probe.ID), nil))
	if recClamp.Code != http.StatusOK {
		t.Fatalf("clamped status=%d body=%s", recClamp.Code, recClamp.Body.String())
	}
	var clampResp protocol.ApiResponse[[]protocol.ProbeSeries]
	if err := json.Unmarshal(recClamp.Body.Bytes(), &clampResp); err != nil {
		t.Fatalf("decode clamped resp: %v", err)
	}
	if len(clampResp.Data) != 1 || clampResp.Data[0].AvgMs != 22.5 {
		t.Fatalf("expected 100d-old sample excluded by 90d clamp (avg=22.5), got %+v", clampResp.Data)
	}

	// 3. Concurrent requests with per-second offsets coalesce via singleflight + hit cache.
	srv.nodeProbesCache.Invalidate()
	var calls atomic.Int32
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	srv.queryNodeProbes = func(nid string, tids []string, f, tt, step int64) (map[string]ts.NodeProbeSeries, error) {
		if calls.Add(1) == 1 {
			started <- struct{}{}
			<-release
		}
		return tsStore.QueryNodeProbes(nid, tids, f, tt, step)
	}

	fromTS := toTS - 3600
	const workers = 5
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(off int64) {
			defer wg.Done()
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d", nodeID, fromTS+off, toTS-off), nil))
			if rec.Code != http.StatusOK {
				t.Errorf("worker status=%d", rec.Code)
			}
		}(int64(i))
	}
	<-started
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("expected 1 coalesced QueryNodeProbes call, got %d", calls.Load())
	}

	// 4. Invalidation forces reload on next request.
	srv.invalidateProbeReadCaches()
	recAfter := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recAfter, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/nodes/%s/probes?from=%d&to=%d", nodeID, fromTS, toTS), nil))
	if recAfter.Code != http.StatusOK || calls.Load() != 2 {
		t.Fatalf("expected reload after invalidation: status=%d calls=%d", recAfter.Code, calls.Load())
	}
}

func TestHandleProbeMatrixBoundsCacheCoalesceJSONAndCSV(t *testing.T) {
	srv, cs, tsStore, _, nodeID, sessionTok := newTSReadCacheTestEnv(t, false)

	probe := protocol.ProbeTask{
		ID:          "probe-matrix-1",
		Name:        "Matrix HTTP",
		Kind:        "http",
		Target:      "https://example.com",
		IntervalSec: 30,
		TimeoutMs:   2000,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}},
		Enabled:     true,
		CreatedAt:   time.Now().Unix(),
	}
	if err := cs.CreateProbe(probe); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}

	const daySec = int64(86400)
	toTS := (time.Now().Unix() / 3600) * 3600
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: probe.ID, TS: toTS - 100*daySec, LatencyMs: 888.0})
	tsStore.EnqueueProbe(ts.ProbeRow{NodeID: nodeID, TaskID: probe.ID, TS: toTS - 60, LatencyMs: 15.0})
	if err := tsStore.Flush(); err != nil {
		t.Fatalf("Flush: %v", err)
	}

	// 1. fromTS > toTS skips ts.db query and still returns matched node with 0 samples.
	beforeInv := tsStore.ProbeQueryCount()
	recInv := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recInv, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d", probe.ID, toTS+30, toTS), nil))
	if recInv.Code != http.StatusOK {
		t.Fatalf("from>to status=%d body=%s", recInv.Code, recInv.Body.String())
	}
	var invResp protocol.ApiResponse[[]protocol.ProbeMatrixItem]
	if err := json.Unmarshal(recInv.Body.Bytes(), &invResp); err != nil {
		t.Fatalf("decode from>to: %v", err)
	}
	if len(invResp.Data) != 1 || invResp.Data[0].SampleCount != 0 || tsStore.ProbeQueryCount() != beforeInv {
		t.Fatalf("unexpected from>to result: items=%+v queries=%d", invResp.Data, tsStore.ProbeQueryCount()-beforeInv)
	}

	// 2. 180d window clamped to 90d (excludes 100d-old 888ms sample).
	recClamp := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recClamp, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d", probe.ID, toTS-180*daySec, toTS), nil))
	if recClamp.Code != http.StatusOK {
		t.Fatalf("clamp status=%d", recClamp.Code)
	}
	var clampResp protocol.ApiResponse[[]protocol.ProbeMatrixItem]
	if err := json.Unmarshal(recClamp.Body.Bytes(), &clampResp); err != nil {
		t.Fatalf("decode clamp: %v", err)
	}
	if len(clampResp.Data) != 1 || clampResp.Data[0].AvgMs != 15.0 || clampResp.Data[0].SampleCount != 1 {
		t.Fatalf("expected 90d clamp to exclude 100d-old point, got %+v", clampResp.Data)
	}

	// 3. Singleflight coalescing + public/admin cache sharing + separate CSV cache entry.
	srv.probeMatrixCache.Invalidate()
	var calls atomic.Int32
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	srv.queryProbeMatrix = func(tid string, f, tt int64, opts ts.ProbeTaskStatsOptions) (map[string]ts.ProbeTaskNodeSeries, error) {
		if calls.Add(1) == 1 {
			started <- struct{}{}
			<-release
		}
		return tsStore.QueryProbeTaskStatsWithOptions(tid, f, tt, opts)
	}

	fromTS := toTS - 3600
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d", probe.ID, fromTS+int64(idx), toTS-int64(idx)), nil)
			if idx%2 == 1 {
				req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessionTok})
			}
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("matrix worker %d status=%d", idx, rec.Code)
			}
		}(i)
	}
	<-started
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("expected 1 coalesced matrix query across public+admin concurrent callers, got %d", calls.Load())
	}

	// CSV request uses separate cache key and ignores step parameter.
	csvRec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(csvRec1, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d&format=csv&step=60", probe.ID, fromTS, toTS), nil))
	if csvRec1.Code != http.StatusOK || !strings.HasPrefix(csvRec1.Header().Get("Content-Type"), "text/csv") {
		t.Fatalf("unexpected CSV response: code=%d ct=%s", csvRec1.Code, csvRec1.Header().Get("Content-Type"))
	}
	recs, err := csv.NewReader(bytes.NewReader(csvRec1.Body.Bytes())).ReadAll()
	if err != nil || len(recs) != 2 || recs[1][4] != "15.0" {
		t.Fatalf("unexpected CSV body: recs=%+v err=%v", recs, err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected CSV to trigger 2nd query, got %d", calls.Load())
	}

	// Second CSV request with different step hits same CSV cache entry.
	csvRec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(csvRec2, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/probes/%s/matrix?from=%d&to=%d&format=csv&step=300", probe.ID, fromTS+1, toTS-1), nil))
	if csvRec2.Code != http.StatusOK || calls.Load() != 2 {
		t.Fatalf("expected CSV cache hit ignoring step, status=%d calls=%d", csvRec2.Code, calls.Load())
	}
}

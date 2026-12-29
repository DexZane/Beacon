package api

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestNodesResponseCacheSingleflightAndGzipParity(t *testing.T) {
	apiSrv, httpSrv, _, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	_, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "sf-node-1",
		Group:  "prod",
		Region: "us-east",
		IPv4:   "198.51.100.11",
	}, "198.51.100.11")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	apiSrv.hub.InvalidateNodesCache()
	apiSrv.invalidateNodesResponseCache()

	var calls atomic.Int64
	gate := make(chan struct{})
	started := make(chan struct{}, 1)
	apiSrv.snapshotNodesFn = func(applyMask, maskIP, maskBilling, maskConns bool) ([]protocol.NodeItem, error) {
		calls.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		<-gate
		return apiSrv.hub.SnapshotNodes(applyMask, maskIP, maskBilling, maskConns)
	}

	const workers = 16
	var wg sync.WaitGroup
	gzBodies := make([][]byte, workers/2)
	plainBodies := make([][]byte, workers/2)
	errs := make(chan error, workers)

	// Avoid Go's default Transport auto-decompressing gzip so we can inspect raw wire headers and bytes.
	rawClient := &http.Client{
		Transport: &http.Transport{DisableCompression: true},
	}

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
			wantGzip := idx%2 == 0
			if wantGzip {
				req.Header.Set("Accept-Encoding", "gzip")
			}
			resp, err := rawClient.Do(req)
			if err != nil {
				errs <- err
				return
			}
			body, readErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if readErr != nil {
				errs <- readErr
				return
			}
			if resp.StatusCode != http.StatusOK {
				errs <- fmt.Errorf("status %d: %s", resp.StatusCode, string(body))
				return
			}
			if resp.Header.Get("Vary") != "Accept-Encoding" {
				errs <- fmt.Errorf("missing Vary: Accept-Encoding header, got %q", resp.Header.Get("Vary"))
				return
			}
			if wantGzip {
				if resp.Header.Get("Content-Encoding") != "gzip" {
					errs <- fmt.Errorf("expected Content-Encoding: gzip, got %q", resp.Header.Get("Content-Encoding"))
					return
				}
				gzr, err := gzip.NewReader(bytes.NewReader(body))
				if err != nil {
					errs <- fmt.Errorf("gzip.NewReader: %w", err)
					return
				}
				decoded, err := io.ReadAll(gzr)
				_ = gzr.Close()
				if err != nil {
					errs <- fmt.Errorf("gzip read: %w", err)
					return
				}
				gzBodies[idx/2] = decoded
			} else {
				if resp.Header.Get("Content-Encoding") != "" {
					errs <- fmt.Errorf("expected empty Content-Encoding for plain client, got %q", resp.Header.Get("Content-Encoding"))
					return
				}
				plainBodies[idx/2] = body
			}
		}(i)
	}

	<-started
	time.Sleep(15 * time.Millisecond)
	close(gate)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	if got := calls.Load(); got != 1 {
		t.Fatalf("expected singleflight to coalesce %d concurrent requests into 1 SnapshotNodes call, got %d", workers, got)
	}
	for i := range gzBodies {
		if !bytes.Equal(gzBodies[i], plainBodies[0]) {
			t.Fatalf("gzip decoded payload %d differs from plain JSON payload", i)
		}
		if !bytes.Equal(plainBodies[i], plainBodies[0]) {
			t.Fatalf("plain JSON payload %d differs from payload 0", i)
		}
	}

	// HEAD request skips gzip encoding.
	headReq, _ := http.NewRequest(http.MethodHead, httpSrv.URL+"/api/v1/nodes", nil)
	headReq.Header.Set("Accept-Encoding", "gzip")
	headResp, err := rawClient.Do(headReq)
	if err != nil {
		t.Fatalf("HEAD /api/v1/nodes: %v", err)
	}
	_ = headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK || headResp.Header.Get("Content-Encoding") != "" {
		t.Fatalf("HEAD expected 200 without Content-Encoding, got status=%d ce=%q", headResp.StatusCode, headResp.Header.Get("Content-Encoding"))
	}
}

func TestNodesResponseCacheMaskingIsolationAndInvalidation(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	var sessTok string
	for _, ck := range cookies {
		if ck.Name == sessionCookieName {
			sessTok = ck.Value
		}
	}
	sessHash := core.HashToken(sessTok)
	csrfTok, _ := apiSrv.csrf.getOrCreate(sessHash, sessionTTL)

	// Enable all public masking flags.
	site, _ := apiSrv.core.GetSettings()
	site.MaskIPOnPublic = true
	site.MaskBillingOnPublic = true
	site.MaskConnsOnPublic = true
	if err := apiSrv.core.SaveSettings(site); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	apiSrv.hub.InvalidateSettingsCache()
	apiSrv.invalidateNodesResponseCache()

	node, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "mask-iso-node",
		Group:  "prod",
		Region: "jp",
		IPv4:   "203.0.113.99",
	}, "203.0.113.99")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	apiSrv.hub.InvalidateNodesCache()
	apiSrv.invalidateNodesResponseCache()

	_, bearerTok, err := apiSrv.core.CreateAPIToken("nodes-reader", []string{scopeNodesRead}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatalf("CreateAPIToken: %v", err)
	}

	fetchNodes := func(useCookie bool, bearer string) []protocol.NodeItem {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes", nil)
		if useCookie {
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/v1/nodes status=%d", resp.StatusCode)
		}
		var env protocol.ApiResponse[[]protocol.NodeItem]
		if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return env.Data
	}

	// 1. Admin request warms unmasked cache.
	adminNodes := fetchNodes(true, "")
	if len(adminNodes) != 1 || adminNodes[0].IPv4 != "203.0.113.99" {
		t.Fatalf("expected unmasked IPv4 for admin, got %+v", adminNodes)
	}

	// 2. Bearer nodes:read shares unmasked entry (cache length stays 1).
	bearerNodes := fetchNodes(false, bearerTok)
	if len(bearerNodes) != 1 || bearerNodes[0].IPv4 != "203.0.113.99" {
		t.Fatalf("expected unmasked IPv4 for bearer nodes:read, got %+v", bearerNodes)
	}
	if apiSrv.nodesResponseCache.len() != 1 {
		t.Fatalf("expected admin and bearer nodes:read to share 1 unmasked cache entry, got %d", apiSrv.nodesResponseCache.len())
	}

	// 3. Public request immediately after must NOT receive unmasked admin data.
	publicNodes := fetchNodes(false, "")
	if len(publicNodes) != 1 || publicNodes[0].IPv4 == "203.0.113.99" {
		t.Fatalf("public request leaked unmasked IPv4: %+v", publicNodes)
	}
	if apiSrv.nodesResponseCache.len() != 2 {
		t.Fatalf("expected 2 cache entries (unmasked + masked), got %d", apiSrv.nodesResponseCache.len())
	}

	// 4. PATCH node invalidates cache immediately.
	patchReq, _ := http.NewRequest(http.MethodPatch, httpSrv.URL+"/api/v1/nodes/"+node.ID,
		bytes.NewReader([]byte(`{"name":"mask-iso-renamed","group":"prod","region":"jp"}`)))
	patchReq.Header.Set("Origin", httpSrv.URL)
	patchReq.Header.Set("Content-Type", "application/json")
	patchReq.Header.Set("X-Beacon-Request", "1")
	patchReq.Header.Set(csrfHeaderName, csrfTok)
	patchReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	patchResp, err := http.DefaultClient.Do(patchReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = patchResp.Body.Close()
	if patchResp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH node status=%d", patchResp.StatusCode)
	}
	afterPatch := fetchNodes(true, "")
	if len(afterPatch) != 1 || afterPatch[0].Name != "mask-iso-renamed" {
		t.Fatalf("expected renamed node immediately after PATCH, got %+v", afterPatch)
	}

	// 5. PATCH site settings (disable MaskIPOnPublic) invalidates cache immediately.
	setReq, _ := http.NewRequest(http.MethodPatch, httpSrv.URL+"/api/v1/settings",
		bytes.NewReader([]byte(`{"mask_ip_on_public":false}`)))
	setReq.Header.Set("Origin", httpSrv.URL)
	setReq.Header.Set("Content-Type", "application/json")
	setReq.Header.Set("X-Beacon-Request", "1")
	setReq.Header.Set(csrfHeaderName, csrfTok)
	setReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	setResp, err := http.DefaultClient.Do(setReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = setResp.Body.Close()
	if setResp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH settings status=%d", setResp.StatusCode)
	}
	publicAfterUnmask := fetchNodes(false, "")
	if len(publicAfterUnmask) != 1 || publicAfterUnmask[0].IPv4 != "203.0.113.99" {
		t.Fatalf("expected public IPv4 unmasked immediately after settings update, got %+v", publicAfterUnmask)
	}

	// 6. Errors from SnapshotNodes are not cached.
	apiSrv.invalidateNodesResponseCache()
	var failCalls atomic.Int64
	apiSrv.snapshotNodesFn = func(applyMask, maskIP, maskBilling, maskConns bool) ([]protocol.NodeItem, error) {
		failCalls.Add(1)
		return nil, errors.New("simulated snapshot failure")
	}
	for i := 0; i < 2; i++ {
		resp, err := http.Get(httpSrv.URL + "/api/v1/nodes")
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusInternalServerError {
			t.Fatalf("expected 500 on SnapshotNodes error, got %d", resp.StatusCode)
		}
	}
	if failCalls.Load() != 2 || apiSrv.nodesResponseCache.len() != 0 {
		t.Fatalf("errors must not be cached: calls=%d cacheLen=%d", failCalls.Load(), apiSrv.nodesResponseCache.len())
	}

	// 7. evictExpiredCaches clears expired entries.
	apiSrv.snapshotNodesFn = nil
	_ = fetchNodes(false, "")
	if apiSrv.nodesResponseCache.len() == 0 {
		t.Fatal("expected populated nodesResponseCache")
	}
	apiSrv.evictExpiredCaches(time.Now().Add(10 * time.Second))
	if apiSrv.nodesResponseCache.len() != 0 {
		t.Fatalf("expected evictExpiredCaches to clear expired entries, got %d", apiSrv.nodesResponseCache.len())
	}
}

func TestHandleNodeTimelineUsesLookupNodeMeta(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	var sessTok string
	for _, ck := range cookies {
		if ck.Name == sessionCookieName {
			sessTok = ck.Value
		}
	}

	node, _, err := apiSrv.core.EnrollNode(protocol.AgentHello{
		Name:   "timeline-cached-node",
		Group:  "prod",
		Region: "us-west",
		IPv4:   "198.51.100.77",
	}, "198.51.100.77")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	apiSrv.hub.InvalidateNodesCache()
	// Warm Hub.CachedNode.
	if cached, err := apiSrv.hub.CachedNode(node.ID); err != nil || cached == nil {
		t.Fatalf("CachedNode warmup failed: cached=%+v err=%v", cached, err)
	}

	// Existing cached node returns 200 without querying ListNodes again.
	q0 := apiSrv.core.NodeListQueryCount()
	req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes/"+node.ID+"/timeline", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET timeline: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for cached node timeline, got %d", resp.StatusCode)
	}
	if apiSrv.core.NodeListQueryCount() != q0 {
		t.Fatalf("expected 0 ListNodes queries on warm timeline lookup, got %d", apiSrv.core.NodeListQueryCount()-q0)
	}

	// Missing node returns 404.
	req404, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/nodes/nonexistent-node-id/timeline", nil)
	req404.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
	resp404, err := http.DefaultClient.Do(req404)
	if err != nil {
		t.Fatalf("GET missing timeline: %v", err)
	}
	_ = resp404.Body.Close()
	if resp404.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for missing node timeline, got %d", resp404.StatusCode)
	}
}

func BenchmarkListNodesGzipBurst(b *testing.B) {
	for _, nodeCount := range []int{50, 200} {
		b.Run(fmt.Sprintf("Nodes%d_Burst50", nodeCount), func(b *testing.B) {
			dir := b.TempDir()
			cs, err := core.Open(filepath.Join(dir, "core.db"))
			if err != nil {
				b.Fatalf("Open core: %v", err)
			}
			b.Cleanup(func() { _ = cs.Close() })
			tss, err := ts.Open(filepath.Join(dir, "ts.db"))
			if err != nil {
				b.Fatalf("Open ts: %v", err)
			}
			b.Cleanup(func() { _ = tss.Close() })

			_, _, _, err = cs.SetupInitialSystem(protocol.SetupRequest{
				Username:       "admin",
				Password:       "StrongPass2026!",
				SiteName:       "Bench",
				PublicViewMode: "minimal",
			}, sessionTTL)
			if err != nil {
				b.Fatalf("SetupInitialSystem: %v", err)
			}
			nodeIDs := make([]string, nodeCount)
			for i := 0; i < nodeCount; i++ {
				n, _, err := cs.EnrollNode(protocol.AgentHello{
					Name:   fmt.Sprintf("bench-node-%03d", i),
					Group:  "prod",
					Region: "us-east",
					IPv4:   fmt.Sprintf("198.51.100.%d", (i%250)+1),
				}, fmt.Sprintf("198.51.100.%d", (i%250)+1))
				if err != nil {
					b.Fatalf("EnrollNode %d: %v", i, err)
				}
				nodeIDs[i] = n.ID
			}
			h := hub.New(cs, tss)
			srv := NewServer(cs, tss, h, "")
			srv.publicLimiter = newPublicRateLimiter(1_000_000, 1_000_000, 1000)
			b.Cleanup(func() { srv.Close() })
			handler := srv.Handler()

			// Background telemetry writers to simulate active fleet updates.
			stopWriters := make(chan struct{})
			var writerWG sync.WaitGroup
			for w := 0; w < 4; w++ {
				writerWG.Add(1)
				go func(worker int) {
					defer writerWG.Done()
					i := worker
					for {
						select {
						case <-stopWriters:
							return
						default:
							id := nodeIDs[i%len(nodeIDs)]
							h.HandleTelemetry(id, protocol.TelemetryReport{
								Type: "telemetry.report",
								Live: protocol.LiveSnapshot{
									TS:        time.Now().Unix(),
									CPU:       float64(20 + (i % 60)),
									RAMUsed:   4096,
									DiskUsed:  10240,
									NetInBps:  1024,
									NetOutBps: 2048,
								},
							})
							i += 4
						}
					}
				}(w)
			}
			b.Cleanup(func() {
				close(stopWriters)
				writerWG.Wait()
			})

			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				var wg sync.WaitGroup
				for r := 0; r < 50; r++ {
					wg.Add(1)
					go func() {
						defer wg.Done()
						rec := httptest.NewRecorder()
						req := httptest.NewRequest(http.MethodGet, "http://example.local/api/v1/nodes", nil)
						req.RemoteAddr = "127.0.0.1:12345"
						req.Header.Set("Accept-Encoding", "gzip")
						handler.ServeHTTP(rec, req)
						if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
							b.Errorf("unexpected response: status=%d ce=%q", rec.Code, rec.Header().Get("Content-Encoding"))
						}
					}()
				}
				wg.Wait()
			}
		})
	}
}

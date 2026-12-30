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
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func addCookies(req *http.Request, cookies []*http.Cookie) {
	for _, c := range cookies {
		req.AddCookie(c)
	}
}

func fetchCSRF(t *testing.T, cookies []*http.Cookie, baseURL string) string {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, baseURL+"/api/v1/auth/csrf", nil)
	addCookies(req, cookies)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/v1/auth/csrf: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/auth/csrf status=%d", resp.StatusCode)
	}
	var env struct {
		OK   bool `json:"ok"`
		Data struct {
			CSRFToken string `json:"csrf_token"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		t.Fatalf("decode csrf: %v", err)
	}
	if env.Data.CSRFToken == "" {
		t.Fatalf("empty csrf token")
	}
	return env.Data.CSRFToken
}

func TestIncidentsResponseCacheSingleflightGzipAndInvalidation(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	created, err := apiSrv.core.CreateIncident(protocol.IncidentItem{
		Title:    "API degradation",
		Body:     "Elevated 5xx errors",
		Status:   "investigating",
		Severity: "critical",
	})
	if err != nil {
		t.Fatalf("CreateIncident: %v", err)
	}

	var calls atomic.Int64
	gate := make(chan struct{})
	started := make(chan struct{}, 1)
	apiSrv.listIncidentsFn = func(limit int) ([]protocol.IncidentItem, error) {
		calls.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		<-gate
		return apiSrv.core.ListIncidents(limit)
	}

	const workers = 12
	rawClient := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	plainBodies := make([][]byte, workers/2)
	gzBodies := make([][]byte, workers/2)

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/incidents?limit=10", nil)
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
				errs <- fmt.Errorf("missing Vary: Accept-Encoding, got %q", resp.Header.Get("Vary"))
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
				unpacked, err := io.ReadAll(gzr)
				_ = gzr.Close()
				if err != nil {
					errs <- fmt.Errorf("gzip read: %w", err)
					return
				}
				gzBodies[idx/2] = unpacked
			} else {
				if resp.Header.Get("Content-Encoding") != "" {
					errs <- fmt.Errorf("expected empty Content-Encoding, got %q", resp.Header.Get("Content-Encoding"))
					return
				}
				plainBodies[idx/2] = body
			}
		}(i)
	}

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for singleflight loader to start")
	}
	time.Sleep(40 * time.Millisecond)
	close(gate)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent request failed: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected singleflight to coalesce %d concurrent requests into 1 call, got %d", workers, calls.Load())
	}
	for i := range plainBodies {
		if !bytes.Equal(plainBodies[i], gzBodies[i]) {
			t.Fatalf("gzip/plain payload mismatch at idx %d", i)
		}
	}

	// Restore direct store loader and test error non-caching.
	apiSrv.listIncidentsFn = func(limit int) ([]protocol.IncidentItem, error) {
		return nil, errors.New("boom")
	}
	apiSrv.invalidateIncidentsResponseCache()
	resp, err := http.Get(httpSrv.URL + "/api/v1/incidents?limit=10")
	if err != nil {
		t.Fatalf("error request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("expected 500 on store error, got %d", resp.StatusCode)
	}
	if apiSrv.incidentsResponseCache.len() != 0 {
		t.Fatalf("expected store error not to be cached, len=%d", apiSrv.incidentsResponseCache.len())
	}

	// Switch back to real store and verify HTTP mutations invalidate cache immediately.
	apiSrv.listIncidentsFn = nil
	resp, err = http.Get(httpSrv.URL + "/api/v1/incidents?limit=10")
	if err != nil {
		t.Fatalf("warm get: %v", err)
	}
	_ = resp.Body.Close()
	if apiSrv.incidentsResponseCache.len() != 1 {
		t.Fatalf("expected 1 cached incidents entry, got %d", apiSrv.incidentsResponseCache.len())
	}

	// PATCH via authenticated admin cookies must invalidate immediately.
	csrfToken := fetchCSRF(t, cookies, httpSrv.URL)
	patchReq, _ := http.NewRequest(http.MethodPatch, httpSrv.URL+"/api/v1/incidents/"+created.ID, strings.NewReader(`{"status":"resolved"}`))
	addCookies(patchReq, cookies)
	patchReq.Header.Set("Content-Type", "application/json")
	patchReq.Header.Set("X-Beacon-Request", "1")
	patchReq.Header.Set("X-Beacon-CSRF-Token", csrfToken)
	patchResp, err := http.DefaultClient.Do(patchReq)
	if err != nil {
		t.Fatalf("PATCH incident: %v", err)
	}
	_ = patchResp.Body.Close()
	if patchResp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH incident expected 200, got %d", patchResp.StatusCode)
	}
	if apiSrv.incidentsResponseCache.len() != 0 {
		t.Fatalf("expected incidentsResponseCache invalidated after PATCH, len=%d", apiSrv.incidentsResponseCache.len())
	}

	// Verify next GET sees resolved status.
	resp, err = http.Get(httpSrv.URL + "/api/v1/incidents?limit=10")
	if err != nil {
		t.Fatalf("get after patch: %v", err)
	}
	var env struct {
		OK   bool                    `json:"ok"`
		Data []protocol.IncidentItem `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		_ = resp.Body.Close()
		t.Fatalf("decode: %v", err)
	}
	_ = resp.Body.Close()
	if len(env.Data) != 1 || env.Data[0].Status != "resolved" {
		t.Fatalf("expected resolved incident after PATCH, got %+v", env.Data)
	}

	// Periodic eviction clears expired entries.
	apiSrv.evictExpiredCaches(time.Now().Add(time.Minute))
	if apiSrv.incidentsResponseCache.len() != 0 {
		t.Fatalf("expected evictExpiredCaches to clear expired incidents cache, len=%d", apiSrv.incidentsResponseCache.len())
	}
}

func TestAlertEventsResponseCacheIsolationGzipAndInvalidation(t *testing.T) {
	apiSrv, httpSrv, cookies, cleanup := setupAuthedTestServer(t)
	defer cleanup()

	now := time.Now().Unix()
	secretMsg := "node 10.20.30.40 internal host db-secret.internal CPU 99%"
	if err := apiSrv.core.CreateAlertEvent(protocol.AlertEvent{
		ID:        "evt-iso-1",
		RuleID:    "rule-1",
		RuleName:  "High CPU",
		NodeID:    "node-1",
		NodeName:  "prod-1",
		Status:    "firing",
		Value:     99.2,
		Message:   secretMsg,
		StartedAt: now - 30,
	}); err != nil {
		t.Fatalf("CreateAlertEvent: %v", err)
	}

	// 1. Authenticated request warms unredacted entry.
	authReq, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/alerts/events?limit=50", nil)
	addCookies(authReq, cookies)
	authResp, err := http.DefaultClient.Do(authReq)
	if err != nil {
		t.Fatalf("authed GET: %v", err)
	}
	var authEnv struct {
		OK   bool                  `json:"ok"`
		Data []protocol.AlertEvent `json:"data"`
	}
	if err := json.NewDecoder(authResp.Body).Decode(&authEnv); err != nil {
		_ = authResp.Body.Close()
		t.Fatalf("decode authed: %v", err)
	}
	_ = authResp.Body.Close()
	if len(authEnv.Data) != 1 || authEnv.Data[0].Message != secretMsg {
		t.Fatalf("expected unredacted message for authed caller, got %+v", authEnv.Data)
	}

	// 2. Public unauthenticated request must NOT receive unredacted entry.
	pubResp, err := http.Get(httpSrv.URL + "/api/v1/alerts/events?limit=50")
	if err != nil {
		t.Fatalf("public GET: %v", err)
	}
	var pubEnv struct {
		OK   bool                  `json:"ok"`
		Data []protocol.AlertEvent `json:"data"`
	}
	if err := json.NewDecoder(pubResp.Body).Decode(&pubEnv); err != nil {
		_ = pubResp.Body.Close()
		t.Fatalf("decode public: %v", err)
	}
	_ = pubResp.Body.Close()
	if len(pubEnv.Data) != 1 || strings.Contains(pubEnv.Data[0].Message, "10.20.30.40") || strings.Contains(pubEnv.Data[0].Message, "db-secret.internal") {
		t.Fatalf("public caller received unredacted message: %+v", pubEnv.Data)
	}
	if apiSrv.alertEventsResponseCache.len() != 2 {
		t.Fatalf("expected 2 isolated cache entries (authed + redacted), got %d", apiSrv.alertEventsResponseCache.len())
	}

	// 3. Warm public hit executes 0 SQLite queries and preserves gzip parity.
	qBefore := apiSrv.core.AlertEventListQueryCount()
	rawClient := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	gzReq, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/alerts/events?limit=50", nil)
	gzReq.Header.Set("Accept-Encoding", "gzip")
	gzResp, err := rawClient.Do(gzReq)
	if err != nil {
		t.Fatalf("gz GET: %v", err)
	}
	gzRaw, _ := io.ReadAll(gzResp.Body)
	_ = gzResp.Body.Close()
	if gzResp.Header.Get("Content-Encoding") != "gzip" || gzResp.Header.Get("Vary") != "Accept-Encoding" {
		t.Fatalf("unexpected gzip headers: ce=%q vary=%q", gzResp.Header.Get("Content-Encoding"), gzResp.Header.Get("Vary"))
	}
	gzr, err := gzip.NewReader(bytes.NewReader(gzRaw))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	unpacked, _ := io.ReadAll(gzr)
	_ = gzr.Close()
	if strings.Contains(string(unpacked), "db-secret.internal") {
		t.Fatalf("gzipped public response leaked secret: %s", string(unpacked))
	}
	if qAfter := apiSrv.core.AlertEventListQueryCount(); qAfter != qBefore {
		t.Fatalf("expected 0 SQLite queries on warm hit, got %d", qAfter-qBefore)
	}

	// 4. Scoped bearer token with events:read receives unredacted entry.
	_, rawTok, err := apiSrv.core.CreateAPIToken("events-reader", []string{scopeEventsRead}, 0)
	if err != nil {
		t.Fatalf("CreateAPIToken: %v", err)
	}
	tokReq, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/alerts/events?limit=50", nil)
	tokReq.Header.Set("Authorization", "Bearer "+rawTok)
	tokResp, err := http.DefaultClient.Do(tokReq)
	if err != nil {
		t.Fatalf("token GET: %v", err)
	}
	var tokEnv struct {
		OK   bool                  `json:"ok"`
		Data []protocol.AlertEvent `json:"data"`
	}
	_ = json.NewDecoder(tokResp.Body).Decode(&tokEnv)
	_ = tokResp.Body.Close()
	if len(tokEnv.Data) != 1 || tokEnv.Data[0].Message != secretMsg {
		t.Fatalf("expected unredacted message for events:read token, got %+v", tokEnv.Data)
	}

	// 5. Resolve via HTTP invalidates cache immediately.
	csrfToken := fetchCSRF(t, cookies, httpSrv.URL)
	resReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/alerts/events/evt-iso-1/resolve", nil)
	addCookies(resReq, cookies)
	resReq.Header.Set("X-Beacon-Request", "1")
	resReq.Header.Set("X-Beacon-CSRF-Token", csrfToken)
	resResp, err := http.DefaultClient.Do(resReq)
	if err != nil {
		t.Fatalf("resolve POST: %v", err)
	}
	_ = resResp.Body.Close()
	if resResp.StatusCode != http.StatusOK {
		t.Fatalf("resolve POST expected 200, got %d", resResp.StatusCode)
	}
	if apiSrv.alertEventsResponseCache.len() != 0 {
		t.Fatalf("expected alertEventsResponseCache invalidated after resolve, len=%d", apiSrv.alertEventsResponseCache.len())
	}

	// 6. BatchPersistAlertEvents invalidates cache.
	if resp, err := http.Get(httpSrv.URL + "/api/v1/alerts/events?limit=50"); err == nil {
		_ = resp.Body.Close()
	}
	if apiSrv.alertEventsResponseCache.len() != 1 {
		t.Fatalf("expected 1 cached entry, got %d", apiSrv.alertEventsResponseCache.len())
	}
	if err := apiSrv.core.BatchPersistAlertEvents([]protocol.AlertEvent{
		{
			ID: "evt-old-prune", RuleID: "rule-1", RuleName: "High CPU", NodeID: "node-1", NodeName: "prod-1",
			Status: "resolved", Value: 50, Message: "old", StartedAt: now - 10*24*3600, ResolvedAt: now - 10*24*3600,
		},
	}, nil, now); err != nil {
		t.Fatalf("BatchPersistAlertEvents: %v", err)
	}
	if apiSrv.alertEventsResponseCache.len() != 0 {
		t.Fatalf("expected invalidation after BatchPersistAlertEvents, len=%d", apiSrv.alertEventsResponseCache.len())
	}

	// 7. PruneAlertEvents invalidates cache when rows are deleted.
	if resp, err := http.Get(httpSrv.URL + "/api/v1/alerts/events?limit=50"); err == nil {
		_ = resp.Body.Close()
	}
	if apiSrv.alertEventsResponseCache.len() != 1 {
		t.Fatalf("expected 1 cached entry before prune, got %d", apiSrv.alertEventsResponseCache.len())
	}
	if deleted, err := apiSrv.core.PruneAlertEvents(24*time.Hour, 0); err != nil || deleted != 1 {
		t.Fatalf("PruneAlertEvents = (%d, %v), want (1, nil)", deleted, err)
	}
	if apiSrv.alertEventsResponseCache.len() != 0 {
		t.Fatalf("expected invalidation after PruneAlertEvents, len=%d", apiSrv.alertEventsResponseCache.len())
	}

	// 8. Error responses are never cached.
	apiSrv.listAlertEventsFn = func(limit int) ([]protocol.AlertEvent, error) {
		return nil, errors.New("sqlite busy")
	}
	errResp, err := http.Get(httpSrv.URL + "/api/v1/alerts/events?limit=50")
	if err != nil {
		t.Fatalf("error GET: %v", err)
	}
	_ = errResp.Body.Close()
	if errResp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("expected 500 on error, got %d", errResp.StatusCode)
	}
	if apiSrv.alertEventsResponseCache.len() != 0 {
		t.Fatalf("expected error not cached, len=%d", apiSrv.alertEventsResponseCache.len())
	}
}

func BenchmarkStatusEndpointsCached(b *testing.B) {
	apiSrv, _, _, cleanup := setupAuthedTestServer(&testing.T{})
	defer cleanup()

	now := time.Now().Unix()
	for i := 0; i < 30; i++ {
		_, _ = apiSrv.core.CreateIncident(protocol.IncidentItem{
			Title:    fmt.Sprintf("Incident %d", i),
			Body:     "Status body text",
			Status:   "investigating",
			Severity: "warning",
		})
	}
	var batch []protocol.AlertEvent
	for i := 0; i < 50; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID:        fmt.Sprintf("bench-ev-%d", i),
			RuleID:    "r1",
			RuleName:  "High CPU",
			NodeID:    "n1",
			NodeName:  "Node 1",
			Status:    "firing",
			Value:     95,
			Message:   "CPU high on 10.0.0.1",
			StartedAt: now - int64(i),
		})
	}
	if err := apiSrv.core.BatchPersistAlertEvents(batch, nil, now); err != nil {
		b.Fatalf("BatchPersistAlertEvents: %v", err)
	}

	// Keep TTL long enough that the warm benchmark measures steady-state cache hits.
	apiSrv.incidentsResponseCache.ttl = time.Hour
	apiSrv.alertEventsResponseCache.ttl = time.Hour

	b.Run("handleListIncidents_warm", func(b *testing.B) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/incidents?limit=30", nil)
		rec := httptest.NewRecorder()
		apiSrv.handleListIncidents(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("warm status %d", rec.Code)
		}
		qBefore := apiSrv.core.IncidentListQueryCount()
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			w := httptest.NewRecorder()
			apiSrv.handleListIncidents(w, req)
		}
		b.StopTimer()
		if got := apiSrv.core.IncidentListQueryCount() - qBefore; got != 0 {
			b.Fatalf("expected 0 SQLite queries, got %d", got)
		}
	})

	b.Run("handleListAlertEvents_warm_public", func(b *testing.B) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/alerts/events?limit=50", nil)
		rec := httptest.NewRecorder()
		apiSrv.handleListAlertEvents(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("warm status %d", rec.Code)
		}
		qBefore := apiSrv.core.AlertEventListQueryCount()
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			w := httptest.NewRecorder()
			apiSrv.handleListAlertEvents(w, req)
		}
		b.StopTimer()
		if got := apiSrv.core.AlertEventListQueryCount() - qBefore; got != 0 {
			b.Fatalf("expected 0 SQLite queries, got %d", got)
		}
	})
}

package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"testing/fstest"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func newRecorderTestServer(t *testing.T) (*Server, func()) {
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
	h := hub.New(cs, tsStore)
	emb := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>Beacon</title>")},
	}
	srv := NewServer(cs, tsStore, h, "", emb)
	cleanup := func() {
		srv.Close()
		h.Close()
		_ = tsStore.Close()
		_ = cs.Close()
	}
	return srv, cleanup
}

func TestNodeGeoManualUpdateAndRefreshValidation(t *testing.T) {
	srv, cleanup := newRecorderTestServer(t)
	defer cleanup()

	handler := srv.Handler()

	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon GeoTest",
	})
	setupReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewReader(setupBody))
	setupReq.Header.Set("Content-Type", "application/json")
	setupRec := httptest.NewRecorder()
	handler.ServeHTTP(setupRec, setupReq)
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", setupRec.Code, setupRec.Body.String())
	}
	cookies := setupRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatalf("expected session cookie after setup")
	}
	var setupEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	_ = json.Unmarshal(setupRec.Body.Bytes(), &setupEnv)
	csrfToken := setupEnv.Data.CSRFToken

	// Create a node directly in core store without public IP
	node, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:   "no-ip-node",
		Group:  "prod",
		Tags:   []string{"edge"},
		Region: "US",
	}, "")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}

	// 1. Update node with manual geo_city, geo_lat, geo_lon, and bandwidth_mbps
	patchBody := []byte(`{"geo_city":"Los Angeles","geo_lat":34.0522,"geo_lon":-118.2437,"bandwidth_mbps":2500}`)
	putReq := httptest.NewRequest(http.MethodPut, "/api/v1/nodes/"+node.ID, bytes.NewReader(patchBody))
	putReq.Header.Set("Content-Type", "application/json")
	putReq.Header.Set(csrfHeaderName, csrfToken)
	putReq.AddCookie(cookies[0])
	putRec := httptest.NewRecorder()
	handler.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/v1/nodes/{id} status = %d, body = %s", putRec.Code, putRec.Body.String())
	}

	var updated protocol.ApiResponse[protocol.NodeItem]
	if err := json.NewDecoder(putRec.Body).Decode(&updated); err != nil {
		t.Fatalf("decode updated node: %v", err)
	}
	if updated.Data.GeoCity != "Los Angeles" || updated.Data.GeoLat != 34.0522 || updated.Data.GeoLon != -118.2437 {
		t.Fatalf("unexpected geo fields: %+v", updated.Data)
	}
	if updated.Data.BandwidthMbps != 2500 {
		t.Fatalf("BandwidthMbps = %d, want 2500", updated.Data.BandwidthMbps)
	}

	// 2. geo/refresh on node without public IP returns 400
	refreshReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/"+node.ID+"/geo/refresh", nil)
	refreshReq.Header.Set(csrfHeaderName, csrfToken)
	refreshReq.AddCookie(cookies[0])
	refreshRec := httptest.NewRecorder()
	handler.ServeHTTP(refreshRec, refreshReq)
	if refreshRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for node without IP, got %d (%s)", refreshRec.Code, refreshRec.Body.String())
	}

	// 3. geo/refresh on missing node returns 404
	missingReq := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/missing-id/geo/refresh", nil)
	missingReq.Header.Set(csrfHeaderName, csrfToken)
	missingReq.AddCookie(cookies[0])
	missingRec := httptest.NewRecorder()
	handler.ServeHTTP(missingRec, missingReq)
	if missingRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing node, got %d", missingRec.Code)
	}
}

func TestSingleNodeGetPatchPutAndMasking(t *testing.T) {
	srv, cleanup := newRecorderTestServer(t)
	defer cleanup()

	handler := srv.Handler()

	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon SingleNodeTest",
	})
	setupReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup", bytes.NewReader(setupBody))
	setupReq.Header.Set("Content-Type", "application/json")
	setupRec := httptest.NewRecorder()
	handler.ServeHTTP(setupRec, setupReq)
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", setupRec.Code, setupRec.Body.String())
	}
	cookies := setupRec.Result().Cookies()
	var setupEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	_ = json.Unmarshal(setupRec.Body.Bytes(), &setupEnv)
	csrfToken := setupEnv.Data.CSRFToken

	// Enable all public masks
	site, err := srv.core.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	site.MaskIPOnPublic = true
	site.MaskBillingOnPublic = true
	site.MaskConnsOnPublic = true
	if err := srv.core.SaveSettings(site); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}

	n1, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:   "node-alpha",
		Group:  "prod",
		Tags:   []string{"edge"},
		Region: "JP",
		IPv4:   "203.0.113.88",
		IPv6:   "2001:db8::88",
	}, "203.0.113.88")
	if err != nil {
		t.Fatalf("EnrollNode n1: %v", err)
	}
	n2, _, err := srv.core.EnrollNode(protocol.AgentHello{
		Name:   "node-beta",
		Group:  "prod",
		Region: "US",
		IPv4:   "198.51.100.77",
	}, "198.51.100.77")
	if err != nil {
		t.Fatalf("EnrollNode n2: %v", err)
	}
	srv.hub.InvalidateNodesCache()

	srv.hub.HandleTelemetry(n1.ID, protocol.TelemetryReport{
		Type:          "telemetry.report",
		SyncedVersion: 3,
		Live: protocol.LiveSnapshot{
			CPU:      12.5,
			TCPConns: 17,
			UDPConns: 4,
			NetConns: &protocol.NetConnStat{TCPTotal: 17, TCPEstablished: 10, UDPTotal: 4},
		},
	})

	// Warm cache via list endpoint
	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	listReq.AddCookie(cookies[0])
	listRec := httptest.NewRecorder()
	handler.ServeHTTP(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/nodes status = %d", listRec.Code)
	}

	// 1. PATCH node without SortOrder (in-place cache update)
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/v1/nodes/"+n1.ID, bytes.NewReader([]byte(`{"name":"node-alpha-patched","price":9.5,"remark":"internal-only"}`)))
	patchReq.Header.Set("Content-Type", "application/json")
	patchReq.Header.Set(csrfHeaderName, csrfToken)
	patchReq.AddCookie(cookies[0])
	patchRec := httptest.NewRecorder()
	handler.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/v1/nodes/{id} status = %d, body = %s", patchRec.Code, patchRec.Body.String())
	}
	var patched protocol.ApiResponse[protocol.NodeItem]
	if err := json.NewDecoder(patchRec.Body).Decode(&patched); err != nil {
		t.Fatalf("decode PATCH response: %v", err)
	}
	if patched.Data.Name != "node-alpha-patched" || patched.Data.Price != 9.5 || patched.Data.Remark != "internal-only" {
		t.Fatalf("unexpected PATCH data: %+v", patched.Data)
	}
	if patched.Data.Live.TCPConns != 17 || patched.Data.SyncedVersion != 3 {
		t.Fatalf("expected hot state merged in PATCH response: %+v", patched.Data)
	}

	// 2. GET /api/v1/nodes/{id} authenticated returns unmasked fields
	getAuthedReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/"+n1.ID, nil)
	getAuthedReq.AddCookie(cookies[0])
	getAuthedRec := httptest.NewRecorder()
	handler.ServeHTTP(getAuthedRec, getAuthedReq)
	if getAuthedRec.Code != http.StatusOK {
		t.Fatalf("authed GET /api/v1/nodes/{id} status = %d", getAuthedRec.Code)
	}
	var authedDetail protocol.ApiResponse[struct {
		Node protocol.NodeItem `json:"node"`
	}]
	if err := json.NewDecoder(getAuthedRec.Body).Decode(&authedDetail); err != nil {
		t.Fatalf("decode authed GET: %v", err)
	}
	if authedDetail.Data.Node.IPv4 != "203.0.113.88" || authedDetail.Data.Node.IPv6 != "2001:db8::88" || authedDetail.Data.Node.Price != 9.5 || authedDetail.Data.Node.Remark != "internal-only" || authedDetail.Data.Node.Live.TCPConns != 17 {
		t.Fatalf("authed GET should not mask fields: %+v", authedDetail.Data.Node)
	}

	// 3. GET /api/v1/nodes/{id} public applies IP, billing, remark, and connection masks
	getPubReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/"+n1.ID, nil)
	getPubRec := httptest.NewRecorder()
	handler.ServeHTTP(getPubRec, getPubReq)
	if getPubRec.Code != http.StatusOK {
		t.Fatalf("public GET /api/v1/nodes/{id} status = %d", getPubRec.Code)
	}
	var pubDetail protocol.ApiResponse[struct {
		Node protocol.NodeItem `json:"node"`
	}]
	if err := json.NewDecoder(getPubRec.Body).Decode(&pubDetail); err != nil {
		t.Fatalf("decode public GET: %v", err)
	}
	if pubDetail.Data.Node.IPv4 != "203.xx.xx.88" || pubDetail.Data.Node.IPv6 != "" || pubDetail.Data.Node.Price != 0 || pubDetail.Data.Node.Remark != "" || pubDetail.Data.Node.Live.TCPConns != 0 || pubDetail.Data.Node.Live.NetConns != nil {
		t.Fatalf("public GET masking failed: %+v", pubDetail.Data.Node)
	}

	// 4. GET /api/v1/nodes/{id} missing node returns 404
	getMissingReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes/no-such-node", nil)
	getMissingRec := httptest.NewRecorder()
	handler.ServeHTTP(getMissingRec, getMissingReq)
	if getMissingRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing GET node, got %d", getMissingRec.Code)
	}

	// 5. PUT /api/v1/nodes/{id} with SortOrder change invalidates cache and reorders list
	putOrderReq := httptest.NewRequest(http.MethodPut, "/api/v1/nodes/"+n2.ID, bytes.NewReader([]byte(`{"sort_order":50}`)))
	putOrderReq.Header.Set("Content-Type", "application/json")
	putOrderReq.Header.Set(csrfHeaderName, csrfToken)
	putOrderReq.AddCookie(cookies[0])
	putOrderRec := httptest.NewRecorder()
	handler.ServeHTTP(putOrderRec, putOrderReq)
	if putOrderRec.Code != http.StatusOK {
		t.Fatalf("PUT sort_order status = %d, body = %s", putOrderRec.Code, putOrderRec.Body.String())
	}

	listAfterReq := httptest.NewRequest(http.MethodGet, "/api/v1/nodes", nil)
	listAfterReq.AddCookie(cookies[0])
	listAfterRec := httptest.NewRecorder()
	handler.ServeHTTP(listAfterRec, listAfterReq)
	if listAfterRec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/nodes after sort_order status = %d", listAfterRec.Code)
	}
	var listResp protocol.ApiResponse[[]protocol.NodeItem]
	if err := json.NewDecoder(listAfterRec.Body).Decode(&listResp); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(listResp.Data) != 2 || listResp.Data[0].ID != n2.ID || listResp.Data[1].ID != n1.ID {
		t.Fatalf("expected n2 first after sort_order update, got %+v", listResp.Data)
	}

	// 6. PATCH missing node returns 404
	patchMissingReq := httptest.NewRequest(http.MethodPatch, "/api/v1/nodes/no-such-node", bytes.NewReader([]byte(`{"name":"x"}`)))
	patchMissingReq.Header.Set("Content-Type", "application/json")
	patchMissingReq.Header.Set(csrfHeaderName, csrfToken)
	patchMissingReq.AddCookie(cookies[0])
	patchMissingRec := httptest.NewRecorder()
	handler.ServeHTTP(patchMissingRec, patchMissingReq)
	if patchMissingRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing PATCH node, got %d", patchMissingRec.Code)
	}
}

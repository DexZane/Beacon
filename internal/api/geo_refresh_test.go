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

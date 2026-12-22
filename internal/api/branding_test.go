package api

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestBrandingUploadServeAndSettingsPatch(t *testing.T) {
	_, httpSrv, cleanup := newTestControlPlane(t)
	defer cleanup()

	client := &http.Client{Timeout: 5 * time.Second}

	// 1. Setup system
	setupBody, _ := json.Marshal(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon Branding Test",
	})
	setupResp, err := client.Post(httpSrv.URL+"/api/v1/setup", "application/json", bytes.NewReader(setupBody))
	if err != nil || setupResp.StatusCode != http.StatusCreated {
		t.Fatalf("setup failed: resp=%v err=%v", setupResp, err)
	}
	var setupEnv protocol.ApiResponse[struct {
		CSRFToken string `json:"csrf_token"`
	}]
	_ = json.NewDecoder(setupResp.Body).Decode(&setupEnv)
	csrfToken := setupEnv.Data.CSRFToken
	cookies := setupResp.Cookies()
	_ = setupResp.Body.Close()

	// 2. Verify default personalization values in /api/v1/bootstrap
	bootResp, err := client.Get(httpSrv.URL + "/api/v1/bootstrap")
	if err != nil || bootResp.StatusCode != http.StatusOK {
		t.Fatalf("bootstrap failed: resp=%v err=%v", bootResp, err)
	}
	var bootEnv protocol.ApiResponse[protocol.BootstrapPayload]
	_ = json.NewDecoder(bootResp.Body).Decode(&bootEnv)
	_ = bootResp.Body.Close()

	site := bootEnv.Data.Site
	if site.BgType != "image" || site.BgURL != "/branding/rainbow-bg.jpg" || site.BgPosterURL != "" {
		t.Fatalf("unexpected default bg settings: %+v", site)
	}
	if site.BgBlur != 2 || site.BgOverlayOpacity != 25 {
		t.Fatalf("unexpected default bg blur/opacity: blur=%d opacity=%d", site.BgBlur, site.BgOverlayOpacity)
	}
	if !site.MascotEnabled || site.MascotName != "Beca" || site.MascotNormalURL != "/branding/beca-normal.webp" {
		t.Fatalf("unexpected default mascot settings: %+v", site)
	}

	// 3. Unauthenticated upload must return 401
	var unauthBuf bytes.Buffer
	unauthMW := multipart.NewWriter(&unauthBuf)
	fw, _ := unauthMW.CreateFormFile("file", "test.png")
	_, _ = fw.Write([]byte("fake-png"))
	_ = unauthMW.Close()

	unauthReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/branding/assets", &unauthBuf)
	unauthReq.Header.Set("Origin", httpSrv.URL)
	unauthReq.Header.Set("Content-Type", unauthMW.FormDataContentType())
	unauthResp, err := client.Do(unauthReq)
	if err != nil {
		t.Fatalf("unauth upload: %v", err)
	}
	_ = unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauth upload, got %d", unauthResp.StatusCode)
	}

	// 4. Reject disallowed file extension (.svg)
	var badBuf bytes.Buffer
	badMW := multipart.NewWriter(&badBuf)
	badFW, _ := badMW.CreateFormFile("file", "evil.svg")
	_, _ = badFW.Write([]byte("<svg></svg>"))
	_ = badMW.Close()

	badReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/branding/assets", &badBuf)
	badReq.Header.Set("Origin", httpSrv.URL)
	badReq.Header.Set("X-Beacon-Request", "1")
	badReq.Header.Set(csrfHeaderName, csrfToken)
	badReq.Header.Set("Content-Type", badMW.FormDataContentType())
	badReq.AddCookie(cookies[0])
	badResp, err := client.Do(badReq)
	if err != nil {
		t.Fatalf("bad ext upload: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for .svg upload, got %d", badResp.StatusCode)
	}

	// 4b. Reject spoofed file content (.png extension with HTML payload)
	var spoofBuf bytes.Buffer
	spoofMW := multipart.NewWriter(&spoofBuf)
	spoofFW, _ := spoofMW.CreateFormFile("file", "spoof.png")
	_, _ = spoofFW.Write([]byte("<html><script>alert(1)</script></html>"))
	_ = spoofMW.Close()

	spoofReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/branding/assets", &spoofBuf)
	spoofReq.Header.Set("Origin", httpSrv.URL)
	spoofReq.Header.Set("X-Beacon-Request", "1")
	spoofReq.Header.Set(csrfHeaderName, csrfToken)
	spoofReq.Header.Set("Content-Type", spoofMW.FormDataContentType())
	spoofReq.AddCookie(cookies[0])
	spoofResp, err := client.Do(spoofReq)
	if err != nil {
		t.Fatalf("spoof upload: %v", err)
	}
	_ = spoofResp.Body.Close()
	if spoofResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for spoofed .png upload, got %d", spoofResp.StatusCode)
	}

	// 4c. Reject video upload (.mp4) -> 400
	mp4Payload := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0x00, 0x00, 0x02, 0x00}
	var mp4Buf bytes.Buffer
	mp4MW := multipart.NewWriter(&mp4Buf)
	mp4FW, _ := mp4MW.CreateFormFile("file", "bg.mp4")
	_, _ = mp4FW.Write(mp4Payload)
	_ = mp4MW.Close()

	mp4Req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/branding/assets", &mp4Buf)
	mp4Req.Header.Set("Origin", httpSrv.URL)
	mp4Req.Header.Set("X-Beacon-Request", "1")
	mp4Req.Header.Set(csrfHeaderName, csrfToken)
	mp4Req.Header.Set("Content-Type", mp4MW.FormDataContentType())
	mp4Req.AddCookie(cookies[0])
	mp4Resp, err := client.Do(mp4Req)
	if err != nil {
		t.Fatalf("mp4 upload: %v", err)
	}
	_ = mp4Resp.Body.Close()
	if mp4Resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for .mp4 upload, got %d", mp4Resp.StatusCode)
	}

	// 5. Valid upload (.png) -> 201 and GET /branding/{name} serves exact content
	pngPayload := []byte("\x89PNG\r\n\x1a\nfake-png-content")
	var okBuf bytes.Buffer
	okMW := multipart.NewWriter(&okBuf)
	okFW, _ := okMW.CreateFormFile("file", "custom-bg.png")
	_, _ = okFW.Write(pngPayload)
	_ = okMW.Close()

	okReq, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/v1/branding/assets", &okBuf)
	okReq.Header.Set("Origin", httpSrv.URL)
	okReq.Header.Set("X-Beacon-Request", "1")
	okReq.Header.Set(csrfHeaderName, csrfToken)
	okReq.Header.Set("Content-Type", okMW.FormDataContentType())
	okReq.AddCookie(cookies[0])
	okResp, err := client.Do(okReq)
	if err != nil {
		t.Fatalf("valid upload: %v", err)
	}
	if okResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 on valid upload, got %d", okResp.StatusCode)
	}
	var upEnv protocol.ApiResponse[struct {
		URL      string `json:"url"`
		Filename string `json:"filename"`
		Size     int64  `json:"size"`
	}]
	_ = json.NewDecoder(okResp.Body).Decode(&upEnv)
	_ = okResp.Body.Close()
	if !strings.HasPrefix(upEnv.Data.URL, "/branding/upload-") || !strings.HasSuffix(upEnv.Data.URL, ".png") || upEnv.Data.Size != int64(len(pngPayload)) {
		t.Fatalf("unexpected upload response: %+v", upEnv.Data)
	}

	getResp, err := client.Get(httpSrv.URL + upEnv.Data.URL)
	if err != nil {
		t.Fatalf("GET uploaded asset: %v", err)
	}
	gotBytes, _ := io.ReadAll(getResp.Body)
	_ = getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK || !bytes.Equal(gotBytes, pngPayload) {
		t.Fatalf("uploaded asset mismatch: status=%d len=%d", getResp.StatusCode, len(gotBytes))
	}
	if cc := getResp.Header.Get("Cache-Control"); !strings.Contains(cc, "max-age=3600") {
		t.Fatalf("expected Cache-Control header, got %q", cc)
	}

	// 6. Path traversal rejection on GET /branding/
	travResp, err := client.Get(httpSrv.URL + "/branding/..secret.key")
	if err != nil {
		t.Fatalf("traversal req: %v", err)
	}
	_ = travResp.Body.Close()
	if travResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on invalid branding filename, got %d", travResp.StatusCode)
	}

	// 7. PATCH /api/v1/settings validates and clamps personalization fields
	patchFn := func(payload map[string]any) *http.Response {
		b, _ := json.Marshal(payload)
		req, _ := http.NewRequest(http.MethodPatch, httpSrv.URL+"/api/v1/settings", bytes.NewReader(b))
		req.Header.Set("Origin", httpSrv.URL)
		req.Header.Set("X-Beacon-Request", "1")
		req.Header.Set(csrfHeaderName, csrfToken)
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(cookies[0])
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("patch settings: %v", err)
		}
		return resp
	}

	invalidBgResp := patchFn(map[string]any{"bg_type": "flash"})
	_ = invalidBgResp.Body.Close()
	if invalidBgResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid bg_type, got %d", invalidBgResp.StatusCode)
	}

	badURLResp := patchFn(map[string]any{"bg_url": "javascript:alert(1)"})
	_ = badURLResp.Body.Close()
	if badURLResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for javascript: bg_url, got %d", badURLResp.StatusCode)
	}

	okPatchResp := patchFn(map[string]any{
		"bg_type":            "image",
		"bg_url":             upEnv.Data.URL,
		"bg_blur":            99,
		"bg_overlay_opacity": 120,
		"mascot_enabled":     false,
		"mascot_name":        "Beca-Chan",
		"mascot_greeting":    "一切正常，守护中~",
	})
	if okPatchResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on valid settings patch, got %d", okPatchResp.StatusCode)
	}
	var patchedEnv protocol.ApiResponse[protocol.SiteSettings]
	_ = json.NewDecoder(okPatchResp.Body).Decode(&patchedEnv)
	_ = okPatchResp.Body.Close()

	p := patchedEnv.Data
	if p.BgType != "image" || p.BgURL != upEnv.Data.URL || p.BgBlur != 24 || p.BgOverlayOpacity != 90 {
		t.Fatalf("unexpected clamped bg settings: %+v", p)
	}
	if p.MascotEnabled || p.MascotName != "Beca-Chan" || p.MascotGreeting != "一切正常，守护中~" {
		t.Fatalf("unexpected mascot settings after patch: %+v", p)
	}

	// 8. List and delete uploaded branding assets
	listReq, _ := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/v1/branding/assets", nil)
	listReq.AddCookie(cookies[0])
	listResp, err := client.Do(listReq)
	if err != nil || listResp.StatusCode != http.StatusOK {
		t.Fatalf("list branding assets failed: resp=%v err=%v", listResp, err)
	}
	var listEnv protocol.ApiResponse[[]struct {
		Name string `json:"name"`
		URL  string `json:"url"`
		Size int64  `json:"size"`
	}]
	_ = json.NewDecoder(listResp.Body).Decode(&listEnv)
	_ = listResp.Body.Close()
	if len(listEnv.Data) < 1 {
		t.Fatalf("expected at least 1 uploaded branding asset, got %d", len(listEnv.Data))
	}

	delReq, _ := http.NewRequest(http.MethodDelete, httpSrv.URL+"/api/v1/branding/assets/"+upEnv.Data.Filename, nil)
	delReq.Header.Set("Origin", httpSrv.URL)
	delReq.Header.Set("X-Beacon-Request", "1")
	delReq.Header.Set(csrfHeaderName, csrfToken)
	delReq.AddCookie(cookies[0])
	delResp, err := client.Do(delReq)
	if err != nil || delResp.StatusCode != http.StatusOK {
		t.Fatalf("delete branding asset failed: resp=%v err=%v", delResp, err)
	}
	_ = delResp.Body.Close()

	afterDelResp, err := client.Get(httpSrv.URL + upEnv.Data.URL)
	if err != nil {
		t.Fatalf("GET after delete: %v", err)
	}
	_ = afterDelResp.Body.Close()
	if afterDelResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 after deleting branding asset, got %d", afterDelResp.StatusCode)
	}
}

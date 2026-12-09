package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
	"beacon/internal/version"
)

const (
	defaultReleaseRepo   = "DexZane/Beacon"
	releaseCacheTTL      = 5 * time.Minute
	maxServerBinaryBytes = 200 << 20 // 200 MiB
)

// ReleaseAsset describes a single downloadable binary and its optional SHA-256 digest.
type ReleaseAsset struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	SHA256 string `json:"sha256,omitempty"`
}

// LatestReleaseInfo summarizes the latest GitHub Release for one-click server/agent upgrades.
type LatestReleaseInfo struct {
	Version      string                  `json:"version"`
	PublishedAt  string                  `json:"published_at,omitempty"`
	HTMLURL      string                  `json:"html_url,omitempty"`
	Assets       map[string]ReleaseAsset `json:"assets"`
	ServerAssets map[string]ReleaseAsset `json:"server_assets,omitempty"`
}

type releaseCache struct {
	mu        sync.Mutex
	info      *LatestReleaseInfo
	fetchedAt time.Time
}

type ghReleasePayload struct {
	TagName     string `json:"tag_name"`
	PublishedAt string `json:"published_at"`
	HTMLURL     string `json:"html_url"`
	Assets      []struct {
		Name               string `json:"name"`
		BrowserDownloadURL string `json:"browser_download_url"`
	} `json:"assets"`
}

func parseChecksumsTxt(raw string) map[string]string {
	out := make(map[string]string)
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) >= 2 {
			sum := strings.ToLower(fields[0])
			name := strings.TrimPrefix(fields[1], "*")
			if len(sum) == 64 {
				out[name] = sum
			}
		}
	}
	return out
}

func extractAssetsByPrefix(payload ghReleasePayload, prefix string, checksums map[string]string) map[string]ReleaseAsset {
	assets := make(map[string]ReleaseAsset)
	for _, a := range payload.Assets {
		name := strings.TrimSpace(a.Name)
		if !strings.HasPrefix(name, prefix) {
			continue
		}
		trimmed := strings.TrimPrefix(name, prefix)
		trimmed = strings.TrimSuffix(trimmed, ".exe")
		parts := strings.Split(trimmed, "-")
		if len(parts) != 2 {
			continue
		}
		key := strings.ToLower(parts[0] + "-" + parts[1])
		assets[key] = ReleaseAsset{
			Name:   name,
			URL:    a.BrowserDownloadURL,
			SHA256: checksums[name],
		}
	}
	return assets
}

func (s *Server) fetchLatestRelease(ctx context.Context, forceRefresh bool) (*LatestReleaseInfo, error) {
	s.relCache.mu.Lock()
	if !forceRefresh && s.relCache.info != nil && time.Since(s.relCache.fetchedAt) < releaseCacheTTL {
		cp := *s.relCache.info
		s.relCache.mu.Unlock()
		return &cp, nil
	}
	s.relCache.mu.Unlock()

	client := &http.Client{Timeout: 10 * time.Second}
	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases/latest", defaultReleaseRepo)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Beacon-Control-Plane")

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("github api returned status %d", resp.StatusCode)
	}

	var payload ghReleasePayload
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, err
	}

	checksums := map[string]string{}
	for _, a := range payload.Assets {
		if a.Name == "checksums.txt" && a.BrowserDownloadURL != "" {
			if cReq, err := http.NewRequestWithContext(ctx, http.MethodGet, a.BrowserDownloadURL, nil); err == nil {
				cReq.Header.Set("User-Agent", "Beacon-Control-Plane")
				if cResp, err := client.Do(cReq); err == nil {
					if cResp.StatusCode >= 200 && cResp.StatusCode < 300 {
						if body, err := io.ReadAll(io.LimitReader(cResp.Body, 256<<10)); err == nil {
							checksums = parseChecksumsTxt(string(body))
						}
					}
					_ = cResp.Body.Close()
				}
			}
			break
		}
	}

	info := &LatestReleaseInfo{
		Version:      strings.TrimSpace(payload.TagName),
		PublishedAt:  payload.PublishedAt,
		HTMLURL:      payload.HTMLURL,
		Assets:       extractAssetsByPrefix(payload, "beacon-agent-", checksums),
		ServerAssets: extractAssetsByPrefix(payload, "beacon-server-", checksums),
	}

	s.relCache.mu.Lock()
	s.relCache.info = info
	s.relCache.fetchedAt = time.Now()
	s.relCache.mu.Unlock()

	cp := *info
	return &cp, nil
}

func (s *Server) handleLatestRelease(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1"
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	info, err := s.fetchLatestRelease(ctx, force)
	if err != nil {
		writeErr(w, http.StatusBadGateway, protocol.ErrInternal, fmt.Sprintf("获取 GitHub 最新版本失败: %v", err))
		return
	}
	writeOK(w, http.StatusOK, info)
}

func defaultServerExecPath() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		return resolved, nil
	}
	return exe, nil
}

func downloadAndReplaceBinary(ctx context.Context, targetURL, expectedSHAHex, execPath string) error {
	parsed, err := url.Parse(strings.TrimSpace(targetURL))
	if err != nil || parsed.Host == "" {
		return fmt.Errorf("无效的下载地址: %q", targetURL)
	}
	if parsed.Scheme != "https" && !(netutil.AllowPrivateWebhooks() && parsed.Scheme == "http") {
		return fmt.Errorf("升级包地址必须使用 https://: %q", targetURL)
	}

	expectedSHA, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(expectedSHAHex)))
	if err != nil || len(expectedSHA) != sha256.Size {
		return errors.New("Release 缺少有效 SHA-256 校验值，已拒绝自动安装")
	}

	client := &http.Client{Timeout: 3 * time.Minute}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fmt.Errorf("构造下载请求失败: %w", err)
	}
	req.Header.Set("User-Agent", "beacon-server/"+version.Version)

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("下载升级包失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("下载升级包返回异常状态码 %d", resp.StatusCode)
	}

	dir := filepath.Dir(execPath)
	tmpFile, err := os.CreateTemp(dir, ".beacon-server-upgrade-*")
	if err != nil {
		return fmt.Errorf("在 %s 创建临时文件失败（请检查权限）: %w", dir, err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	limited := io.LimitReader(resp.Body, maxServerBinaryBytes+1)
	written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), limited)
	closeErr := tmpFile.Close()
	if copyErr != nil {
		return fmt.Errorf("写入临时文件失败: %w", copyErr)
	}
	if closeErr != nil {
		return fmt.Errorf("关闭临时文件失败: %w", closeErr)
	}
	if written == 0 {
		return errors.New("下载的升级包为空")
	}
	if written > maxServerBinaryBytes {
		return fmt.Errorf("升级包大小超过限制 (%d bytes)", maxServerBinaryBytes)
	}

	actualSHA := hasher.Sum(nil)
	if subtle.ConstantTimeCompare(actualSHA, expectedSHA) != 1 {
		return fmt.Errorf("SHA-256 校验失败: got %x, want %s", actualSHA, expectedSHAHex)
	}

	mode := os.FileMode(0o755)
	if info, err := os.Stat(execPath); err == nil {
		mode = info.Mode().Perm()
		if runtime.GOOS != "windows" && mode&0o111 == 0 {
			mode |= 0o755
		}
	}
	if err := os.Chmod(tmpPath, mode); err != nil {
		return fmt.Errorf("设置可执行权限失败: %w", err)
	}

	if runtime.GOOS == "windows" {
		backupPath := execPath + ".old"
		_ = os.Remove(backupPath)
		if err := os.Rename(execPath, backupPath); err != nil {
			return fmt.Errorf("备份旧程序失败: %w", err)
		}
		if err := os.Rename(tmpPath, execPath); err != nil {
			_ = os.Rename(backupPath, execPath)
			return fmt.Errorf("替换程序失败: %w", err)
		}
	} else {
		if err := os.Rename(tmpPath, execPath); err != nil {
			return fmt.Errorf("替换程序失败: %w", err)
		}
	}
	cleanupTmp = false
	return nil
}

func (s *Server) handleSystemUpgrade(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)

	s.upgradeMu.Lock()
	if s.upgrading {
		s.upgradeMu.Unlock()
		writeErr(w, http.StatusConflict, protocol.ErrConflict, "服务端正在执行升级，请勿重复触发")
		return
	}
	s.upgrading = true
	s.upgradeMu.Unlock()
	defer func() {
		s.upgradeMu.Lock()
		s.upgrading = false
		s.upgradeMu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Minute)
	defer cancel()

	rel, err := s.fetchLatestRelease(ctx, true)
	if err != nil {
		writeErr(w, http.StatusBadGateway, protocol.ErrInternal, fmt.Sprintf("获取 GitHub 最新版本失败: %v", err))
		return
	}
	if strings.EqualFold(strings.TrimSpace(rel.Version), strings.TrimSpace(version.Version)) {
		writeOK(w, http.StatusOK, map[string]any{
			"version": rel.Version,
			"status":  "up_to_date",
		})
		return
	}

	platformKey := strings.ToLower(runtime.GOOS + "-" + runtime.GOARCH)
	asset, ok := rel.ServerAssets[platformKey]
	if !ok || asset.URL == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, fmt.Sprintf("最新版本 %s 未包含 %s 服务端二进制", rel.Version, platformKey))
		return
	}

	execPath, err := defaultServerExecPath()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, fmt.Sprintf("定位当前可执行文件路径失败: %v", err))
		return
	}

	if err := downloadAndReplaceBinary(ctx, asset.URL, asset.SHA256, execPath); err != nil {
		writeErr(w, http.StatusBadGateway, protocol.ErrInternal, err.Error())
		return
	}

	s.recordAudit(actor, "system.upgrade", "system", "beacon-server", fmt.Sprintf("自动下载并安装服务端更新 %s -> %s", version.Version, rel.Version))
	writeOK(w, http.StatusOK, map[string]any{
		"version": rel.Version,
		"status":  "restarting",
	})

	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	if s.onUpgradeRestart != nil {
		go func() {
			time.Sleep(400 * time.Millisecond)
			s.onUpgradeRestart(execPath)
		}()
	}
}

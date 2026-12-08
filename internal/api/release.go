package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	defaultReleaseRepo = "DexZane/Beacon"
	releaseCacheTTL    = 5 * time.Minute
)

// ReleaseAsset describes a single downloadable agent binary and its optional SHA-256 digest.
type ReleaseAsset struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	SHA256 string `json:"sha256,omitempty"`
}

// LatestReleaseInfo summarizes the latest GitHub Release for one-click agent upgrades.
type LatestReleaseInfo struct {
	Version     string                  `json:"version"`
	PublishedAt string                  `json:"published_at,omitempty"`
	HTMLURL     string                  `json:"html_url,omitempty"`
	Assets      map[string]ReleaseAsset `json:"assets"`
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

func extractAgentAssets(payload ghReleasePayload, checksums map[string]string) map[string]ReleaseAsset {
	assets := make(map[string]ReleaseAsset)
	for _, a := range payload.Assets {
		name := strings.TrimSpace(a.Name)
		if !strings.HasPrefix(name, "beacon-agent-") {
			continue
		}
		trimmed := strings.TrimPrefix(name, "beacon-agent-")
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
		Version:     strings.TrimSpace(payload.TagName),
		PublishedAt: payload.PublishedAt,
		HTMLURL:     payload.HTMLURL,
		Assets:      extractAgentAssets(payload, checksums),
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
		writeErr(w, http.StatusBadGateway, "INTERNAL_ERROR", fmt.Sprintf("获取 GitHub 最新版本失败: %v", err))
		return
	}
	writeOK(w, http.StatusOK, info)
}

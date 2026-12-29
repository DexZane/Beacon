package api

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/collector"
	"beacon/internal/protocol"
)

const (
	defaultGeoEnrichWorkers   = 4
	defaultGeoEnrichQueueSize = 256
	defaultGeoStartupPacing   = 350 * time.Millisecond
	geoPositiveCacheTTL       = 24 * time.Hour
	geoNegativeCacheTTL       = 15 * time.Minute
)

type geoEnrichJob struct {
	nodeID string
	ip     string
}

type geoCacheEntry struct {
	info      collector.GeoInfo
	expiresAt time.Time
}

type geoInflightCall struct {
	done chan struct{}
	info collector.GeoInfo
}

type ipGeoCache struct {
	mu       sync.Mutex
	entries  map[string]geoCacheEntry
	inflight map[string]*geoInflightCall
}

func newIPGeoCache() *ipGeoCache {
	return &ipGeoCache{
		entries:  make(map[string]geoCacheEntry),
		inflight: make(map[string]*geoInflightCall),
	}
}

func (c *ipGeoCache) get(ip string, now time.Time) (collector.GeoInfo, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ent, ok := c.entries[ip]
	if !ok || now.After(ent.expiresAt) {
		return collector.GeoInfo{}, false
	}
	return ent.info, true
}

func (c *ipGeoCache) set(ip string, info collector.GeoInfo, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.setLocked(ip, info, ttl)
}

func (c *ipGeoCache) setLocked(ip string, info collector.GeoInfo, ttl time.Duration) {
	if c.entries == nil {
		c.entries = make(map[string]geoCacheEntry)
	}
	if len(c.entries) > 2048 {
		now := time.Now()
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				delete(c.entries, k)
			}
		}
	}
	c.entries[ip] = geoCacheEntry{
		info:      info,
		expiresAt: time.Now().Add(ttl),
	}
}

func (c *ipGeoCache) getOrLookup(ctx context.Context, ip string, fetch func(context.Context, string) collector.GeoInfo) (collector.GeoInfo, bool) {
	now := time.Now()
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[string]geoCacheEntry)
	}
	if c.inflight == nil {
		c.inflight = make(map[string]*geoInflightCall)
	}
	if ent, ok := c.entries[ip]; ok && !now.After(ent.expiresAt) {
		c.mu.Unlock()
		return ent.info, true
	}
	if call, ok := c.inflight[ip]; ok {
		c.mu.Unlock()
		select {
		case <-call.done:
			return call.info, true
		case <-ctx.Done():
			return collector.GeoInfo{}, false
		}
	}
	call := &geoInflightCall{done: make(chan struct{})}
	c.inflight[ip] = call
	c.mu.Unlock()

	var info collector.GeoInfo
	defer func() {
		c.mu.Lock()
		delete(c.inflight, ip)
		call.info = info
		if info.HasCoords() || info.CountryCode != "" || info.City != "" {
			c.setLocked(ip, info, geoPositiveCacheTTL)
		} else if ctx.Err() == nil {
			// Negative cache for 15 minutes to avoid spamming private/unresolvable IPs.
			c.setLocked(ip, collector.GeoInfo{}, geoNegativeCacheTTL)
		}
		close(call.done)
		c.mu.Unlock()
	}()

	info = fetch(ctx, ip)
	return info, true
}

func (s *Server) lookupIPGeo(ctx context.Context, ip string, timeout time.Duration) collector.GeoInfo {
	if s.geoLookupFn != nil {
		return s.geoLookupFn(ctx, ip, timeout)
	}
	return collector.LookupIPGeo(ctx, ip, timeout)
}

func (s *Server) startGeoEnrichWorkers() {
	if s.geoQueue == nil {
		return
	}
	workers := s.geoWorkers
	if workers <= 0 {
		workers = defaultGeoEnrichWorkers
	}
	for i := 0; i < workers; i++ {
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			for {
				select {
				case <-s.stopCh:
					return
				case job := <-s.geoQueue:
					select {
					case <-s.stopCh:
						return
					default:
					}
					ctx, cancel := context.WithTimeout(s.baseContext(), 6*time.Second)
					s.enrichSingleNodeGeo(ctx, job.nodeID, job.ip)
					cancel()
				}
			}
		}()
	}
}

// enrichNodeGeoAsync queues precise IP geolocation resolution for a node on the
// bounded background worker pool when it has a public IPv4/IPv6 but is missing coordinates.
func (s *Server) enrichNodeGeoAsync(nodeID, ipv4, ipv6 string) {
	if s.demoMode || nodeID == "" || s.geoQueue == nil {
		return
	}
	targetIP := strings.TrimSpace(ipv4)
	if targetIP == "" {
		targetIP = strings.TrimSpace(ipv6)
	}
	if targetIP == "" {
		return
	}
	select {
	case <-s.stopCh:
		return
	default:
	}
	select {
	case s.geoQueue <- geoEnrichJob{nodeID: nodeID, ip: targetIP}:
	case <-s.stopCh:
	default:
		// Queue is full; drop gracefully to keep agent reconnect handling non-blocking and bounded.
	}
}

func (s *Server) enrichAllMissingNodeGeos() {
	if s.demoMode {
		return
	}
	nodes, err := s.core.ListNodes()
	if err != nil {
		return
	}
	pacing := s.geoStartupPacing
	if pacing <= 0 {
		pacing = defaultGeoStartupPacing
	}
	for _, n := range nodes {
		select {
		case <-s.stopCh:
			return
		default:
		}
		if n.GeoLat != 0 || n.GeoLon != 0 {
			continue
		}
		ip := strings.TrimSpace(n.IPv4)
		if ip == "" {
			ip = strings.TrimSpace(n.IPv6)
		}
		if ip == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(s.baseContext(), 5*time.Second)
		s.enrichSingleNodeGeo(ctx, n.ID, ip)
		cancel()
		// Gentle pacing to respect free GeoIP endpoint rate limits.
		timer := time.NewTimer(pacing)
		select {
		case <-s.stopCh:
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *Server) enrichSingleNodeGeo(ctx context.Context, nodeID, ip string) {
	if s.geoCache == nil {
		return
	}
	info, ok := s.geoCache.getOrLookup(ctx, ip, func(lookupCtx context.Context, target string) collector.GeoInfo {
		return s.lookupIPGeo(lookupCtx, target, 4*time.Second)
	})
	if !ok || (!info.HasCoords() && info.CountryCode == "" && info.City == "") {
		return
	}
	if err := s.core.UpdateNodeGeo(nodeID, info.CountryCode, info.City, info.Lat, info.Lon, info.ASN, info.ISP); err == nil {
		updated, getErr := s.core.GetNode(nodeID)
		if getErr == nil && updated != nil {
			s.hub.UpdateCachedNode(*updated)
		} else {
			s.hub.InvalidateNodesCache()
		}
		s.invalidateNodesResponseCache()
	}
}

func (s *Server) handleRefreshNodeGeo(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := r.PathValue("id")
	node, err := s.core.GetNode(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}
	targetIP := strings.TrimSpace(node.IPv4)
	if targetIP == "" {
		targetIP = strings.TrimSpace(node.IPv6)
	}
	if targetIP == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "节点缺少公网 IP，无法重新定位")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	info := s.lookupIPGeo(ctx, targetIP, 5*time.Second)
	if !info.HasCoords() && info.CountryCode == "" && info.City == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "GeoIP 查询失败或该 IP 为内网地址，请手动填写城市与经纬度")
		return
	}
	if s.geoCache != nil {
		s.geoCache.set(targetIP, info, geoPositiveCacheTTL)
	}
	if err := s.core.ForceUpdateNodeGeo(id, info.CountryCode, info.City, info.Lat, info.Lon, info.ASN, info.ISP); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	updated, err := s.core.GetNode(id)
	if err == nil && updated != nil {
		s.hub.UpdateCachedNode(*updated)
	} else {
		s.hub.InvalidateNodesCache()
	}
	s.invalidateNodesResponseCache()
	s.recordAudit(actor, "node.geo_refresh", "node", id, fmt.Sprintf("重新定位节点 %s GeoIP (%s %s)", node.Name, info.CountryCode, info.City))

	if snap, err := s.hub.SnapshotNode(id, false, false, false); err == nil && snap != nil {
		writeOK(w, http.StatusOK, snap)
		return
	}
	if updated == nil {
		updated, err = s.core.GetNode(id)
		if err != nil || updated == nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "读取更新后的节点失败")
			return
		}
	}
	writeOK(w, http.StatusOK, updated)
}

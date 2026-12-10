package api

import (
	"context"
	"strings"
	"sync"
	"time"

	"beacon/internal/collector"
)

type geoCacheEntry struct {
	info      collector.GeoInfo
	expiresAt time.Time
}

type ipGeoCache struct {
	mu      sync.Mutex
	entries map[string]geoCacheEntry
}

func newIPGeoCache() *ipGeoCache {
	return &ipGeoCache{
		entries: make(map[string]geoCacheEntry),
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

// enrichNodeGeoAsync resolves precise IP geolocation for a node in the background
// when it has a public IPv4/IPv6 but is missing coordinates (e.g. older agents).
func (s *Server) enrichNodeGeoAsync(nodeID, ipv4, ipv6 string) {
	if s.demoMode || nodeID == "" {
		return
	}
	targetIP := strings.TrimSpace(ipv4)
	if targetIP == "" {
		targetIP = strings.TrimSpace(ipv6)
	}
	if targetIP == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		s.enrichSingleNodeGeo(ctx, nodeID, targetIP)
	}()
}

func (s *Server) enrichAllMissingNodeGeos() {
	if s.demoMode {
		return
	}
	nodes, err := s.core.ListNodes()
	if err != nil {
		return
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
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		s.enrichSingleNodeGeo(ctx, n.ID, ip)
		cancel()
		// Gentle pacing to respect free GeoIP endpoint rate limits.
		select {
		case <-s.stopCh:
			return
		case <-time.After(350 * time.Millisecond):
		}
	}
}

func (s *Server) enrichSingleNodeGeo(ctx context.Context, nodeID, ip string) {
	if s.geoCache == nil {
		return
	}
	now := time.Now()
	info, cached := s.geoCache.get(ip, now)
	if !cached {
		info = collector.LookupIPGeo(ctx, ip, 4*time.Second)
		if info.HasCoords() || info.CountryCode != "" || info.City != "" {
			s.geoCache.set(ip, info, 24*time.Hour)
		} else {
			// Negative cache for 15 minutes to avoid spamming private/unresolvable IPs.
			s.geoCache.set(ip, collector.GeoInfo{}, 15*time.Minute)
			return
		}
	}
	if !info.HasCoords() && info.CountryCode == "" && info.City == "" {
		return
	}
	if err := s.core.UpdateNodeGeo(nodeID, info.CountryCode, info.City, info.Lat, info.Lon, info.ASN, info.ISP); err == nil {
		s.hub.InvalidateNodesCache()
	}
}

package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

func promEscapeLabel(v string) string {
	v = strings.ReplaceAll(v, `\`, `\\`)
	v = strings.ReplaceAll(v, `"`, `\"`)
	v = strings.ReplaceAll(v, "\n", `\n`)
	return v
}

// handlePrometheusMetrics exports node telemetry and active alert counts in Prometheus text exposition format.
func (s *Server) handlePrometheusMetrics(w http.ResponseWriter, r *http.Request) {
	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	events, _ := s.core.ListAlertEvents(200)
	firingCount := 0
	for _, ev := range events {
		if ev.Status == "firing" {
			firingCount++
		}
	}

	var b strings.Builder
	b.WriteString("# HELP beacon_node_up Node online status (1 = online/grace/muted, 0 = offline)\n")
	b.WriteString("# TYPE beacon_node_up gauge\n")
	for _, n := range nodes {
		up := 0
		if n.Status == "online" || n.Status == "grace" || n.Status == "muted" {
			up = 1
		}
		fmt.Fprintf(&b, "beacon_node_up{id=%q,name=%q,group=%q,region=%q} %d\n",
			promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group), promEscapeLabel(n.Region), up)
	}

	b.WriteString("# HELP beacon_node_cpu_percent Current CPU utilization percentage\n")
	b.WriteString("# TYPE beacon_node_cpu_percent gauge\n")
	for _, n := range nodes {
		fmt.Fprintf(&b, "beacon_node_cpu_percent{id=%q,name=%q,group=%q} %.2f\n",
			promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group), n.Live.CPU)
	}

	b.WriteString("# HELP beacon_node_memory_used_bytes Current RAM used in bytes\n")
	b.WriteString("# TYPE beacon_node_memory_used_bytes gauge\n")
	b.WriteString("# HELP beacon_node_memory_total_bytes Total RAM in bytes\n")
	b.WriteString("# TYPE beacon_node_memory_total_bytes gauge\n")
	for _, n := range nodes {
		labels := fmt.Sprintf("id=%q,name=%q,group=%q", promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group))
		fmt.Fprintf(&b, "beacon_node_memory_used_bytes{%s} %d\n", labels, n.Live.RAMUsed)
		fmt.Fprintf(&b, "beacon_node_memory_total_bytes{%s} %d\n", labels, n.MemTotal)
	}

	b.WriteString("# HELP beacon_node_disk_used_bytes Current disk used in bytes\n")
	b.WriteString("# TYPE beacon_node_disk_used_bytes gauge\n")
	b.WriteString("# HELP beacon_node_disk_total_bytes Total disk capacity in bytes\n")
	b.WriteString("# TYPE beacon_node_disk_total_bytes gauge\n")
	for _, n := range nodes {
		labels := fmt.Sprintf("id=%q,name=%q,group=%q", promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group))
		fmt.Fprintf(&b, "beacon_node_disk_used_bytes{%s} %d\n", labels, n.Live.DiskUsed)
		fmt.Fprintf(&b, "beacon_node_disk_total_bytes{%s} %d\n", labels, n.DiskTotal)
	}

	b.WriteString("# HELP beacon_node_net_in_bps Current inbound network throughput in bytes/sec\n")
	b.WriteString("# TYPE beacon_node_net_in_bps gauge\n")
	b.WriteString("# HELP beacon_node_net_out_bps Current outbound network throughput in bytes/sec\n")
	b.WriteString("# TYPE beacon_node_net_out_bps gauge\n")
	for _, n := range nodes {
		labels := fmt.Sprintf("id=%q,name=%q,group=%q", promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group))
		fmt.Fprintf(&b, "beacon_node_net_in_bps{%s} %d\n", labels, n.Live.NetInBps)
		fmt.Fprintf(&b, "beacon_node_net_out_bps{%s} %d\n", labels, n.Live.NetOutBps)
	}

	b.WriteString("# HELP beacon_node_traffic_quota_used_bytes Traffic used in current billing cycle\n")
	b.WriteString("# TYPE beacon_node_traffic_quota_used_bytes gauge\n")
	b.WriteString("# HELP beacon_node_traffic_quota_limit_bytes Traffic limit in bytes (0 = unlimited)\n")
	b.WriteString("# TYPE beacon_node_traffic_quota_limit_bytes gauge\n")
	for _, n := range nodes {
		labels := fmt.Sprintf("id=%q,name=%q,group=%q", promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group))
		fmt.Fprintf(&b, "beacon_node_traffic_quota_used_bytes{%s} %d\n", labels, n.QuotaUsed)
		fmt.Fprintf(&b, "beacon_node_traffic_quota_limit_bytes{%s} %d\n", labels, n.TrafficLimit)
	}

	b.WriteString("# HELP beacon_node_uptime_seconds Node uptime in seconds\n")
	b.WriteString("# TYPE beacon_node_uptime_seconds gauge\n")
	for _, n := range nodes {
		fmt.Fprintf(&b, "beacon_node_uptime_seconds{id=%q,name=%q,group=%q} %d\n",
			promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group), n.Live.Uptime)
	}

	b.WriteString("# HELP beacon_node_tcp_conns Current active (ESTABLISHED) TCP connections inside node network namespace\n")
	b.WriteString("# TYPE beacon_node_tcp_conns gauge\n")
	b.WriteString("# HELP beacon_node_udp_conns Current active UDP connections inside node network namespace\n")
	b.WriteString("# TYPE beacon_node_udp_conns gauge\n")
	for _, n := range nodes {
		labels := fmt.Sprintf("id=%q,name=%q,group=%q", promEscapeLabel(n.ID), promEscapeLabel(n.Name), promEscapeLabel(n.Group))
		tcpVal := n.Live.TCPConns
		udpVal := n.Live.UDPConns
		if n.Live.NetConns != nil {
			tcpVal = n.Live.NetConns.TCPEstablished
			udpVal = n.Live.NetConns.UDPActive
		}
		fmt.Fprintf(&b, "beacon_node_tcp_conns{%s} %d\n", labels, tcpVal)
		fmt.Fprintf(&b, "beacon_node_udp_conns{%s} %d\n", labels, udpVal)
		if n.Live.NetConns != nil {
			fmt.Fprintf(&b, "beacon_node_tcp_total{%s} %d\n", labels, n.Live.NetConns.TCPTotal)
			fmt.Fprintf(&b, "beacon_node_tcp_time_wait{%s} %d\n", labels, n.Live.NetConns.TCPTimeWait)
			if n.Live.NetConns.ConntrackMax > 0 {
				fmt.Fprintf(&b, "beacon_node_conntrack_used{%s} %d\n", labels, n.Live.NetConns.ConntrackUsed)
				fmt.Fprintf(&b, "beacon_node_conntrack_max{%s} %d\n", labels, n.Live.NetConns.ConntrackMax)
			}
		}
	}

	b.WriteString("# HELP beacon_alerts_firing_total Total number of currently firing alerts\n")
	b.WriteString("# TYPE beacon_alerts_firing_total gauge\n")
	fmt.Fprintf(&b, "beacon_alerts_firing_total %d\n", firingCount)

	agentsOnline, wsStreams := s.hub.Stats()
	b.WriteString("# HELP beacon_server_agents_online Number of currently connected online agents\n")
	b.WriteString("# TYPE beacon_server_agents_online gauge\n")
	fmt.Fprintf(&b, "beacon_server_agents_online %d\n", agentsOnline)

	b.WriteString("# HELP beacon_server_ws_streams Number of active browser WebSocket stream subscribers\n")
	b.WriteString("# TYPE beacon_server_ws_streams gauge\n")
	fmt.Fprintf(&b, "beacon_server_ws_streams %d\n", wsStreams)

	b.WriteString("# HELP beacon_server_ts_buffer_len Pending time-series metric and probe points in memory buffer\n")
	b.WriteString("# TYPE beacon_server_ts_buffer_len gauge\n")
	fmt.Fprintf(&b, "beacon_server_ts_buffer_len %d\n", s.ts.BufferLen())

	b.WriteString("# HELP beacon_server_db_bytes On-disk size of SQLite databases (including WAL/SHM)\n")
	b.WriteString("# TYPE beacon_server_db_bytes gauge\n")
	fmt.Fprintf(&b, "beacon_server_db_bytes{db=\"core\"} %d\n", s.core.DBSizeBytes())
	fmt.Fprintf(&b, "beacon_server_db_bytes{db=\"ts\"} %d\n", s.ts.DBSizeBytes())

	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(b.String()))
}

type sseStreamEntry struct {
	sessionHash string
	tokenID     string
	done        chan struct{}
	closeOnce   sync.Once
}

func (e *sseStreamEntry) close() {
	if e == nil {
		return
	}
	e.closeOnce.Do(func() {
		close(e.done)
	})
}

type sseStreamRegistry struct {
	mu      sync.Mutex
	entries map[*sseStreamEntry]struct{}
}

func newSSEStreamRegistry() *sseStreamRegistry {
	return &sseStreamRegistry{
		entries: make(map[*sseStreamEntry]struct{}),
	}
}

func (r *sseStreamRegistry) register(sessionHash, tokenID string) *sseStreamEntry {
	if r == nil {
		return nil
	}
	e := &sseStreamEntry{
		sessionHash: sessionHash,
		tokenID:     tokenID,
		done:        make(chan struct{}),
	}
	r.mu.Lock()
	r.entries[e] = struct{}{}
	r.mu.Unlock()
	return e
}

func (r *sseStreamRegistry) unregister(e *sseStreamEntry) {
	if r == nil || e == nil {
		return
	}
	r.mu.Lock()
	delete(r.entries, e)
	r.mu.Unlock()
	e.close()
}

func (r *sseStreamRegistry) disconnectBySession(sessionHash string) {
	if r == nil || sessionHash == "" {
		return
	}
	r.mu.Lock()
	var toClose []*sseStreamEntry
	for e := range r.entries {
		if e.sessionHash == sessionHash {
			toClose = append(toClose, e)
			delete(r.entries, e)
		}
	}
	r.mu.Unlock()
	for _, e := range toClose {
		e.close()
	}
}

func (r *sseStreamRegistry) disconnectOtherSessions(keepSessionHash string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	var toClose []*sseStreamEntry
	for e := range r.entries {
		if e.sessionHash != "" && (keepSessionHash == "" || e.sessionHash != keepSessionHash) {
			toClose = append(toClose, e)
			delete(r.entries, e)
		}
	}
	r.mu.Unlock()
	for _, e := range toClose {
		e.close()
	}
}

func (r *sseStreamRegistry) disconnectByToken(tokenID string) {
	if r == nil || tokenID == "" {
		return
	}
	r.mu.Lock()
	var toClose []*sseStreamEntry
	for e := range r.entries {
		if e.tokenID == tokenID {
			toClose = append(toClose, e)
			delete(r.entries, e)
		}
	}
	r.mu.Unlock()
	for _, e := range toClose {
		e.close()
	}
}

// handleStreamSSE provides a Server-Sent Events fallback stream for live node snapshots.
func (s *Server) handleStreamSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "streaming unsupported")
		return
	}

	_, sessionHash, authed := s.currentActorSession(r)
	tokenID, hasToken := s.validBearerTokenIDWithScope(r, scopeNodesRead)
	applyMask := !authed && !hasToken
	if applyMask {
		ip := s.clientIP(r)
		if ok, msg := s.wsTracker.acquire(ip); !ok {
			writeErr(w, http.StatusTooManyRequests, protocol.ErrTooManyRequests, msg)
			return
		}
		defer s.wsTracker.release(ip)
	}

	var revokedCh <-chan struct{}
	regSessionHash := ""
	if authed && !s.demoMode {
		regSessionHash = sessionHash
	}
	if regSessionHash != "" || tokenID != "" {
		entry := s.sseStreams.register(regSessionHash, tokenID)
		if entry != nil {
			defer s.sseStreams.unregister(entry)
			revokedCh = entry.done
		}
	}

	site, _ := s.core.GetSettings()
	interval := time.Duration(site.ReportIntervalMs) * time.Millisecond
	if interval < time.Second {
		interval = 2 * time.Second
	} else if interval > 10*time.Second {
		interval = 10 * time.Second
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	sendSnapshot := func() bool {
		curSite, _ := s.core.GetSettings()
		nodes, err := s.hub.SnapshotNodes(applyMask, curSite.MaskIPOnPublic, curSite.MaskBillingOnPublic, curSite.MaskConnsOnPublic)
		if err != nil {
			return false
		}
		payload, err := json.Marshal(map[string]any{
			"type":  "snapshot",
			"ts":    time.Now().Unix(),
			"nodes": nodes,
		})
		if err != nil {
			return false
		}
		_, err = fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", payload)
		if err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if !sendSnapshot() {
		return
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.stopCh:
			return
		case <-revokedCh:
			return
		case <-ticker.C:
			if revokedCh != nil {
				select {
				case <-revokedCh:
					return
				default:
				}
			}
			if hasToken && !authed && !s.hasValidBearerScope(r, scopeNodesRead) {
				return
			}
			if !sendSnapshot() {
				return
			}
		}
	}
}

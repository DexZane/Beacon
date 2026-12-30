package api

import (
	"bytes"
	"net/http"
	"strconv"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const maxPromBufPoolCap = 4 << 20 // 4 MiB

var promBufPool = sync.Pool{
	New: func() any {
		return new(bytes.Buffer)
	},
}

func appendPromEscapedLabel(dst []byte, v string) []byte {
	start := 0
	for i := 0; i < len(v); i++ {
		var esc string
		switch v[i] {
		case '\\':
			esc = `\\`
		case '"':
			esc = `\"`
		case '\n':
			esc = `\n`
		default:
			continue
		}
		dst = append(dst, v[start:i]...)
		dst = append(dst, esc...)
		start = i + 1
	}
	return append(dst, v[start:]...)
}

func writePromEscapedLabel(buf *bytes.Buffer, v string) {
	start := 0
	for i := 0; i < len(v); i++ {
		var esc string
		switch v[i] {
		case '\\':
			esc = `\\`
		case '"':
			esc = `\"`
		case '\n':
			esc = `\n`
		default:
			continue
		}
		buf.WriteString(v[start:i])
		buf.WriteString(esc)
		start = i + 1
	}
	buf.WriteString(v[start:])
}

type promLabelSpan struct {
	start int
	end   int
}

func writePromIntMetric(buf *bytes.Buffer, name string, labels []byte, val int64, numBuf []byte) {
	buf.WriteString(name)
	buf.WriteByte('{')
	buf.Write(labels)
	buf.WriteString("} ")
	buf.Write(strconv.AppendInt(numBuf[:0], val, 10))
	buf.WriteByte('\n')
}

func writePromScalarIntMetric(buf *bytes.Buffer, prefix string, val int64, numBuf []byte) {
	buf.WriteString(prefix)
	buf.Write(strconv.AppendInt(numBuf[:0], val, 10))
	buf.WriteByte('\n')
}

// handlePrometheusMetrics exports node telemetry and active alert counts in Prometheus text exposition format.
func (s *Server) handlePrometheusMetrics(w http.ResponseWriter, r *http.Request) {
	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	firingCount, _ := s.core.CountFiringAlertEvents()

	var labelBuf []byte
	var spans []promLabelSpan
	if len(nodes) > 0 {
		labelBuf = make([]byte, 0, len(nodes)*96)
		spans = make([]promLabelSpan, len(nodes))
		for i, n := range nodes {
			start := len(labelBuf)
			labelBuf = append(labelBuf, `id="`...)
			labelBuf = appendPromEscapedLabel(labelBuf, n.ID)
			labelBuf = append(labelBuf, `",name="`...)
			labelBuf = appendPromEscapedLabel(labelBuf, n.Name)
			labelBuf = append(labelBuf, `",group="`...)
			labelBuf = appendPromEscapedLabel(labelBuf, n.Group)
			labelBuf = append(labelBuf, '"')
			spans[i] = promLabelSpan{start: start, end: len(labelBuf)}
		}
	}

	buf := promBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	estSize := 1024 + len(nodes)*1800
	if buf.Cap() < estSize {
		buf.Grow(estSize)
	}
	defer func() {
		if buf.Cap() <= maxPromBufPoolCap {
			buf.Reset()
			promBufPool.Put(buf)
		}
	}()

	var numBuf [64]byte

	buf.WriteString("# HELP beacon_node_up Node online status (1 = online/grace/muted, 0 = offline)\n")
	buf.WriteString("# TYPE beacon_node_up gauge\n")
	for i, n := range nodes {
		buf.WriteString("beacon_node_up{")
		buf.Write(labelBuf[spans[i].start:spans[i].end])
		buf.WriteString(`,region="`)
		writePromEscapedLabel(buf, n.Region)
		buf.WriteString(`"} `)
		if n.Status == "online" || n.Status == "grace" || n.Status == "muted" {
			buf.WriteByte('1')
		} else {
			buf.WriteByte('0')
		}
		buf.WriteByte('\n')
	}

	buf.WriteString("# HELP beacon_node_cpu_percent Current CPU utilization percentage\n")
	buf.WriteString("# TYPE beacon_node_cpu_percent gauge\n")
	for i, n := range nodes {
		buf.WriteString("beacon_node_cpu_percent{")
		buf.Write(labelBuf[spans[i].start:spans[i].end])
		buf.WriteString("} ")
		buf.Write(strconv.AppendFloat(numBuf[:0], n.Live.CPU, 'f', 2, 64))
		buf.WriteByte('\n')
	}

	buf.WriteString("# HELP beacon_node_memory_used_bytes Current RAM used in bytes\n")
	buf.WriteString("# TYPE beacon_node_memory_used_bytes gauge\n")
	buf.WriteString("# HELP beacon_node_memory_total_bytes Total RAM in bytes\n")
	buf.WriteString("# TYPE beacon_node_memory_total_bytes gauge\n")
	for i, n := range nodes {
		labels := labelBuf[spans[i].start:spans[i].end]
		writePromIntMetric(buf, "beacon_node_memory_used_bytes", labels, n.Live.RAMUsed, numBuf[:0])
		writePromIntMetric(buf, "beacon_node_memory_total_bytes", labels, n.MemTotal, numBuf[:0])
	}

	buf.WriteString("# HELP beacon_node_disk_used_bytes Current disk used in bytes\n")
	buf.WriteString("# TYPE beacon_node_disk_used_bytes gauge\n")
	buf.WriteString("# HELP beacon_node_disk_total_bytes Total disk capacity in bytes\n")
	buf.WriteString("# TYPE beacon_node_disk_total_bytes gauge\n")
	for i, n := range nodes {
		labels := labelBuf[spans[i].start:spans[i].end]
		writePromIntMetric(buf, "beacon_node_disk_used_bytes", labels, n.Live.DiskUsed, numBuf[:0])
		writePromIntMetric(buf, "beacon_node_disk_total_bytes", labels, n.DiskTotal, numBuf[:0])
	}

	buf.WriteString("# HELP beacon_node_net_in_bps Current inbound network throughput in bytes/sec\n")
	buf.WriteString("# TYPE beacon_node_net_in_bps gauge\n")
	buf.WriteString("# HELP beacon_node_net_out_bps Current outbound network throughput in bytes/sec\n")
	buf.WriteString("# TYPE beacon_node_net_out_bps gauge\n")
	for i, n := range nodes {
		labels := labelBuf[spans[i].start:spans[i].end]
		writePromIntMetric(buf, "beacon_node_net_in_bps", labels, n.Live.NetInBps, numBuf[:0])
		writePromIntMetric(buf, "beacon_node_net_out_bps", labels, n.Live.NetOutBps, numBuf[:0])
	}

	buf.WriteString("# HELP beacon_node_traffic_quota_used_bytes Traffic used in current billing cycle\n")
	buf.WriteString("# TYPE beacon_node_traffic_quota_used_bytes gauge\n")
	buf.WriteString("# HELP beacon_node_traffic_quota_limit_bytes Traffic limit in bytes (0 = unlimited)\n")
	buf.WriteString("# TYPE beacon_node_traffic_quota_limit_bytes gauge\n")
	for i, n := range nodes {
		labels := labelBuf[spans[i].start:spans[i].end]
		writePromIntMetric(buf, "beacon_node_traffic_quota_used_bytes", labels, n.QuotaUsed, numBuf[:0])
		writePromIntMetric(buf, "beacon_node_traffic_quota_limit_bytes", labels, n.TrafficLimit, numBuf[:0])
	}

	buf.WriteString("# HELP beacon_node_uptime_seconds Node uptime in seconds\n")
	buf.WriteString("# TYPE beacon_node_uptime_seconds gauge\n")
	for i, n := range nodes {
		writePromIntMetric(buf, "beacon_node_uptime_seconds", labelBuf[spans[i].start:spans[i].end], n.Live.Uptime, numBuf[:0])
	}

	buf.WriteString("# HELP beacon_node_tcp_conns Current active (ESTABLISHED) TCP connections inside node network namespace\n")
	buf.WriteString("# TYPE beacon_node_tcp_conns gauge\n")
	buf.WriteString("# HELP beacon_node_udp_conns Current active UDP connections inside node network namespace\n")
	buf.WriteString("# TYPE beacon_node_udp_conns gauge\n")
	for i, n := range nodes {
		labels := labelBuf[spans[i].start:spans[i].end]
		tcpVal := n.Live.TCPConns
		udpVal := n.Live.UDPConns
		if n.Live.NetConns != nil {
			tcpVal = n.Live.NetConns.TCPEstablished
			udpVal = n.Live.NetConns.UDPActive
		}
		writePromIntMetric(buf, "beacon_node_tcp_conns", labels, int64(tcpVal), numBuf[:0])
		writePromIntMetric(buf, "beacon_node_udp_conns", labels, int64(udpVal), numBuf[:0])
		if n.Live.NetConns != nil {
			writePromIntMetric(buf, "beacon_node_tcp_total", labels, int64(n.Live.NetConns.TCPTotal), numBuf[:0])
			writePromIntMetric(buf, "beacon_node_tcp_time_wait", labels, int64(n.Live.NetConns.TCPTimeWait), numBuf[:0])
			if n.Live.NetConns.ConntrackMax > 0 {
				writePromIntMetric(buf, "beacon_node_conntrack_used", labels, int64(n.Live.NetConns.ConntrackUsed), numBuf[:0])
				writePromIntMetric(buf, "beacon_node_conntrack_max", labels, int64(n.Live.NetConns.ConntrackMax), numBuf[:0])
			}
		}
	}

	buf.WriteString("# HELP beacon_alerts_firing_total Total number of currently firing alerts\n")
	buf.WriteString("# TYPE beacon_alerts_firing_total gauge\n")
	writePromScalarIntMetric(buf, "beacon_alerts_firing_total ", int64(firingCount), numBuf[:0])

	agentsOnline, wsStreams := s.hub.Stats()
	buf.WriteString("# HELP beacon_server_agents_online Number of currently connected online agents\n")
	buf.WriteString("# TYPE beacon_server_agents_online gauge\n")
	writePromScalarIntMetric(buf, "beacon_server_agents_online ", int64(agentsOnline), numBuf[:0])

	buf.WriteString("# HELP beacon_server_ws_streams Number of active browser WebSocket stream subscribers\n")
	buf.WriteString("# TYPE beacon_server_ws_streams gauge\n")
	writePromScalarIntMetric(buf, "beacon_server_ws_streams ", int64(wsStreams), numBuf[:0])

	buf.WriteString("# HELP beacon_server_ts_buffer_len Pending time-series metric and probe points in memory buffer\n")
	buf.WriteString("# TYPE beacon_server_ts_buffer_len gauge\n")
	writePromScalarIntMetric(buf, "beacon_server_ts_buffer_len ", int64(s.ts.BufferLen()), numBuf[:0])

	buf.WriteString("# HELP beacon_server_db_bytes On-disk size of SQLite databases (including WAL/SHM)\n")
	buf.WriteString("# TYPE beacon_server_db_bytes gauge\n")
	writePromScalarIntMetric(buf, `beacon_server_db_bytes{db="core"} `, s.core.DBSizeBytes(), numBuf[:0])
	writePromScalarIntMetric(buf, `beacon_server_db_bytes{db="ts"} `, s.ts.DBSizeBytes(), numBuf[:0])

	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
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
	tokenID, tokenExpiresAt, hasToken := s.validBearerTokenIDWithScope(r, scopeNodesRead)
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

	var expiryCh <-chan time.Time
	if hasToken && !authed && tokenExpiresAt > 0 {
		until := time.Until(time.Unix(tokenExpiresAt+1, 0))
		if until <= 0 {
			return
		}
		expiryTimer := time.NewTimer(until)
		defer expiryTimer.Stop()
		expiryCh = expiryTimer.C
	}

	sub, initialFrame, err := s.hub.RegisterSSESubscriber(!applyMask)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "snapshot unavailable")
		return
	}
	defer s.hub.UnregisterSSESubscriber(sub)

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	if _, err := w.Write(initialFrame); err != nil {
		return
	}
	flusher.Flush()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.stopCh:
			return
		case <-revokedCh:
			return
		case <-expiryCh:
			return
		case <-sub.Done():
			return
		case frame := <-sub.C():
			if revokedCh != nil {
				select {
				case <-revokedCh:
					return
				default:
				}
			}
			if hasToken && !authed && tokenExpiresAt > 0 && time.Now().Unix() > tokenExpiresAt {
				return
			}
			if _, err := w.Write(frame); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

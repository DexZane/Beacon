package hub

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/alert"
	"beacon/internal/hooks"
	"beacon/internal/matcher"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	"beacon/internal/traffic"
)

var ErrAgentOffline = errors.New("agent is offline")

type agentConn struct {
	nodeID string
	conn   *websocket.Conn
	mu     sync.Mutex
}

func (a *agentConn) sendJSON(v any) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	_ = a.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return a.conn.WriteJSON(v)
}

const streamClientQueueCap = 4

type StreamClient struct {
	conn        *websocket.Conn
	authed      bool
	sessionHash string
	send        chan []byte
	done        chan struct{}
	closeOnce   sync.Once
	writeMu     sync.Mutex
}

func (c *StreamClient) closeDone() {
	c.closeOnce.Do(func() {
		close(c.done)
	})
}

// enqueue delivers a payload asynchronously without blocking the hub scheduler loop.
// When dropOldest is true (used for periodic snapshots), a stale queued frame is evicted to make room.
func (c *StreamClient) enqueue(data []byte, dropOldest bool) bool {
	select {
	case <-c.done:
		return false
	default:
	}
	select {
	case c.send <- data:
		return true
	default:
	}
	if dropOldest {
		select {
		case <-c.send:
		default:
		}
		select {
		case c.send <- data:
			return true
		case <-c.done:
			return false
		default:
			return false
		}
	}
	return false
}

func (c *StreamClient) writePump(onClose func(*StreamClient)) {
	defer func() {
		if onClose != nil {
			onClose(c)
		}
		if c.conn != nil {
			_ = c.conn.Close()
		}
	}()
	for {
		select {
		case <-c.done:
			return
		case data := <-c.send:
			if c.conn == nil {
				continue
			}
			c.writeMu.Lock()
			_ = c.conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
			err := c.conn.WriteMessage(websocket.TextMessage, data)
			c.writeMu.Unlock()
			if err != nil {
				return
			}
		}
	}
}

type hotNode struct {
	live          protocol.LiveSnapshot
	syncedVersion int
	lastSeenAt    int64
}

type Hub struct {
	core   *core.Store
	ts     *ts.Store
	alerts *alert.Engine
	hooks  *hooks.Dispatcher

	mu                sync.RWMutex
	hot               map[string]*hotNode
	ledgers           map[string]traffic.Ledger
	dirtySync         map[string]struct{}
	dirtyLedgers      map[string]struct{}
	agents            map[string]*agentConn
	streams           map[*StreamClient]struct{}
	prevStatus        map[string]string
	prevQuotaExceeded map[string]bool
	pendingDiag       map[string]chan protocol.AgentDiagResult
	pendingOps        map[string]chan protocol.AgentOpsResult
	ptySessions       map[string]chan protocol.AgentPTYMessage
	certDays          map[ts.NodeTaskKey]int

	cacheMu        sync.RWMutex
	nodesCache     []protocol.NodeItem
	nodeByID       map[string]protocol.NodeItem
	nodesLoaded    bool
	settingsCache  protocol.SiteSettings
	settingsLoaded bool

	stopCh chan struct{}
	wg     sync.WaitGroup
}

func New(c *core.Store, t *ts.Store) *Hub {
	ledgers, err := c.LoadTrafficLedgers()
	if err != nil || ledgers == nil {
		ledgers = make(map[string]traffic.Ledger)
	}
	h := &Hub{
		core:              c,
		ts:                t,
		hooks:             hooks.NewDispatcher(c),
		hot:               make(map[string]*hotNode),
		ledgers:           ledgers,
		dirtySync:         make(map[string]struct{}),
		dirtyLedgers:      make(map[string]struct{}),
		agents:            make(map[string]*agentConn),
		streams:           make(map[*StreamClient]struct{}),
		prevStatus:        make(map[string]string),
		prevQuotaExceeded: make(map[string]bool),
		pendingDiag:       make(map[string]chan protocol.AgentDiagResult),
		pendingOps:        make(map[string]chan protocol.AgentOpsResult),
		ptySessions:       make(map[string]chan protocol.AgentPTYMessage),
		certDays:          make(map[ts.NodeTaskKey]int),
		nodeByID:          make(map[string]protocol.NodeItem),
		stopCh:            make(chan struct{}),
	}
	h.alerts = alert.NewEngine(c, func(ev protocol.AlertEvent) {
		h.BroadcastAlert(ev)
		if h.hooks != nil {
			if ev.Status == "firing" {
				h.hooks.Emit(hooks.EventAlertFiring, ev)
			} else if ev.Status == "resolved" {
				h.hooks.Emit(hooks.EventAlertResolved, ev)
			}
		}
	})
	h.startLoop()
	return h
}

func (h *Hub) Alerts() *alert.Engine {
	return h.alerts
}

func (h *Hub) Hooks() *hooks.Dispatcher {
	return h.hooks
}

func (h *Hub) Close() {
	close(h.stopCh)
	h.wg.Wait()
	_ = h.FlushDirty()
	if h.hooks != nil {
		h.hooks.Close()
	}
}

// InvalidateNodesCache clears the cached node metadata so subsequent reads reload from core.db.
func (h *Hub) InvalidateNodesCache() {
	h.cacheMu.Lock()
	h.nodesLoaded = false
	h.nodesCache = nil
	h.nodeByID = make(map[string]protocol.NodeItem)
	h.cacheMu.Unlock()
}

// InvalidateSettingsCache clears the cached site settings.
func (h *Hub) InvalidateSettingsCache() {
	h.cacheMu.Lock()
	h.settingsLoaded = false
	h.cacheMu.Unlock()
}

func (h *Hub) getNodesCached() ([]protocol.NodeItem, error) {
	h.cacheMu.RLock()
	if h.nodesLoaded {
		cp := make([]protocol.NodeItem, len(h.nodesCache))
		copy(cp, h.nodesCache)
		h.cacheMu.RUnlock()
		return cp, nil
	}
	h.cacheMu.RUnlock()

	nodes, err := h.core.ListNodes()
	if err != nil {
		return nil, err
	}
	byID := make(map[string]protocol.NodeItem, len(nodes))
	for _, n := range nodes {
		byID[n.ID] = n
	}

	h.cacheMu.Lock()
	h.nodesCache = make([]protocol.NodeItem, len(nodes))
	copy(h.nodesCache, nodes)
	h.nodeByID = byID
	h.nodesLoaded = true
	h.cacheMu.Unlock()
	return nodes, nil
}

func (h *Hub) getNodeCached(nodeID string) (protocol.NodeItem, bool) {
	h.cacheMu.RLock()
	if h.nodesLoaded {
		n, ok := h.nodeByID[nodeID]
		h.cacheMu.RUnlock()
		return n, ok
	}
	h.cacheMu.RUnlock()

	if _, err := h.getNodesCached(); err != nil {
		return protocol.NodeItem{}, false
	}
	h.cacheMu.RLock()
	n, ok := h.nodeByID[nodeID]
	h.cacheMu.RUnlock()
	return n, ok
}

func (h *Hub) getSettingsCached() (protocol.SiteSettings, error) {
	return h.core.GetSettings()
}

// FlushDirty batch-persists dirty node sync versions, last_seen_at, and traffic ledgers into core.db.
func (h *Hub) FlushDirty() error {
	h.mu.Lock()
	if len(h.dirtySync) == 0 && len(h.dirtyLedgers) == 0 {
		h.mu.Unlock()
		return nil
	}
	syncs := make(map[string]core.NodeSyncState, len(h.dirtySync))
	for nid := range h.dirtySync {
		if hn, ok := h.hot[nid]; ok {
			syncs[nid] = core.NodeSyncState{
				SyncedVersion: hn.syncedVersion,
				LastSeenAt:    hn.lastSeenAt,
			}
		}
	}
	ledgers := make(map[string]traffic.Ledger, len(h.dirtyLedgers))
	for nid := range h.dirtyLedgers {
		if l, ok := h.ledgers[nid]; ok && l.Initialized {
			ledgers[nid] = l
		}
	}
	h.dirtySync = make(map[string]struct{})
	h.dirtyLedgers = make(map[string]struct{})
	h.mu.Unlock()

	if err := h.core.BatchFlushNodeStates(syncs, ledgers); err != nil {
		h.mu.Lock()
		for nid := range syncs {
			h.dirtySync[nid] = struct{}{}
		}
		for nid := range ledgers {
			h.dirtyLedgers[nid] = struct{}{}
		}
		h.mu.Unlock()
		return err
	}
	return nil
}

func (h *Hub) startLoop() {
	h.wg.Add(1)
	go func() {
		defer h.wg.Done()
		ticker := time.NewTicker(2 * time.Second)
		flushTicker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		defer flushTicker.Stop()
		for {
			select {
			case <-ticker.C:
				if initOK, err := h.core.IsInitialized(); err != nil || !initOK {
					continue
				}
				nodes, err := h.SnapshotNodes(false, false, false)
				if err != nil {
					continue
				}
				var probeStats map[string]ts.NodeProbeWindowStat
				var taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat
				if h.alerts.NeedsProbeStats() {
					probeStats, taskStats, _ = h.ts.QueryRecentProbeStats(time.Now().Unix() - 180)
				}
				h.alerts.EvaluateWithCerts(nodes, probeStats, taskStats, h.snapshotCertDays())
				h.emitNodeTransitions(nodes)
				h.broadcastSnapshot(nodes)
			case <-flushTicker.C:
				_ = h.FlushDirty()
			case <-h.stopCh:
				return
			}
		}
	}()
}

// RegisterAgent 注册在线 Agent 连接并立即下发一次 config.sync。
func (h *Hub) RegisterAgent(nodeID string, conn *websocket.Conn) {
	ac := &agentConn{nodeID: nodeID, conn: conn}
	h.mu.Lock()
	if old, exists := h.agents[nodeID]; exists && old.conn != conn {
		_ = old.conn.Close()
	}
	h.agents[nodeID] = ac
	if _, ok := h.hot[nodeID]; !ok {
		h.hot[nodeID] = &hotNode{lastSeenAt: time.Now().Unix()}
	} else {
		h.hot[nodeID].lastSeenAt = time.Now().Unix()
	}
	h.mu.Unlock()

	_ = h.PushConfigToNode(nodeID)
}

func (h *Hub) UnregisterAgent(nodeID string, conn *websocket.Conn) {
	h.mu.Lock()
	if cur, ok := h.agents[nodeID]; ok && cur.conn == conn {
		delete(h.agents, nodeID)
	}
	h.mu.Unlock()
}

func (h *Hub) EvictNode(nodeID string) {
	h.mu.Lock()
	if cur, ok := h.agents[nodeID]; ok {
		_ = cur.conn.Close()
		delete(h.agents, nodeID)
	}
	delete(h.hot, nodeID)
	delete(h.ledgers, nodeID)
	delete(h.dirtySync, nodeID)
	delete(h.dirtyLedgers, nodeID)
	delete(h.prevStatus, nodeID)
	delete(h.prevQuotaExceeded, nodeID)
	for k := range h.certDays {
		if k.NodeID == nodeID {
			delete(h.certDays, k)
		}
	}
	h.mu.Unlock()
	h.InvalidateNodesCache()
}

// CertDaysFor returns the latest reported SSL certificate days remaining for a (node, probe task) pair.
func (h *Hub) CertDaysFor(nodeID, taskID string) *int {
	h.mu.RLock()
	days, ok := h.certDays[ts.NodeTaskKey{NodeID: nodeID, TaskID: taskID}]
	h.mu.RUnlock()
	if !ok {
		return nil
	}
	v := days
	return &v
}

func (h *Hub) snapshotCertDays() map[ts.NodeTaskKey]int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if len(h.certDays) == 0 {
		return nil
	}
	cp := make(map[ts.NodeTaskKey]int, len(h.certDays))
	for k, v := range h.certDays {
		cp[k] = v
	}
	return cp
}

func (h *Hub) emitNodeTransitions(nodes []protocol.NodeItem) {
	if h.hooks == nil {
		return
	}
	type transition struct {
		event string
		data  any
	}
	var toEmit []transition

	h.mu.Lock()
	for _, n := range nodes {
		if prev, seen := h.prevStatus[n.ID]; seen && prev != "offline" && n.Status == "offline" {
			toEmit = append(toEmit, transition{
				event: hooks.EventNodeOffline,
				data: map[string]any{
					"node_id":      n.ID,
					"node_name":    n.Name,
					"group":        n.Group,
					"region":       n.Region,
					"last_seen_at": n.LastSeenAt,
					"status":       n.Status,
				},
			})
		}
		h.prevStatus[n.ID] = n.Status

		exceeded := n.TrafficLimit > 0 && n.QuotaPct >= 100
		if exceeded && !h.prevQuotaExceeded[n.ID] {
			toEmit = append(toEmit, transition{
				event: hooks.EventTrafficQuotaExceeded,
				data: map[string]any{
					"node_id":       n.ID,
					"node_name":     n.Name,
					"group":         n.Group,
					"quota_used":    n.QuotaUsed,
					"traffic_limit": n.TrafficLimit,
					"quota_pct":     n.QuotaPct,
				},
			})
		}
		h.prevQuotaExceeded[n.ID] = exceeded
	}
	h.mu.Unlock()

	for _, tr := range toEmit {
		h.hooks.Emit(tr.event, tr.data)
	}
}

// SendUpgrade sends an agent.upgrade WS command to an online agent.
func (h *Hub) SendUpgrade(nodeID string, msg protocol.AgentUpgradeMessage) error {
	h.mu.RLock()
	ac, ok := h.agents[nodeID]
	h.mu.RUnlock()
	if !ok {
		return ErrAgentOffline
	}
	msg.Type = "agent.upgrade"
	return ac.sendJSON(msg)
}

// RunNodeDiag dispatches an on-demand diagnostic command to an online agent and awaits its result.
func (h *Hub) RunNodeDiag(ctx context.Context, nodeID string, req protocol.AgentDiagRequest) (protocol.AgentDiagResult, error) {
	h.mu.Lock()
	ac, ok := h.agents[nodeID]
	if !ok {
		h.mu.Unlock()
		return protocol.AgentDiagResult{}, ErrAgentOffline
	}
	ch := make(chan protocol.AgentDiagResult, 1)
	h.pendingDiag[req.ID] = ch
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.pendingDiag, req.ID)
		h.mu.Unlock()
	}()

	req.Type = "diag.req"
	if err := ac.sendJSON(req); err != nil {
		return protocol.AgentDiagResult{}, err
	}

	select {
	case res := <-ch:
		return res, nil
	case <-ctx.Done():
		return protocol.AgentDiagResult{}, ctx.Err()
	}
}

// HandleDiagResult routes an agent's diag.res frame to its awaiting caller.
func (h *Hub) HandleDiagResult(res protocol.AgentDiagResult) {
	if res.ID == "" {
		return
	}
	h.mu.RLock()
	ch, ok := h.pendingDiag[res.ID]
	h.mu.RUnlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}

// RunNodeOps dispatches a whitelisted operational action to an online agent and awaits its result.
func (h *Hub) RunNodeOps(ctx context.Context, nodeID string, req protocol.AgentOpsRequest) (protocol.AgentOpsResult, error) {
	h.mu.Lock()
	ac, ok := h.agents[nodeID]
	if !ok {
		h.mu.Unlock()
		return protocol.AgentOpsResult{}, ErrAgentOffline
	}
	ch := make(chan protocol.AgentOpsResult, 1)
	h.pendingOps[req.ID] = ch
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.pendingOps, req.ID)
		h.mu.Unlock()
	}()

	req.Type = "ops.req"
	if err := ac.sendJSON(req); err != nil {
		return protocol.AgentOpsResult{}, err
	}

	select {
	case res := <-ch:
		return res, nil
	case <-ctx.Done():
		return protocol.AgentOpsResult{}, ctx.Err()
	}
}

// HandleOpsResult routes an agent's ops.res frame to its awaiting caller.
func (h *Hub) HandleOpsResult(res protocol.AgentOpsResult) {
	if res.ID == "" {
		return
	}
	h.mu.RLock()
	ch, ok := h.pendingOps[res.ID]
	h.mu.RUnlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}

// RegisterPTYSession allocates an output channel for a browser WebSSH terminal session.
func (h *Hub) RegisterPTYSession(sessionID string) chan protocol.AgentPTYMessage {
	ch := make(chan protocol.AgentPTYMessage, 64)
	h.mu.Lock()
	h.ptySessions[sessionID] = ch
	h.mu.Unlock()
	return ch
}

// UnregisterPTYSession removes and closes a browser WebSSH terminal session channel.
func (h *Hub) UnregisterPTYSession(sessionID string) {
	h.mu.Lock()
	ch, ok := h.ptySessions[sessionID]
	delete(h.ptySessions, sessionID)
	h.mu.Unlock()
	if ok {
		close(ch)
	}
}

// SendPTYToAgent forwards a PTY control or input frame to an online agent.
func (h *Hub) SendPTYToAgent(nodeID string, msg protocol.AgentPTYMessage) error {
	h.mu.RLock()
	ac, ok := h.agents[nodeID]
	h.mu.RUnlock()
	if !ok {
		return ErrAgentOffline
	}
	return ac.sendJSON(msg)
}

// HandlePTYMessage routes pty.out / pty.close frames from an agent to the active browser session.
func (h *Hub) HandlePTYMessage(msg protocol.AgentPTYMessage) {
	if msg.SessionID == "" {
		return
	}
	h.mu.RLock()
	ch, ok := h.ptySessions[msg.SessionID]
	if ok {
		select {
		case ch <- msg:
		default:
		}
	}
	h.mu.RUnlock()
}

// HandleTelemetry 处理 Agent 上报的遥测与探测结果，并在内存中推进月度流量账本（每 30s 批量落库）。
func (h *Hub) HandleTelemetry(nodeID string, rep protocol.TelemetryReport) {
	nowTime := time.Now()
	now := nowTime.Unix()
	if rep.Live.TS == 0 {
		rep.Live.TS = now
	}

	resetDay := 1
	if node, ok := h.getNodeCached(nodeID); ok && node.TrafficResetDay > 0 {
		resetDay = node.TrafficResetDay
	}

	h.mu.Lock()
	hn, ok := h.hot[nodeID]
	if !ok {
		hn = &hotNode{}
		h.hot[nodeID] = hn
	}
	hn.live = rep.Live
	hn.syncedVersion = rep.SyncedVersion
	hn.lastSeenAt = now
	h.dirtySync[nodeID] = struct{}{}

	prevLedger := h.ledgers[nodeID]
	nextLedger := traffic.AdvanceWithUptime(prevLedger, rep.Live.NetTotalIn, rep.Live.NetTotalOut, rep.Live.Uptime, resetDay, nowTime)
	h.ledgers[nodeID] = nextLedger
	h.dirtyLedgers[nodeID] = struct{}{}
	h.mu.Unlock()

	tcpConns := rep.Live.TCPConns
	udpConns := rep.Live.UDPConns
	if rep.Live.NetConns != nil {
		tcpConns = rep.Live.NetConns.TCPEstablished
		udpConns = rep.Live.NetConns.UDPActive
	}
	h.ts.EnqueueMetric(ts.MetricRow{
		NodeID:      nodeID,
		TS:          rep.Live.TS,
		CPU:         rep.Live.CPU,
		RAMUsed:     rep.Live.RAMUsed,
		DiskUsed:    rep.Live.DiskUsed,
		NetInBps:    rep.Live.NetInBps,
		NetOutBps:   rep.Live.NetOutBps,
		NetTotalIn:  rep.Live.NetTotalIn,
		NetTotalOut: rep.Live.NetTotalOut,
		Load1:       rep.Live.Load1,
		Uptime:      rep.Live.Uptime,
		TCPConns:    tcpConns,
		UDPConns:    udpConns,
	})

	var hasCertUpdates bool
	for _, pr := range rep.ProbeResults {
		tsVal := pr.TS
		if tsVal == 0 {
			tsVal = now
		}
		if pr.CertDaysLeft != nil {
			hasCertUpdates = true
		}
		h.ts.EnqueueProbe(ts.ProbeRow{
			NodeID:    nodeID,
			TaskID:    pr.TaskID,
			TS:        tsVal,
			LatencyMs: pr.LatencyMs,
		})
	}
	if hasCertUpdates {
		h.mu.Lock()
		for _, pr := range rep.ProbeResults {
			if pr.CertDaysLeft != nil {
				h.certDays[ts.NodeTaskKey{NodeID: nodeID, TaskID: pr.TaskID}] = *pr.CertDaysLeft
			}
		}
		h.mu.Unlock()
	}
}

// CalibrateTraffic 手动校准节点当前计费周期的已用流量基线（单位：字节），用于对齐服务商面板已用流量。
func (h *Hub) CalibrateTraffic(nodeID string, usedBytes int64, limitType string, resetDay int) error {
	return h.CalibrateTrafficDirectional(nodeID, nil, nil, &usedBytes, limitType, resetDay)
}

// CalibrateTrafficDirectional 支持分别校准节点当前计费周期的入站/出站流量或按总计校准（基于 Offset 独立偏移）。
func (h *Hub) CalibrateTrafficDirectional(nodeID string, inUsed, outUsed, totalUsed *int64, limitType string, resetDay int) error {
	nowTime := time.Now()
	pk := traffic.PeriodKey(nowTime, resetDay)

	h.mu.Lock()
	prev := h.ledgers[nodeID]
	accIn := prev.AccIn
	accOut := prev.AccOut
	offsetIn := prev.OffsetIn
	offsetOut := prev.OffsetOut
	lastRawIn := prev.LastRawIn
	lastRawOut := prev.LastRawOut
	lastUptime := prev.LastUptime
	if !prev.Initialized || prev.PeriodKey != pk {
		accIn = 0
		accOut = 0
		offsetIn = 0
		offsetOut = 0
		if hn, ok := h.hot[nodeID]; ok {
			lastRawIn = hn.live.NetTotalIn
			lastRawOut = hn.live.NetTotalOut
			lastUptime = hn.live.Uptime
		} else {
			// Node is offline with no telemetry yet; defer baseline until first report.
			lastRawIn = -1
			lastRawOut = -1
			lastUptime = 0
		}
	}

	if inUsed != nil || outUsed != nil {
		if inUsed != nil {
			v := *inUsed
			if v < 0 {
				v = 0
			}
			offsetIn = v - accIn
		}
		if outUsed != nil {
			v := *outUsed
			if v < 0 {
				v = 0
			}
			offsetOut = v - accOut
		}
	} else if totalUsed != nil {
		v := *totalUsed
		if v < 0 {
			v = 0
		}
		switch limitType {
		case "up":
			offsetOut = v - accOut
		case "down":
			offsetIn = v - accIn
		case "max", "min":
			offsetIn = v - accIn
			offsetOut = v - accOut
		default: // "sum"
			curIn := accIn + offsetIn
			curOut := accOut + offsetOut
			if curIn < 0 {
				curIn = 0
			}
			if curOut < 0 {
				curOut = 0
			}
			var targetIn, targetOut int64
			if curIn+curOut > 0 {
				targetIn = int64(float64(v) * (float64(curIn) / float64(curIn+curOut)))
				targetOut = v - targetIn
			} else {
				targetIn = v / 2
				targetOut = v - targetIn
			}
			offsetIn = targetIn - accIn
			offsetOut = targetOut - accOut
		}
	}

	next := traffic.Ledger{
		PeriodKey:   pk,
		AccIn:       accIn,
		AccOut:      accOut,
		OffsetIn:    offsetIn,
		OffsetOut:   offsetOut,
		LastRawIn:   lastRawIn,
		LastRawOut:  lastRawOut,
		LastUptime:  lastUptime,
		Initialized: true,
	}
	h.ledgers[nodeID] = next
	delete(h.dirtyLedgers, nodeID)
	h.mu.Unlock()

	return h.core.SaveTrafficLedger(nodeID, next)
}

// SyncTrafficResetDay aligns an existing node ledger's PeriodKey when traffic_reset_day
// changes without explicit calibration, preventing Snapshots from resetting displayed usage to 0.
func (h *Hub) SyncTrafficResetDay(nodeID string, resetDay int) error {
	pk := traffic.PeriodKey(time.Now(), resetDay)

	h.mu.Lock()
	prev, ok := h.ledgers[nodeID]
	if !ok || !prev.Initialized || prev.PeriodKey == pk {
		h.mu.Unlock()
		return nil
	}
	prev.PeriodKey = pk
	h.ledgers[nodeID] = prev
	delete(h.dirtyLedgers, nodeID)
	h.mu.Unlock()

	return h.core.SaveTrafficLedger(nodeID, prev)
}

// PushConfigToNode 向指定在线 Agent 推送当前匹配的探测任务与上报频率。
func (h *Hub) PushConfigToNode(nodeID string) error {
	h.mu.RLock()
	ac, ok := h.agents[nodeID]
	h.mu.RUnlock()
	if !ok {
		return nil
	}

	node, err := h.core.GetNode(nodeID)
	if err != nil || node == nil {
		return err
	}
	settings, err := h.core.GetSettings()
	if err != nil {
		return err
	}
	probes, err := h.core.ListProbes()
	if err != nil {
		return err
	}

	specs := []protocol.AgentProbeSpec{}
	for _, p := range probes {
		if !p.Enabled {
			continue
		}
		if matcher.Matches(node.Group, node.Tags, p.Selector) {
			specs = append(specs, protocol.AgentProbeSpec{
				ID:          p.ID,
				Kind:        p.Kind,
				Target:      p.Target,
				IPFamily:    p.IPFamily,
				IntervalSec: p.IntervalSec,
				TimeoutMs:   p.TimeoutMs,
			})
		}
	}

	return ac.sendJSON(protocol.ConfigSyncMessage{
		Type:             "config.sync",
		ConfigVersion:    node.ConfigVersion,
		ReportIntervalMs: settings.ReportIntervalMs,
		Probes:           specs,
	})
}

func (h *Hub) SyncAllAgents() {
	h.mu.RLock()
	ids := make([]string, 0, len(h.agents))
	for id := range h.agents {
		ids = append(ids, id)
	}
	h.mu.RUnlock()

	for _, id := range ids {
		_ = h.PushConfigToNode(id)
	}
}

// SnapshotNodes 合并 core.db 静态资产 + 内存热态 + 四态心跳状态机 + 月度周期流量账本。
func (h *Hub) SnapshotNodes(applyMask, maskIP, maskBilling bool, maskConnsOpt ...bool) ([]protocol.NodeItem, error) {
	maskConns := len(maskConnsOpt) > 0 && maskConnsOpt[0]
	nodes, err := h.getNodesCached()
	if err != nil {
		return nil, err
	}
	settings, _ := h.getSettingsCached()
	intervalSec := int64(settings.ReportIntervalMs / 1000)
	if intervalSec < 1 {
		intervalSec = 2
	}
	graceAfter := intervalSec * 4
	if graceAfter < 8 {
		graceAfter = 8
	}
	offlineAfter := int64(20)
	if offlineAfter < graceAfter*2 {
		offlineAfter = graceAfter * 2
	}
	nowTime := time.Now()
	now := nowTime.Unix()

	h.mu.RLock()
	defer h.mu.RUnlock()

	for i := range nodes {
		n := &nodes[i]
		if hn, ok := h.hot[n.ID]; ok {
			n.Live = hn.live
			if hn.syncedVersion > 0 {
				n.SyncedVersion = hn.syncedVersion
			}
			if hn.lastSeenAt > n.LastSeenAt {
				n.LastSeenAt = hn.lastSeenAt
			}
		}

		age := now - n.LastSeenAt
		_, connected := h.agents[n.ID]
		if n.MutedUntil > now && connected {
			n.Status = "muted"
		} else if connected && age <= graceAfter {
			n.Status = "online"
		} else if connected && age <= offlineAfter {
			n.Status = "grace"
		} else if n.LastSeenAt > 0 && age <= offlineAfter {
			n.Status = "grace"
		} else {
			n.Status = "offline"
		}

		var periodIn, periodOut int64
		if l, ok := h.ledgers[n.ID]; ok && l.Initialized && l.PeriodKey == traffic.PeriodKey(nowTime, n.TrafficResetDay) {
			periodIn = l.EffectiveIn()
			periodOut = l.EffectiveOut()
		}
		n.PeriodIn = periodIn
		n.PeriodOut = periodOut
		used, pct := traffic.ComputeQuota(
			periodIn,
			periodOut,
			n.TrafficLimit,
			n.TrafficLimitType,
		)
		n.QuotaUsed = used
		n.QuotaPct = pct

		if applyMask {
			n.Remark = ""
			if maskIP {
				n.IPv4 = maskIPv4(n.IPv4)
				n.IPv6 = ""
			}
			if maskBilling {
				n.BillingCycle = 0
				n.Price = 0
				n.Currency = ""
				n.ExpiredAt = 0
				n.AutoRenew = false
			}
			if maskConns {
				n.Live.TCPConns = 0
				n.Live.UDPConns = 0
				n.Live.NetConns = nil
			}
		}
	}
	return nodes, nil
}

func maskIPv4(ip string) string {
	if ip == "" || strings.Count(ip, ".") != 3 {
		return ip
	}
	first := strings.IndexByte(ip, '.')
	last := strings.LastIndexByte(ip, '.')
	if first <= 0 || last <= first || last >= len(ip)-1 {
		return ip
	}
	return ip[:first] + ".xx.xx." + ip[last+1:]
}

// ---------- /ws/stream 前端实时订阅（区分公开访客与已认证管理员） ----------

// Stats returns the current count of connected online agents and active browser WS streams.
func (h *Hub) Stats() (agentsOnline int, wsStreams int) {
	h.mu.RLock()
	agentsOnline = len(h.agents)
	wsStreams = len(h.streams)
	h.mu.RUnlock()
	return agentsOnline, wsStreams
}

func (h *Hub) RegisterStream(conn *websocket.Conn, authed bool, sessionHash ...string) *StreamClient {
	var sh string
	if len(sessionHash) > 0 {
		sh = sessionHash[0]
	}
	sc := &StreamClient{
		conn:        conn,
		authed:      authed,
		sessionHash: sh,
		send:        make(chan []byte, streamClientQueueCap),
		done:        make(chan struct{}),
	}
	h.mu.Lock()
	h.streams[sc] = struct{}{}
	h.mu.Unlock()
	if conn != nil {
		go sc.writePump(h.UnregisterStream)
	}
	return sc
}

func (h *Hub) UnregisterStream(sc *StreamClient) {
	if sc == nil {
		return
	}
	h.mu.Lock()
	delete(h.streams, sc)
	h.mu.Unlock()
	sc.closeDone()
}

// DisconnectStreamBySession closes all /ws/stream connections associated with sessionHash.
func (h *Hub) DisconnectStreamBySession(sessionHash string) {
	if sessionHash == "" {
		return
	}
	h.mu.Lock()
	var toClose []*StreamClient
	for c := range h.streams {
		if c.sessionHash == sessionHash {
			toClose = append(toClose, c)
			delete(h.streams, c)
		}
	}
	h.mu.Unlock()
	for _, c := range toClose {
		c.closeDone()
		if c.conn != nil {
			_ = c.conn.Close()
		}
	}
}

// DisconnectOtherStreams closes all authenticated /ws/stream connections except those matching keepSessionHash.
func (h *Hub) DisconnectOtherStreams(keepSessionHash string) {
	h.mu.Lock()
	var toClose []*StreamClient
	for c := range h.streams {
		if c.authed && (keepSessionHash == "" || c.sessionHash != keepSessionHash) {
			toClose = append(toClose, c)
			delete(h.streams, c)
		}
	}
	h.mu.Unlock()
	for _, c := range toClose {
		c.closeDone()
		if c.conn != nil {
			_ = c.conn.Close()
		}
	}
}

func (h *Hub) hasStreams(requireAuthed bool) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if len(h.streams) == 0 {
		return false
	}
	if !requireAuthed {
		return true
	}
	for c := range h.streams {
		if c.authed {
			return true
		}
	}
	return false
}

func (h *Hub) broadcastFiltered(payload []byte, requireAuthed bool, dropOldest ...bool) {
	drop := len(dropOldest) > 0 && dropOldest[0]
	h.mu.RLock()
	if len(h.streams) == 0 {
		h.mu.RUnlock()
		return
	}
	clients := make([]*StreamClient, 0, len(h.streams))
	for c := range h.streams {
		if requireAuthed && !c.authed {
			continue
		}
		clients = append(clients, c)
	}
	h.mu.RUnlock()

	for _, c := range clients {
		if !c.enqueue(payload, drop) {
			h.UnregisterStream(c)
			if c.conn != nil {
				_ = c.conn.Close()
			}
		}
	}
}

func (h *Hub) broadcastSnapshot(nodes []protocol.NodeItem) {
	if !h.hasStreams(false) {
		return
	}
	site, _ := h.getSettingsCached()
	nowTS := time.Now().Unix()

	buildPayload := func(maskConns bool) ([]byte, error) {
		patches := make([]protocol.StreamNodePatch, 0, len(nodes))
		for _, n := range nodes {
			live := n.Live
			if maskConns {
				live.TCPConns = 0
				live.UDPConns = 0
				live.NetConns = nil
			}
			patches = append(patches, protocol.StreamNodePatch{
				ID:            n.ID,
				Status:        n.Status,
				QuotaUsed:     n.QuotaUsed,
				QuotaPct:      n.QuotaPct,
				PeriodIn:      n.PeriodIn,
				PeriodOut:     n.PeriodOut,
				SyncedVersion: n.SyncedVersion,
				LastSeenAt:    n.LastSeenAt,
				Live:          live,
			})
		}
		return json.Marshal(protocol.StreamMessage{
			Type:  "snapshot",
			TS:    nowTS,
			Nodes: patches,
		})
	}

	if !site.MaskConnsOnPublic {
		if raw, err := buildPayload(false); err == nil {
			h.broadcastFiltered(raw, false, true)
		}
		return
	}

	authedRaw, err1 := buildPayload(false)
	publicRaw, err2 := buildPayload(true)
	if err1 != nil && err2 != nil {
		return
	}
	h.mu.RLock()
	clients := make([]*StreamClient, 0, len(h.streams))
	for c := range h.streams {
		clients = append(clients, c)
	}
	h.mu.RUnlock()
	for _, c := range clients {
		payload := publicRaw
		if c.authed {
			payload = authedRaw
		}
		if len(payload) == 0 {
			continue
		}
		if !c.enqueue(payload, true) {
			h.UnregisterStream(c)
			if c.conn != nil {
				_ = c.conn.Close()
			}
		}
	}
}

func (h *Hub) BroadcastAlert(ev protocol.AlertEvent) {
	if !h.hasStreams(false) {
		return
	}
	raw, err := json.Marshal(protocol.StreamMessage{
		Type:  "alert",
		Event: &ev,
	})
	if err == nil {
		h.broadcastFiltered(raw, false)
	}
}

// BroadcastAudit 仅向已登录认证的管理控制台订阅连接广播审计事件，防止向匿名访客泄漏后台操作记录。
func (h *Hub) BroadcastAudit(item protocol.AuditLogItem) {
	if !h.hasStreams(true) {
		return
	}
	raw, err := json.Marshal(protocol.StreamMessage{
		Type: "audit",
		Item: &item,
	})
	if err == nil {
		h.broadcastFiltered(raw, true)
	}
}

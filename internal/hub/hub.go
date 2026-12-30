package hub

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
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

	cfgMu        sync.Mutex
	pendingCfg   *protocol.ConfigSyncMessage
	cfgScheduled bool
}

func (a *agentConn) sendJSON(v any) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	_ = a.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return a.conn.WriteJSON(v)
}

const configSyncWorkerCount = 16

type configSyncQueue struct {
	mu    sync.Mutex
	items []*agentConn
	avail chan struct{}
}

func newConfigSyncQueue() *configSyncQueue {
	return &configSyncQueue{
		avail: make(chan struct{}, 1),
	}
}

func (q *configSyncQueue) push(ac *agentConn) {
	q.mu.Lock()
	q.items = append(q.items, ac)
	q.mu.Unlock()
	select {
	case q.avail <- struct{}{}:
	default:
	}
}

func (q *configSyncQueue) pop(stopCh <-chan struct{}) (*agentConn, bool) {
	for {
		select {
		case <-stopCh:
			return nil, false
		default:
		}

		q.mu.Lock()
		if len(q.items) > 0 {
			ac := q.items[0]
			q.items[0] = nil
			q.items = q.items[1:]
			if len(q.items) == 0 {
				q.items = nil
			} else {
				select {
				case q.avail <- struct{}{}:
				default:
				}
			}
			q.mu.Unlock()
			return ac, true
		}
		q.mu.Unlock()

		select {
		case <-stopCh:
			return nil, false
		case <-q.avail:
		}
	}
}

const streamClientQueueCap = 4

var (
	sseSnapshotPrefix = []byte("event: snapshot\ndata: ")
	sseSnapshotSuffix = []byte("\n\n")
)

func formatSSESnapshotFrame(raw []byte) []byte {
	frame := make([]byte, len(sseSnapshotPrefix)+len(raw)+len(sseSnapshotSuffix))
	n := copy(frame, sseSnapshotPrefix)
	n += copy(frame[n:], raw)
	copy(frame[n:], sseSnapshotSuffix)
	return frame
}

// SSESubscriber receives pre-formatted SSE snapshot frames from Hub.BroadcastSnapshot
// over a bounded non-blocking drop-oldest channel.
type SSESubscriber struct {
	authed    bool
	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
}

func (c *SSESubscriber) C() <-chan []byte {
	return c.send
}

func (c *SSESubscriber) Done() <-chan struct{} {
	return c.done
}

func (c *SSESubscriber) closeDone() {
	c.closeOnce.Do(func() {
		close(c.done)
	})
}

// enqueue delivers an SSE frame asynchronously without blocking the hub broadcast loop.
// When the subscriber queue is full, the oldest stale frame is evicted to make room.
func (c *SSESubscriber) enqueue(data []byte) bool {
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

const (
	maxProbeResultsPerTelemetry = 256
	probeMaxPastAgeSec          = 24 * 3600
)

type pendingDiagEntry struct {
	nodeID string
	ch     chan protocol.AgentDiagResult
}

type pendingOpsEntry struct {
	nodeID string
	ch     chan protocol.AgentOpsResult
}

type ptySessionEntry struct {
	nodeID string
	ch     chan protocol.AgentPTYMessage
}

type nodesLoadCall struct {
	done  chan struct{}
	nodes []protocol.NodeItem
	err   error
}

type Hub struct {
	core       *core.Store
	ts         *ts.Store
	alerts     *alert.Engine
	hooks      *hooks.Dispatcher
	probeStats *probeStatsWindow

	mu                sync.RWMutex
	hot               map[string]*hotNode
	ledgers           map[string]traffic.Ledger
	dirtySync         map[string]struct{}
	dirtyLedgers      map[string]struct{}
	agents            map[string]*agentConn
	streams           map[*StreamClient]struct{}
	sseStreams        map[*SSESubscriber]struct{}
	prevStatus        map[string]string
	prevQuotaExceeded map[string]bool
	pendingDiag       map[string]pendingDiagEntry
	pendingOps        map[string]pendingOpsEntry
	ptySessions       map[string]ptySessionEntry
	certDays          map[ts.NodeTaskKey]int

	cacheMu         sync.RWMutex
	nodesCache      []protocol.NodeItem
	nodeByID        map[string]protocol.NodeItem
	nodeIdxByID     map[string]int
	nodesLoaded     bool
	nodesCacheGen   uint64
	nodeSelectorGen atomic.Uint64
	nodesDBLoads    atomic.Int64
	nodesLoad       *nodesLoadCall
	settingsCache   protocol.SiteSettings
	settingsLoaded  bool
	latestSSEAuthed []byte
	latestSSEPublic []byte

	allowedProbesMu      sync.RWMutex
	allowedProbesGen     uint64
	allowedProbesNodeGen uint64
	allowedProbesByNode  map[string]map[string]struct{}

	syncMu          sync.Mutex
	syncAllPending  bool
	syncNodePending map[string]struct{}
	syncTrigger     chan struct{}
	syncQueue       *configSyncQueue
	syncWorkers     int

	// Optional test hooks (nil in production).
	listNodesFn     func() ([]protocol.NodeItem, error)
	loadNodesFn     func() ([]protocol.NodeItem, error)
	loadProbesFn    func() ([]protocol.ProbeTask, error)
	sendConfigFn    func(ac *agentConn, msg protocol.ConfigSyncMessage) error
	onTelemetryLock func()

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
		probeStats:        newProbeStatsWindow(probeStatsWindowSec),
		hot:               make(map[string]*hotNode),
		ledgers:           ledgers,
		dirtySync:         make(map[string]struct{}),
		dirtyLedgers:      make(map[string]struct{}),
		agents:            make(map[string]*agentConn),
		streams:           make(map[*StreamClient]struct{}),
		sseStreams:        make(map[*SSESubscriber]struct{}),
		prevStatus:        make(map[string]string),
		prevQuotaExceeded: make(map[string]bool),
		pendingDiag:       make(map[string]pendingDiagEntry),
		pendingOps:        make(map[string]pendingOpsEntry),
		ptySessions:       make(map[string]ptySessionEntry),
		certDays:          make(map[ts.NodeTaskKey]int),
		nodeByID:          make(map[string]protocol.NodeItem),
		nodeIdxByID:       make(map[string]int),
		syncTrigger:       make(chan struct{}, 1),
		syncQueue:         newConfigSyncQueue(),
		syncWorkers:       configSyncWorkerCount,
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
	if t != nil {
		now := time.Now().Unix()
		if rows, err := t.QueryRecentProbePoints(now-probeStatsWindowSec, now+probeMaxFutureSkewSec); err == nil && len(rows) > 0 {
			h.probeStats.Seed(rows, now)
		}
	}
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
	if h.alerts != nil {
		h.alerts.Close()
	}
	if h.hooks != nil {
		h.hooks.Close()
	}
}

func nodeSelectorChanged(a, b protocol.NodeItem) bool {
	if a.Group != b.Group || len(a.Tags) != len(b.Tags) {
		return true
	}
	for i := range a.Tags {
		if a.Tags[i] != b.Tags[i] {
			return true
		}
	}
	return false
}

// InvalidateNodesCache clears the cached node metadata so subsequent reads reload from core.db.
func (h *Hub) InvalidateNodesCache() {
	h.cacheMu.Lock()
	h.nodesCacheGen++
	h.nodeSelectorGen.Add(1)
	h.nodesLoaded = false
	h.nodesLoad = nil
	h.nodesCache = nil
	h.nodeByID = make(map[string]protocol.NodeItem)
	h.nodeIdxByID = make(map[string]int)
	h.latestSSEAuthed = nil
	h.latestSSEPublic = nil
	h.cacheMu.Unlock()
}

// UpdateCachedNode updates a single node's cached metadata in place when SortOrder is unchanged,
// falling back to full cache invalidation when SortOrder changes or the node is absent from a loaded cache.
func (h *Hub) UpdateCachedNode(node protocol.NodeItem) {
	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()

	h.nodesCacheGen++
	h.latestSSEAuthed = nil
	h.latestSSEPublic = nil
	if !h.nodesLoaded {
		h.nodeSelectorGen.Add(1)
		h.nodesLoad = nil
		return
	}

	existing, ok := h.nodeByID[node.ID]
	idx, idxOK := h.nodeIdxByID[node.ID]
	if ok && existing.SortOrder == node.SortOrder && idxOK && idx >= 0 && idx < len(h.nodesCache) && h.nodesCache[idx].ID == node.ID {
		if nodeSelectorChanged(existing, node) {
			h.nodeSelectorGen.Add(1)
		}
		h.nodeByID[node.ID] = node
		h.nodesCache[idx] = node
		return
	}

	h.nodeSelectorGen.Add(1)
	h.nodesLoaded = false
	h.nodesLoad = nil
	h.nodesCache = nil
	h.nodeByID = make(map[string]protocol.NodeItem)
	h.nodeIdxByID = make(map[string]int)
}

// UpsertCachedNode incrementally updates a known node in place (or appends a new node when order allows)
// without incrementing nodesCacheGen or clearing nodesLoaded.
func (h *Hub) UpsertCachedNode(node protocol.NodeItem) {
	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()

	h.latestSSEAuthed = nil
	h.latestSSEPublic = nil
	if !h.nodesLoaded {
		h.nodeSelectorGen.Add(1)
		return
	}

	existing, ok := h.nodeByID[node.ID]
	idx, idxOK := h.nodeIdxByID[node.ID]
	if ok && existing.SortOrder == node.SortOrder && idxOK && idx >= 0 && idx < len(h.nodesCache) && h.nodesCache[idx].ID == node.ID {
		if nodeSelectorChanged(existing, node) {
			h.nodeSelectorGen.Add(1)
		}
		h.nodeByID[node.ID] = node
		h.nodesCache[idx] = node
		return
	}
	if !ok && (len(h.nodesCache) == 0 || h.nodesCache[len(h.nodesCache)-1].SortOrder >= node.SortOrder) {
		h.nodeSelectorGen.Add(1)
		newIdx := len(h.nodesCache)
		h.nodesCache = append(h.nodesCache, node)
		h.nodeByID[node.ID] = node
		h.nodeIdxByID[node.ID] = newIdx
		return
	}

	h.nodesCacheGen++
	h.nodeSelectorGen.Add(1)
	h.nodesLoaded = false
	h.nodesLoad = nil
	h.nodesCache = nil
	h.nodeByID = make(map[string]protocol.NodeItem)
	h.nodeIdxByID = make(map[string]int)
}

// InvalidateSettingsCache clears the cached site settings.
func (h *Hub) InvalidateSettingsCache() {
	h.cacheMu.Lock()
	h.settingsLoaded = false
	h.latestSSEAuthed = nil
	h.latestSSEPublic = nil
	h.cacheMu.Unlock()
}

// CachedNodes returns a read-only copy of the cached node metadata slice,
// loading from core.db via singleflight only when the cache is cold.
func (h *Hub) CachedNodes() ([]protocol.NodeItem, error) {
	return h.getNodesCached()
}

// CachedNode returns a value copy of a single cached node by ID in O(1) when
// warm, avoiding a full slice copy or per-request core.db lookup.
func (h *Hub) CachedNode(id string) (*protocol.NodeItem, error) {
	h.cacheMu.RLock()
	if h.nodesLoaded {
		if idx, ok := h.nodeIdxByID[id]; ok && idx >= 0 && idx < len(h.nodesCache) {
			n := h.nodesCache[idx]
			h.cacheMu.RUnlock()
			return &n, nil
		}
		h.cacheMu.RUnlock()
		return nil, nil
	}
	h.cacheMu.RUnlock()

	nodes, err := h.getNodesCached()
	if err != nil {
		return nil, err
	}
	for i := range nodes {
		if nodes[i].ID == id {
			n := nodes[i]
			return &n, nil
		}
	}
	return nil, nil
}

// NodesDBLoadCount returns the cumulative number of core.db ListNodes loads
// executed by the Hub's node metadata cache.
func (h *Hub) NodesDBLoadCount() int64 {
	return h.nodesDBLoads.Load()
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

	h.cacheMu.Lock()
	if h.nodesLoaded {
		cp := make([]protocol.NodeItem, len(h.nodesCache))
		copy(cp, h.nodesCache)
		h.cacheMu.Unlock()
		return cp, nil
	}
	if call := h.nodesLoad; call != nil {
		h.cacheMu.Unlock()
		<-call.done
		if call.err != nil {
			return nil, call.err
		}
		cp := make([]protocol.NodeItem, len(call.nodes))
		copy(cp, call.nodes)
		return cp, nil
	}
	call := &nodesLoadCall{done: make(chan struct{})}
	h.nodesLoad = call
	gen := h.nodesCacheGen
	listFn := h.listNodesFn
	h.cacheMu.Unlock()

	if listFn == nil {
		listFn = h.core.ListNodes
	}
	h.nodesDBLoads.Add(1)
	nodes, err := listFn()
	if err != nil {
		call.err = err
		h.cacheMu.Lock()
		if h.nodesLoad == call {
			h.nodesLoad = nil
		}
		h.cacheMu.Unlock()
		close(call.done)
		return nil, err
	}

	byID := make(map[string]protocol.NodeItem, len(nodes))
	idxByID := make(map[string]int, len(nodes))
	for i, n := range nodes {
		byID[n.ID] = n
		idxByID[n.ID] = i
	}

	h.cacheMu.Lock()
	if h.nodesCacheGen == gen {
		h.nodesCache = make([]protocol.NodeItem, len(nodes))
		copy(h.nodesCache, nodes)
		h.nodeByID = byID
		h.nodeIdxByID = idxByID
		h.nodesLoaded = true
	}
	if h.nodesLoad == call {
		h.nodesLoad = nil
	}
	h.cacheMu.Unlock()

	call.nodes = nodes
	close(call.done)

	cp := make([]protocol.NodeItem, len(nodes))
	copy(cp, nodes)
	return cp, nil
}

func (h *Hub) getNodeCached(nodeID string) (protocol.NodeItem, bool) {
	n, _, ok := h.getNodeCachedWithGen(nodeID)
	return n, ok
}

func (h *Hub) getNodeCachedWithGen(nodeID string) (protocol.NodeItem, uint64, bool) {
	h.cacheMu.RLock()
	if h.nodesLoaded {
		n, ok := h.nodeByID[nodeID]
		nodeGen := h.nodeSelectorGen.Load()
		h.cacheMu.RUnlock()
		return n, nodeGen, ok
	}
	h.cacheMu.RUnlock()

	if _, err := h.getNodesCached(); err != nil {
		return protocol.NodeItem{}, 0, false
	}
	h.cacheMu.RLock()
	n, ok := h.nodeByID[nodeID]
	nodeGen := h.nodeSelectorGen.Load()
	h.cacheMu.RUnlock()
	return n, nodeGen, ok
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
				h.runTick()
			case <-flushTicker.C:
				_ = h.FlushDirty()
			case <-h.stopCh:
				return
			}
		}
	}()

	h.wg.Add(1)
	go func() {
		defer h.wg.Done()
		h.configSyncLoop()
	}()

	workers := h.syncWorkers
	if workers <= 0 {
		workers = configSyncWorkerCount
	}
	for i := 0; i < workers; i++ {
		h.wg.Add(1)
		go func() {
			defer h.wg.Done()
			h.configSyncWorker()
		}()
	}
}

func (h *Hub) runTick() {
	if initOK, err := h.core.IsInitialized(); err != nil || !initOK {
		return
	}
	nodes, err := h.SnapshotNodes(false, false, false)
	if err != nil {
		return
	}
	var probeStats map[string]ts.NodeProbeWindowStat
	var taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat
	if h.alerts.NeedsProbeStats() {
		probeStats, taskStats = h.probeStats.Snapshot(time.Now().Unix())
	}
	h.alerts.EvaluateWithCerts(nodes, probeStats, taskStats, h.snapshotCertDays())
	h.emitNodeTransitions(nodes)
	h.broadcastSnapshot(nodes)
}

// RegisterAgent 注册在线 Agent 连接并异步调度一次 config.sync。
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

	h.SyncAgents([]string{nodeID})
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
	h.pendingDiag[req.ID] = pendingDiagEntry{nodeID: nodeID, ch: ch}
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

// HandleDiagResult routes an agent's diag.res frame to its awaiting caller only if nodeID matches the request owner.
func (h *Hub) HandleDiagResult(nodeID string, res protocol.AgentDiagResult) {
	if nodeID == "" || res.ID == "" {
		return
	}
	h.mu.RLock()
	entry, ok := h.pendingDiag[res.ID]
	h.mu.RUnlock()
	if ok && entry.nodeID == nodeID {
		select {
		case entry.ch <- res:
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
	h.pendingOps[req.ID] = pendingOpsEntry{nodeID: nodeID, ch: ch}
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

// HandleOpsResult routes an agent's ops.res frame to its awaiting caller only if nodeID matches the request owner.
func (h *Hub) HandleOpsResult(nodeID string, res protocol.AgentOpsResult) {
	if nodeID == "" || res.ID == "" {
		return
	}
	h.mu.RLock()
	entry, ok := h.pendingOps[res.ID]
	h.mu.RUnlock()
	if ok && entry.nodeID == nodeID {
		select {
		case entry.ch <- res:
		default:
		}
	}
}

// RegisterPTYSession allocates an output channel for a browser WebSSH terminal session owned by nodeID.
func (h *Hub) RegisterPTYSession(nodeID, sessionID string) chan protocol.AgentPTYMessage {
	ch := make(chan protocol.AgentPTYMessage, 64)
	h.mu.Lock()
	h.ptySessions[sessionID] = ptySessionEntry{nodeID: nodeID, ch: ch}
	h.mu.Unlock()
	return ch
}

// UnregisterPTYSession removes and closes a browser WebSSH terminal session channel.
func (h *Hub) UnregisterPTYSession(sessionID string) {
	h.mu.Lock()
	entry, ok := h.ptySessions[sessionID]
	delete(h.ptySessions, sessionID)
	h.mu.Unlock()
	if ok {
		close(entry.ch)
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

// HandlePTYMessage routes pty.out / pty.close frames from an agent to the active browser session
// only if nodeID matches the session owner.
func (h *Hub) HandlePTYMessage(nodeID string, msg protocol.AgentPTYMessage) {
	if nodeID == "" || msg.SessionID == "" {
		return
	}
	h.mu.RLock()
	entry, ok := h.ptySessions[msg.SessionID]
	if ok && entry.nodeID == nodeID {
		select {
		case entry.ch <- msg:
		default:
		}
	}
	h.mu.RUnlock()
}

func buildAllowedProbeTasks(node protocol.NodeItem, probes []protocol.ProbeTask) map[string]struct{} {
	if len(probes) == 0 {
		return nil
	}
	var allowed map[string]struct{}
	for _, p := range probes {
		if p.Enabled && p.ID != "" && matcher.Matches(node.Group, node.Tags, p.Selector) {
			if allowed == nil {
				allowed = make(map[string]struct{}, 4)
			}
			allowed[p.ID] = struct{}{}
		}
	}
	return allowed
}

func (h *Hub) allowedProbeTasksForNode(node protocol.NodeItem) map[string]struct{} {
	return h.allowedProbeTasksForNodeWithGen(node, h.nodeSelectorGen.Load())
}

func (h *Hub) allowedProbeTasksForNodeWithGen(node protocol.NodeItem, nodeGen uint64) map[string]struct{} {
	if h.loadProbesFn != nil {
		probes, err := h.loadProbesFn()
		if err != nil {
			return nil
		}
		return buildAllowedProbeTasks(node, probes)
	}
	if h.core == nil {
		return nil
	}

	probesGen := h.core.ProbesCacheGen()
	if node.ID != "" && h.nodeSelectorGen.Load() == nodeGen {
		h.allowedProbesMu.RLock()
		if h.allowedProbesByNode != nil && h.allowedProbesGen == probesGen && h.allowedProbesNodeGen == nodeGen {
			if allowed, ok := h.allowedProbesByNode[node.ID]; ok {
				h.allowedProbesMu.RUnlock()
				return allowed
			}
		}
		h.allowedProbesMu.RUnlock()
	}

	probes, err := h.core.ListProbes()
	if err != nil {
		return nil
	}
	allowed := buildAllowedProbeTasks(node, probes)

	if node.ID != "" {
		h.allowedProbesMu.Lock()
		if h.core.ProbesCacheGen() == probesGen && h.nodeSelectorGen.Load() == nodeGen {
			if h.allowedProbesByNode == nil || h.allowedProbesGen != probesGen || h.allowedProbesNodeGen != nodeGen {
				h.allowedProbesGen = probesGen
				h.allowedProbesNodeGen = nodeGen
				h.allowedProbesByNode = make(map[string]map[string]struct{})
			}
			h.allowedProbesByNode[node.ID] = allowed
		}
		h.allowedProbesMu.Unlock()
	}
	return allowed
}

// HandleTelemetry 处理 Agent 上报的遥测与探测结果，并在内存中推进月度流量账本（每 30s 批量落库）。
func (h *Hub) HandleTelemetry(nodeID string, rep protocol.TelemetryReport) {
	nowTime := time.Now()
	now := nowTime.Unix()
	if rep.Live.TS == 0 {
		rep.Live.TS = now
	}

	resetDay := 1
	node, nodeGen, hasNode := h.getNodeCachedWithGen(nodeID)
	if hasNode && node.TrafficResetDay > 0 {
		resetDay = node.TrafficResetDay
	}

	h.mu.Lock()
	if h.onTelemetryLock != nil {
		h.onTelemetryLock()
	}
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

	if len(rep.ProbeResults) == 0 || !hasNode {
		return
	}
	allowedTasks := h.allowedProbeTasksForNodeWithGen(node, nodeGen)
	if len(allowedTasks) == 0 {
		return
	}
	rawProbes := rep.ProbeResults
	if len(rawProbes) > maxProbeResultsPerTelemetry {
		rawProbes = rawProbes[:maxProbeResultsPerTelemetry]
	}

	minTS := now - probeMaxPastAgeSec
	maxTS := now + probeMaxFutureSkewSec
	validProbes := make([]protocol.AgentProbeResult, 0, len(rawProbes))
	probeRows := make([]ts.ProbeRow, 0, len(rawProbes))
	var hasCertUpdates bool
	for _, pr := range rawProbes {
		if _, ok := allowedTasks[pr.TaskID]; !ok {
			continue
		}
		tsVal := pr.TS
		if tsVal == 0 {
			tsVal = now
		}
		if tsVal < minTS || tsVal > maxTS {
			continue
		}
		pr.TS = tsVal
		validProbes = append(validProbes, pr)
		if pr.CertDaysLeft != nil {
			hasCertUpdates = true
		}
		probeRows = append(probeRows, ts.ProbeRow{
			NodeID:    nodeID,
			TaskID:    pr.TaskID,
			TS:        tsVal,
			LatencyMs: pr.LatencyMs,
		})
	}
	if len(probeRows) > 0 {
		h.ts.EnqueueProbes(probeRows)
	}
	if len(validProbes) > 0 && h.probeStats != nil {
		h.probeStats.AddTelemetry(nodeID, validProbes, now)
	}
	if hasCertUpdates {
		h.mu.Lock()
		for _, pr := range validProbes {
			if pr.CertDaysLeft != nil {
				h.certDays[ts.NodeTaskKey{NodeID: nodeID, TaskID: pr.TaskID}] = *pr.CertDaysLeft
			}
		}
		h.mu.Unlock()
	}
}

// HandleTelemetryBackfill processes a batched scalar telemetry backfill frame under a single Hub.mu.Lock(),
// advancing the node's monthly traffic ledger chronologically without clearing or regressing hn.live.
func (h *Hub) HandleTelemetryBackfill(nodeID string, batch protocol.TelemetryBackfill) {
	if len(batch.Points) == 0 || len(batch.Points) > protocol.MaxTelemetryBackfillPoints {
		return
	}

	nowTime := time.Now()
	now := nowTime.Unix()

	resetDay := 1
	if node, ok := h.getNodeCached(nodeID); ok && node.TrafficResetDay > 0 {
		resetDay = node.TrafficResetDay
	}

	rows := make([]ts.MetricRow, len(batch.Points))
	needSort := false
	for i, pt := range batch.Points {
		tsVal := pt.TS
		if tsVal == 0 {
			tsVal = now
		}
		if i > 0 && tsVal < rows[i-1].TS {
			needSort = true
		}
		rows[i] = ts.MetricRow{
			NodeID:      nodeID,
			TS:          tsVal,
			CPU:         pt.CPU,
			RAMUsed:     pt.RAMUsed,
			DiskUsed:    pt.DiskUsed,
			NetInBps:    pt.NetInBps,
			NetOutBps:   pt.NetOutBps,
			NetTotalIn:  pt.NetTotalIn,
			NetTotalOut: pt.NetTotalOut,
			Load1:       pt.Load1,
			Uptime:      pt.Uptime,
			TCPConns:    pt.TCPConns,
			UDPConns:    pt.UDPConns,
		}
	}
	if needSort {
		sort.SliceStable(rows, func(i, j int) bool {
			return rows[i].TS < rows[j].TS
		})
	}

	h.mu.Lock()
	if h.onTelemetryLock != nil {
		h.onTelemetryLock()
	}
	hn, ok := h.hot[nodeID]
	if !ok {
		hn = &hotNode{}
		h.hot[nodeID] = hn
	}
	hn.syncedVersion = batch.SyncedVersion
	hn.lastSeenAt = now
	h.dirtySync[nodeID] = struct{}{}

	ledger := h.ledgers[nodeID]
	for _, row := range rows {
		ledger = traffic.AdvanceWithUptime(ledger, row.NetTotalIn, row.NetTotalOut, row.Uptime, resetDay, nowTime)
	}
	h.ledgers[nodeID] = ledger
	h.dirtyLedgers[nodeID] = struct{}{}
	h.mu.Unlock()

	h.ts.EnqueueMetrics(rows)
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

// SyncTrafficResetDayBatch aligns multiple existing node ledgers' PeriodKey in one lock
// acquisition and persists all changed ledgers in a single batch transaction.
func (h *Hub) SyncTrafficResetDayBatch(nodeIDs []string, resetDay int) error {
	if len(nodeIDs) == 0 {
		return nil
	}
	pk := traffic.PeriodKey(time.Now(), resetDay)

	h.mu.Lock()
	var changed map[string]traffic.Ledger
	for _, nodeID := range nodeIDs {
		prev, ok := h.ledgers[nodeID]
		if !ok || !prev.Initialized || prev.PeriodKey == pk {
			continue
		}
		prev.PeriodKey = pk
		h.ledgers[nodeID] = prev
		delete(h.dirtyLedgers, nodeID)
		if changed == nil {
			changed = make(map[string]traffic.Ledger)
		}
		changed[nodeID] = prev
	}
	h.mu.Unlock()

	if len(changed) == 0 {
		return nil
	}
	if err := h.core.BatchSaveTrafficLedgers(changed); err != nil {
		h.mu.Lock()
		for nid := range changed {
			h.dirtyLedgers[nid] = struct{}{}
		}
		h.mu.Unlock()
		return err
	}
	return nil
}

func filterEnabledProbes(probes []protocol.ProbeTask) []protocol.ProbeTask {
	enabled := make([]protocol.ProbeTask, 0, len(probes))
	for _, p := range probes {
		if p.Enabled {
			enabled = append(enabled, p)
		}
	}
	return enabled
}

func buildConfigSyncMessage(node protocol.NodeItem, settings protocol.SiteSettings, enabledProbes []protocol.ProbeTask) protocol.ConfigSyncMessage {
	specs := []protocol.AgentProbeSpec{}
	for _, p := range enabledProbes {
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
	return protocol.ConfigSyncMessage{
		Type:             "config.sync",
		ConfigVersion:    node.ConfigVersion,
		ReportIntervalMs: settings.ReportIntervalMs,
		Probes:           specs,
	}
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

	msg := buildConfigSyncMessage(*node, settings, filterEnabledProbes(probes))
	return ac.sendJSON(msg)
}

// SyncAgents schedules an asynchronous batched config.sync for the specified node IDs.
// Overlapping calls coalesce and dispatch writes concurrently through a bounded worker pool.
func (h *Hub) SyncAgents(nodeIDs []string) {
	if len(nodeIDs) == 0 {
		return
	}
	h.syncMu.Lock()
	if !h.syncAllPending {
		if h.syncNodePending == nil {
			h.syncNodePending = make(map[string]struct{}, len(nodeIDs))
		}
		for _, id := range nodeIDs {
			if id != "" {
				h.syncNodePending[id] = struct{}{}
			}
		}
	}
	h.syncMu.Unlock()
	h.signalConfigSync()
}

// SyncAllAgents schedules an asynchronous batched config.sync for all currently online agents.
func (h *Hub) SyncAllAgents() {
	h.syncMu.Lock()
	h.syncAllPending = true
	h.syncNodePending = nil
	h.syncMu.Unlock()
	h.signalConfigSync()
}

func (h *Hub) signalConfigSync() {
	select {
	case h.syncTrigger <- struct{}{}:
	default:
	}
}

func (h *Hub) isStopped() bool {
	select {
	case <-h.stopCh:
		return true
	default:
		return false
	}
}

func (h *Hub) isCurrentAgent(ac *agentConn) bool {
	h.mu.RLock()
	cur, ok := h.agents[ac.nodeID]
	h.mu.RUnlock()
	return ok && cur == ac
}

func (h *Hub) configSyncLoop() {
	for {
		select {
		case <-h.stopCh:
			return
		case <-h.syncTrigger:
			if h.isStopped() {
				return
			}
			h.syncMu.Lock()
			all := h.syncAllPending
			nodes := h.syncNodePending
			h.syncAllPending = false
			h.syncNodePending = nil
			h.syncMu.Unlock()

			if !all && len(nodes) == 0 {
				continue
			}
			h.executeConfigSyncBatch(all, nodes)
		}
	}
}

func (h *Hub) executeConfigSyncBatch(all bool, nodeIDs map[string]struct{}) {
	var targets []*agentConn
	h.mu.RLock()
	if all {
		targets = make([]*agentConn, 0, len(h.agents))
		for _, ac := range h.agents {
			targets = append(targets, ac)
		}
	} else {
		targets = make([]*agentConn, 0, len(nodeIDs))
		for id := range nodeIDs {
			if ac, ok := h.agents[id]; ok {
				targets = append(targets, ac)
			}
		}
	}
	h.mu.RUnlock()

	if len(targets) == 0 {
		return
	}

	loadNodes := h.getNodesCached
	if h.loadNodesFn != nil {
		loadNodes = h.loadNodesFn
	}
	nodes, err := loadNodes()
	if err != nil {
		return
	}
	settings, err := h.getSettingsCached()
	if err != nil {
		return
	}
	loadProbes := h.core.ListProbes
	if h.loadProbesFn != nil {
		loadProbes = h.loadProbesFn
	}
	probes, err := loadProbes()
	if err != nil {
		return
	}

	enabledProbes := filterEnabledProbes(probes)
	nodeByID := make(map[string]protocol.NodeItem, len(nodes))
	for _, n := range nodes {
		nodeByID[n.ID] = n
	}

	for _, ac := range targets {
		node, ok := nodeByID[ac.nodeID]
		if !ok {
			continue
		}
		msg := buildConfigSyncMessage(node, settings, enabledProbes)
		ac.cfgMu.Lock()
		ac.pendingCfg = &msg
		shouldSchedule := !ac.cfgScheduled
		if shouldSchedule {
			ac.cfgScheduled = true
		}
		ac.cfgMu.Unlock()
		if shouldSchedule {
			h.syncQueue.push(ac)
		}
	}
}

func (h *Hub) configSyncWorker() {
	for {
		ac, ok := h.syncQueue.pop(h.stopCh)
		if !ok {
			return
		}
		for {
			ac.cfgMu.Lock()
			msg := ac.pendingCfg
			if msg == nil {
				ac.cfgScheduled = false
				ac.cfgMu.Unlock()
				break
			}
			ac.pendingCfg = nil
			ac.cfgMu.Unlock()

			if h.isStopped() || !h.isCurrentAgent(ac) {
				ac.cfgMu.Lock()
				ac.pendingCfg = nil
				ac.cfgScheduled = false
				ac.cfgMu.Unlock()
				break
			}

			var err error
			if h.sendConfigFn != nil {
				err = h.sendConfigFn(ac, *msg)
			} else {
				err = ac.sendJSON(*msg)
			}
			if err != nil {
				ac.cfgMu.Lock()
				ac.pendingCfg = nil
				ac.cfgScheduled = false
				ac.cfgMu.Unlock()
				break
			}
		}
	}
}

func (h *Hub) snapshotThresholds() (graceAfter, offlineAfter int64) {
	settings, _ := h.getSettingsCached()
	intervalSec := int64(settings.ReportIntervalMs / 1000)
	if intervalSec < 1 {
		intervalSec = 2
	}
	graceAfter = intervalSec * 4
	if graceAfter < 8 {
		graceAfter = 8
	}
	offlineAfter = int64(20)
	if offlineAfter < graceAfter*2 {
		offlineAfter = graceAfter * 2
	}
	return graceAfter, offlineAfter
}

func (h *Hub) applyNodeSnapshotLocked(n *protocol.NodeItem, nowTime time.Time, now, graceAfter, offlineAfter int64, applyMask, maskIP, maskBilling, maskConns bool) {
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

// SnapshotNode returns a single node snapshot in O(1) when the node cache is warm,
// falling back to core.GetNode when the cache is cold. Returns (nil, nil) if not found.
func (h *Hub) SnapshotNode(nodeID string, applyMask, maskIP, maskBilling bool, maskConnsOpt ...bool) (*protocol.NodeItem, error) {
	maskConns := len(maskConnsOpt) > 0 && maskConnsOpt[0]

	var node protocol.NodeItem
	var found bool
	h.cacheMu.RLock()
	loaded := h.nodesLoaded
	if loaded {
		node, found = h.nodeByID[nodeID]
	}
	h.cacheMu.RUnlock()

	if !loaded {
		fetched, err := h.core.GetNode(nodeID)
		if err != nil {
			return nil, err
		}
		if fetched == nil {
			return nil, nil
		}
		node = *fetched
		found = true
	}
	if !found {
		return nil, nil
	}

	graceAfter, offlineAfter := h.snapshotThresholds()
	nowTime := time.Now()
	now := nowTime.Unix()

	h.mu.RLock()
	h.applyNodeSnapshotLocked(&node, nowTime, now, graceAfter, offlineAfter, applyMask, maskIP, maskBilling, maskConns)
	h.mu.RUnlock()

	return &node, nil
}

// SnapshotNodes 合并 core.db 静态资产 + 内存热态 + 四态心跳状态机 + 月度周期流量账本。
func (h *Hub) SnapshotNodes(applyMask, maskIP, maskBilling bool, maskConnsOpt ...bool) ([]protocol.NodeItem, error) {
	maskConns := len(maskConnsOpt) > 0 && maskConnsOpt[0]
	nodes, err := h.getNodesCached()
	if err != nil {
		return nil, err
	}
	graceAfter, offlineAfter := h.snapshotThresholds()
	nowTime := time.Now()
	now := nowTime.Unix()

	h.mu.RLock()
	defer h.mu.RUnlock()

	for i := range nodes {
		h.applyNodeSnapshotLocked(&nodes[i], nowTime, now, graceAfter, offlineAfter, applyMask, maskIP, maskBilling, maskConns)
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

func (h *Hub) clearSSESnapshotCache() {
	h.cacheMu.RLock()
	hasCache := len(h.latestSSEAuthed) > 0 || len(h.latestSSEPublic) > 0
	h.cacheMu.RUnlock()
	if !hasCache {
		return
	}
	h.cacheMu.Lock()
	h.latestSSEAuthed = nil
	h.latestSSEPublic = nil
	h.cacheMu.Unlock()
}

func (h *Hub) getCachedSSESnapshot(authed bool) []byte {
	h.cacheMu.RLock()
	defer h.cacheMu.RUnlock()
	if authed {
		return h.latestSSEAuthed
	}
	return h.latestSSEPublic
}

// RegisterSSESubscriber registers a channel-based SSE snapshot subscriber and returns
// an immediate initial formatted SSE frame (from cache if available, or built on demand).
func (h *Hub) RegisterSSESubscriber(authed bool) (*SSESubscriber, []byte, error) {
	sub := &SSESubscriber{
		authed: authed,
		send:   make(chan []byte, streamClientQueueCap),
		done:   make(chan struct{}),
	}
	h.mu.Lock()
	h.sseStreams[sub] = struct{}{}
	h.mu.Unlock()

	if cached := h.getCachedSSESnapshot(authed); len(cached) > 0 {
		return sub, cached, nil
	}

	site, _ := h.getSettingsCached()
	nodes, err := h.SnapshotNodes(false, false, false)
	if err != nil {
		h.UnregisterSSESubscriber(sub)
		return nil, nil, err
	}
	maskConns := !authed && site.MaskConnsOnPublic
	raw, err := buildSnapshotPayload(nodes, maskConns, time.Now().Unix())
	if err != nil {
		h.UnregisterSSESubscriber(sub)
		return nil, nil, err
	}
	frame := formatSSESnapshotFrame(raw)

	h.cacheMu.Lock()
	if !site.MaskConnsOnPublic {
		if len(h.latestSSEAuthed) == 0 {
			h.latestSSEAuthed = frame
		}
		if len(h.latestSSEPublic) == 0 {
			h.latestSSEPublic = frame
		}
	} else if authed {
		if len(h.latestSSEAuthed) == 0 {
			h.latestSSEAuthed = frame
		}
	} else {
		if len(h.latestSSEPublic) == 0 {
			h.latestSSEPublic = frame
		}
	}
	h.cacheMu.Unlock()

	return sub, frame, nil
}

// UnregisterSSESubscriber removes an SSE subscriber and closes its done channel.
func (h *Hub) UnregisterSSESubscriber(sub *SSESubscriber) {
	if sub == nil {
		return
	}
	h.mu.Lock()
	delete(h.sseStreams, sub)
	empty := len(h.sseStreams) == 0
	h.mu.Unlock()
	sub.closeDone()
	if empty {
		h.clearSSESnapshotCache()
	}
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

func buildSnapshotPayload(nodes []protocol.NodeItem, maskConns bool, nowTS int64) ([]byte, error) {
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

// BroadcastSnapshot marshals []protocol.StreamNodePatch once per active masking class
// and fans out the shared payload to WebSocket streams and pre-formatted SSE frames to SSE subscribers.
func (h *Hub) BroadcastSnapshot(nodes []protocol.NodeItem) {
	h.broadcastSnapshot(nodes)
}

func (h *Hub) broadcastSnapshot(nodes []protocol.NodeItem) {
	h.mu.RLock()
	wsCount := len(h.streams)
	sseCount := len(h.sseStreams)
	if wsCount == 0 && sseCount == 0 {
		h.mu.RUnlock()
		h.clearSSESnapshotCache()
		return
	}
	var (
		wsClients     []*StreamClient
		sseClients    []*SSESubscriber
		hasWSAuthed   bool
		hasWSPublic   bool
		hasSSEAuthed  bool
		hasSSEPublic  bool
	)
	if wsCount > 0 {
		wsClients = make([]*StreamClient, 0, wsCount)
		for c := range h.streams {
			wsClients = append(wsClients, c)
			if c.authed {
				hasWSAuthed = true
			} else {
				hasWSPublic = true
			}
		}
	}
	if sseCount > 0 {
		sseClients = make([]*SSESubscriber, 0, sseCount)
		for c := range h.sseStreams {
			sseClients = append(sseClients, c)
			if c.authed {
				hasSSEAuthed = true
			} else {
				hasSSEPublic = true
			}
		}
	}
	h.mu.RUnlock()

	site, _ := h.getSettingsCached()
	nowTS := time.Now().Unix()

	if !site.MaskConnsOnPublic {
		raw, err := buildSnapshotPayload(nodes, false, nowTS)
		if err != nil {
			return
		}
		for _, c := range wsClients {
			if !c.enqueue(raw, true) {
				h.UnregisterStream(c)
				if c.conn != nil {
					_ = c.conn.Close()
				}
			}
		}
		if len(sseClients) > 0 {
			sseFrame := formatSSESnapshotFrame(raw)
			h.cacheMu.Lock()
			h.latestSSEAuthed = sseFrame
			h.latestSSEPublic = sseFrame
			h.cacheMu.Unlock()
			for _, c := range sseClients {
				c.enqueue(sseFrame)
			}
		} else {
			h.clearSSESnapshotCache()
		}
		return
	}

	var authedRaw, publicRaw []byte
	var err1, err2 error
	if hasWSAuthed || hasSSEAuthed {
		authedRaw, err1 = buildSnapshotPayload(nodes, false, nowTS)
	}
	if hasWSPublic || hasSSEPublic {
		publicRaw, err2 = buildSnapshotPayload(nodes, true, nowTS)
	}
	if err1 != nil && err2 != nil {
		return
	}

	for _, c := range wsClients {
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

	if len(sseClients) > 0 {
		var authedSSE, publicSSE []byte
		if hasSSEAuthed && len(authedRaw) > 0 {
			authedSSE = formatSSESnapshotFrame(authedRaw)
		}
		if hasSSEPublic && len(publicRaw) > 0 {
			publicSSE = formatSSESnapshotFrame(publicRaw)
		}
		h.cacheMu.Lock()
		h.latestSSEAuthed = authedSSE
		h.latestSSEPublic = publicSSE
		h.cacheMu.Unlock()
		for _, c := range sseClients {
			frame := publicSSE
			if c.authed {
				frame = authedSSE
			}
			if len(frame) == 0 {
				continue
			}
			c.enqueue(frame)
		}
	} else {
		h.clearSSESnapshotCache()
	}
}

// RedactPublicAlertEvent replaces detailed alert messages with generic status text
// for unauthenticated REST and WebSocket stream clients.
func RedactPublicAlertEvent(ev protocol.AlertEvent) protocol.AlertEvent {
	if ev.Status == "firing" {
		ev.Message = "触发状态异常告警"
	} else {
		ev.Message = "告警已恢复正常"
	}
	return ev
}

func (h *Hub) BroadcastAlert(ev protocol.AlertEvent) {
	h.mu.RLock()
	if len(h.streams) == 0 {
		h.mu.RUnlock()
		return
	}
	clients := make([]*StreamClient, 0, len(h.streams))
	var hasAuthed, hasPublic bool
	for c := range h.streams {
		clients = append(clients, c)
		if c.authed {
			hasAuthed = true
		} else {
			hasPublic = true
		}
	}
	h.mu.RUnlock()

	var authedRaw, publicRaw []byte
	var errAuthed, errPublic error
	if hasAuthed {
		authedRaw, errAuthed = json.Marshal(protocol.StreamMessage{
			Type:  "alert",
			Event: &ev,
		})
	}
	if hasPublic {
		redacted := RedactPublicAlertEvent(ev)
		publicRaw, errPublic = json.Marshal(protocol.StreamMessage{
			Type:  "alert",
			Event: &redacted,
		})
	}
	if errAuthed != nil && errPublic != nil {
		return
	}

	for _, c := range clients {
		payload := publicRaw
		if c.authed {
			payload = authedRaw
		}
		if len(payload) == 0 {
			continue
		}
		if !c.enqueue(payload, false) {
			h.UnregisterStream(c)
			if c.conn != nil {
				_ = c.conn.Close()
			}
		}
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

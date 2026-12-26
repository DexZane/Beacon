package alert

import (
	"context"
	"fmt"
	"log"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"beacon/internal/matcher"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

const (
	defaultChannelQueueSize  = 256
	defaultPerChannelWorkers = 4
	defaultNotifyTimeout     = 10 * time.Second
)

var extMetricKeyRe = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`)

// IsValidMetric checks whether metric is a supported built-in metric or a valid ext:<key> custom metric.
func IsValidMetric(metric string) bool {
	switch metric {
	case "offline", "cpu", "ram", "disk", "traffic_pct", "bandwidth_pct", "tcp_conns", "udp_conns", "conntrack_pct", "tcp_time_wait", "ping_loss", "ping_ms", "expire_days", "cert_days":
		return true
	default:
		if strings.HasPrefix(metric, "ext:") {
			return extMetricKeyRe.MatchString(strings.TrimPrefix(metric, "ext:"))
		}
		return false
	}
}

type key struct {
	ruleID string
	nodeID string
}

type state struct {
	pendingSince   int64
	firingEvent    *protocol.AlertEvent
	lastNotifiedAt int64
}

// IsInQuietHours checks if now (local clock) falls inside a "HH:MM-HH:MM" quiet window (supports overnight spans like "23:00-07:00").
func IsInQuietHours(spec string, now time.Time) bool {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return false
	}
	startStr, endStr, ok := strings.Cut(spec, "-")
	if !ok || strings.ContainsRune(endStr, '-') {
		return false
	}
	startMin, ok1 := parseHHMM(startStr)
	endMin, ok2 := parseHHMM(endStr)
	if !ok1 || !ok2 || startMin == endMin {
		return false
	}
	curMin := now.Hour()*60 + now.Minute()
	if startMin < endMin {
		return curMin >= startMin && curMin < endMin
	}
	return curMin >= startMin || curMin < endMin
}

func parseHHMM(s string) (int, bool) {
	s = strings.TrimSpace(s)
	hStr, mStr, ok := strings.Cut(s, ":")
	if !ok {
		return 0, false
	}
	h, err1 := strconv.Atoi(strings.TrimSpace(hStr))
	m, err2 := strconv.Atoi(strings.TrimSpace(mStr))
	if err1 != nil || err2 != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}

type alertStore interface {
	ListFiringAlertEvents() ([]protocol.AlertEvent, error)
	ListAlertRules() ([]protocol.AlertRule, error)
	GetSettings() (protocol.SiteSettings, error)
	ListChannelsWithConfig() ([]core.ChannelRecord, error)
	BatchPersistAlertEvents(created []protocol.AlertEvent, resolvedIDs []string, resolvedAt int64) error
}

type alertNotifyJob struct {
	ch core.ChannelRecord
	ev protocol.AlertEvent
}

type channelQueue struct {
	channelID string
	ch        chan alertNotifyJob
	ctx       context.Context
	cancel    context.CancelFunc
	stopOnce  sync.Once
	dropped   atomic.Int64
}

func (cq *channelQueue) stop() {
	cq.stopOnce.Do(func() {
		cq.cancel()
	})
}

type Engine struct {
	core            alertStore
	notifier        *Notifier
	onEvent         func(protocol.AlertEvent)
	mu              sync.Mutex
	states          map[key]*state
	rulesCache      []protocol.AlertRule
	rulesLoaded     bool
	needsProbeStats bool
	inFlightPersist int
	manualResolved  map[string]struct{}

	queueSize      int
	channelWorkers int
	notifyTimeout  time.Duration
	logger         *slog.Logger

	queueMu           sync.RWMutex
	closed            bool
	queues            map[string]*channelQueue
	unsubChannelEvent func()

	ctx       context.Context
	cancel    context.CancelFunc
	stopCh    chan struct{}
	stopOnce  sync.Once
	workersWg sync.WaitGroup

	droppedTotal atomic.Int64
}

func NewEngine(c *core.Store, onEvent func(protocol.AlertEvent)) *Engine {
	ctx, cancel := context.WithCancel(context.Background())
	e := &Engine{
		core:           c,
		notifier:       NewNotifier(),
		onEvent:        onEvent,
		states:         make(map[key]*state),
		queueSize:      defaultChannelQueueSize,
		channelWorkers: defaultPerChannelWorkers,
		notifyTimeout:  defaultNotifyTimeout,
		queues:         make(map[string]*channelQueue),
		ctx:            ctx,
		cancel:         cancel,
		stopCh:         make(chan struct{}),
	}
	if c != nil {
		e.unsubChannelEvent = c.OnChannelsChanged(e.onChannelChanged)
		// 启动时恢复数据库中仍处于 firing 状态的告警事件，消除重启后状态分裂与重复触发
		if active, err := c.ListFiringAlertEvents(); err == nil {
			for i := range active {
				ev := active[i]
				k := key{ruleID: ev.RuleID, nodeID: ev.NodeID}
				e.states[k] = &state{
					pendingSince: ev.StartedAt,
					firingEvent:  &ev,
				}
			}
		}
	}
	return e
}

func (e *Engine) log() *slog.Logger {
	if e != nil && e.logger != nil {
		return e.logger
	}
	return slog.Default()
}

// DroppedCount returns the total number of alert notifications dropped across all channel queues due to saturation.
func (e *Engine) DroppedCount() int64 {
	if e == nil {
		return 0
	}
	return e.droppedTotal.Load()
}

// ChannelDroppedCount returns the number of alert notifications dropped for the specified channel ID.
func (e *Engine) ChannelDroppedCount(channelID string) int64 {
	if e == nil {
		return 0
	}
	e.queueMu.RLock()
	cq := e.queues[channelID]
	e.queueMu.RUnlock()
	if cq == nil {
		return 0
	}
	return cq.dropped.Load()
}

func (e *Engine) onChannelChanged(channelID string, removed bool) {
	if !removed || channelID == "" {
		return
	}
	e.queueMu.Lock()
	if cq, ok := e.queues[channelID]; ok {
		cq.stop()
		delete(e.queues, channelID)
	}
	e.queueMu.Unlock()
}

func (e *Engine) pruneChannelQueues(channels []core.ChannelRecord) {
	if e == nil {
		return
	}
	activeIDs := make(map[string]struct{}, len(channels))
	for _, ch := range channels {
		if ch.Enabled {
			activeIDs[ch.ID] = struct{}{}
		}
	}
	e.queueMu.Lock()
	for id, cq := range e.queues {
		if _, ok := activeIDs[id]; !ok {
			cq.stop()
			delete(e.queues, id)
		}
	}
	e.queueMu.Unlock()
}

// Close stops all alert channel queues, cancels in-flight notification contexts,
// and waits for all channel workers to exit.
func (e *Engine) Close() {
	if e == nil {
		return
	}
	e.stopOnce.Do(func() {
		e.queueMu.Lock()
		e.closed = true
		unsub := e.unsubChannelEvent
		e.unsubChannelEvent = nil
		for id, cq := range e.queues {
			cq.stop()
			delete(e.queues, id)
		}
		e.queueMu.Unlock()

		if unsub != nil {
			unsub()
		}
		if e.cancel != nil {
			e.cancel()
		}
		if e.stopCh != nil {
			close(e.stopCh)
		}
		e.workersWg.Wait()
	})
}

func (e *Engine) Notifier() *Notifier {
	return e.notifier
}

// InvalidateRulesCache clears the in-memory alert rules cache so the next evaluation reloads from SQLite.
func (e *Engine) InvalidateRulesCache() {
	e.mu.Lock()
	e.rulesLoaded = false
	e.rulesCache = nil
	e.needsProbeStats = false
	e.mu.Unlock()
}

func hasEnabledProbeRule(rules []protocol.AlertRule) bool {
	for _, r := range rules {
		if r.Enabled && (r.Metric == "ping_loss" || r.Metric == "ping_ms") {
			return true
		}
	}
	return false
}

// NeedsProbeStats reports whether any enabled alert rule requires recent probe statistics (ping_loss or ping_ms).
func (e *Engine) NeedsProbeStats() bool {
	e.mu.Lock()
	if e.rulesLoaded {
		needs := e.needsProbeStats
		e.mu.Unlock()
		return needs
	}
	e.mu.Unlock()

	rules, err := e.loadRules()
	if err != nil {
		return false
	}
	return hasEnabledProbeRule(rules)
}

func (e *Engine) loadRules() ([]protocol.AlertRule, error) {
	e.mu.Lock()
	if e.rulesLoaded {
		rules := e.rulesCache
		e.mu.Unlock()
		return rules, nil
	}
	e.mu.Unlock()

	rules, err := e.core.ListAlertRules()
	if err != nil {
		return nil, err
	}
	needsProbe := hasEnabledProbeRule(rules)
	e.mu.Lock()
	e.rulesCache = rules
	e.rulesLoaded = true
	e.needsProbeStats = needsProbe
	e.mu.Unlock()
	return rules, nil
}

// AcknowledgeManualResolve 在管理员人工点击“标记恢复”时同步清理内存告警态。
func (e *Engine) AcknowledgeManualResolve(eventID string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.inFlightPersist > 0 {
		if e.manualResolved == nil {
			e.manualResolved = make(map[string]struct{})
		}
		e.manualResolved[eventID] = struct{}{}
	}
	for _, st := range e.states {
		if st.firingEvent != nil && st.firingEvent.ID == eventID {
			st.firingEvent = nil
			st.pendingSince = 0
		}
	}
}

func evalOp(val float64, op string, threshold float64) bool {
	switch op {
	case "gt":
		return val > threshold
	case "lt":
		return val < threshold
	case "lte":
		return val <= threshold
	default: // "gte"
		return val >= threshold
	}
}

func opSymbol(op string) string {
	switch op {
	case "gt":
		return ">"
	case "lt":
		return "<"
	case "lte":
		return "<="
	default:
		return ">="
	}
}

func buildCertMinByNode(certStats map[ts.NodeTaskKey]int) map[string]int {
	if len(certStats) == 0 {
		return nil
	}
	minByNode := make(map[string]int)
	for k, days := range certStats {
		if cur, ok := minByNode[k.NodeID]; !ok || days < cur {
			minByNode[k.NodeID] = days
		}
	}
	return minByNode
}

func extractMetric(
	n protocol.NodeItem,
	rule protocol.AlertRule,
	now int64,
	probeStats map[string]ts.NodeProbeWindowStat,
	taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat,
	certStats map[ts.NodeTaskKey]int,
	certMinByNode map[string]int,
) (float64, bool) {
	switch rule.Metric {
	case "offline":
		if n.Status == "offline" {
			return 1, true
		}
		return 0, true
	case "cpu":
		if n.Status == "offline" {
			return 0, false
		}
		return n.Live.CPU, true
	case "ram":
		if n.Status == "offline" || n.MemTotal <= 0 {
			return 0, false
		}
		return (float64(n.Live.RAMUsed) / float64(n.MemTotal)) * 100, true
	case "disk":
		if n.Status == "offline" || n.DiskTotal <= 0 {
			return 0, false
		}
		return (float64(n.Live.DiskUsed) / float64(n.DiskTotal)) * 100, true
	case "traffic_pct":
		if n.TrafficLimit <= 0 {
			return 0, false
		}
		return n.QuotaPct, true
	case "bandwidth_pct":
		if n.Status == "offline" || n.BandwidthMbps <= 0 {
			return 0, false
		}
		peakBps := n.Live.NetInBps
		if n.Live.NetOutBps > peakBps {
			peakBps = n.Live.NetOutBps
		}
		capBps := float64(n.BandwidthMbps) * 1_000_000.0 / 8.0
		if capBps <= 0 {
			return 0, false
		}
		return (float64(peakBps) / capBps) * 100.0, true
	case "tcp_conns":
		if n.Status == "offline" {
			return 0, false
		}
		if n.Live.NetConns != nil {
			return float64(n.Live.NetConns.TCPEstablished), true
		}
		return float64(n.Live.TCPConns), true
	case "udp_conns":
		if n.Status == "offline" {
			return 0, false
		}
		if n.Live.NetConns != nil {
			return float64(n.Live.NetConns.UDPActive), true
		}
		return float64(n.Live.UDPConns), true
	case "conntrack_pct":
		if n.Status == "offline" || n.Live.NetConns == nil || n.Live.NetConns.ConntrackMax <= 0 {
			return 0, false
		}
		return (float64(n.Live.NetConns.ConntrackUsed) / float64(n.Live.NetConns.ConntrackMax)) * 100.0, true
	case "tcp_time_wait":
		if n.Status == "offline" || n.Live.NetConns == nil {
			return 0, false
		}
		return float64(n.Live.NetConns.TCPTimeWait), true
	case "expire_days":
		if n.ExpiredAt <= 0 {
			return 0, false
		}
		return float64(n.ExpiredAt-now) / 86400.0, true
	case "cert_days":
		if len(certStats) == 0 && len(certMinByNode) == 0 {
			return 0, false
		}
		if rule.ProbeTaskID != "" {
			days, ok := certStats[ts.NodeTaskKey{NodeID: n.ID, TaskID: rule.ProbeTaskID}]
			if !ok {
				return 0, false
			}
			return float64(days), true
		}
		if certMinByNode != nil {
			minDays, ok := certMinByNode[n.ID]
			if !ok {
				return 0, false
			}
			return float64(minDays), true
		}
		found := false
		minDays := 0
		for k, days := range certStats {
			if k.NodeID != n.ID {
				continue
			}
			if !found || days < minDays {
				minDays = days
				found = true
			}
		}
		if !found {
			return 0, false
		}
		return float64(minDays), true
	case "ping_loss":
		st, ok := lookupProbeStat(n.ID, rule.ProbeTaskID, probeStats, taskStats)
		if !ok || st.SampleCount == 0 {
			return 0, false
		}
		return st.LossPct, true
	case "ping_ms":
		st, ok := lookupProbeStat(n.ID, rule.ProbeTaskID, probeStats, taskStats)
		if !ok || st.SampleCount == 0 {
			return 0, false
		}
		return st.AvgLatencyMs, true
	default:
		if strings.HasPrefix(rule.Metric, "ext:") {
			if n.Status == "offline" || len(n.Live.Ext) == 0 {
				return 0, false
			}
			m, ok := n.Live.Ext[strings.TrimPrefix(rule.Metric, "ext:")]
			if !ok {
				return 0, false
			}
			return m.Value, true
		}
		return 0, false
	}
}

func lookupProbeStat(
	nodeID, taskID string,
	probeStats map[string]ts.NodeProbeWindowStat,
	taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat,
) (ts.NodeProbeWindowStat, bool) {
	if taskID != "" {
		st, ok := taskStats[ts.NodeTaskKey{NodeID: nodeID, TaskID: taskID}]
		return st, ok
	}
	st, ok := probeStats[nodeID]
	return st, ok
}

func (e *Engine) getOrStartChannelQueue(channelID string) *channelQueue {
	e.queueMu.RLock()
	if e.closed {
		e.queueMu.RUnlock()
		return nil
	}
	cq := e.queues[channelID]
	e.queueMu.RUnlock()
	if cq != nil {
		return cq
	}

	e.queueMu.Lock()
	defer e.queueMu.Unlock()
	if e.closed {
		return nil
	}
	if cq, ok := e.queues[channelID]; ok {
		return cq
	}
	return e.startChannelQueueLocked(channelID)
}

func (e *Engine) startChannelQueueLocked(channelID string) *channelQueue {
	qSize := e.queueSize
	if qSize <= 0 {
		qSize = defaultChannelQueueSize
	}
	workers := e.channelWorkers
	if workers <= 0 {
		workers = defaultPerChannelWorkers
	}
	if e.queues == nil {
		e.queues = make(map[string]*channelQueue)
	}
	parentCtx := e.ctx
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	qCtx, qCancel := context.WithCancel(parentCtx)
	cq := &channelQueue{
		channelID: channelID,
		ch:        make(chan alertNotifyJob, qSize),
		ctx:       qCtx,
		cancel:    qCancel,
	}
	e.queues[channelID] = cq
	for i := 0; i < workers; i++ {
		e.workersWg.Add(1)
		go e.channelWorker(cq)
	}
	return cq
}

func (e *Engine) channelWorker(cq *channelQueue) {
	defer e.workersWg.Done()
	timeout := e.notifyTimeout
	if timeout <= 0 {
		timeout = defaultNotifyTimeout
	}
	for {
		select {
		case <-cq.ctx.Done():
			return
		case <-e.stopCh:
			return
		default:
		}
		select {
		case <-cq.ctx.Done():
			return
		case <-e.stopCh:
			return
		case job := <-cq.ch:
			ctx, cancel := context.WithTimeout(cq.ctx, timeout)
			if err := e.notifier.Send(ctx, job.ch, job.ev); err != nil {
				e.log().Warn("alert notify failed",
					"channel_id", job.ch.ID,
					"channel_name", job.ch.Name,
					"channel_kind", job.ch.Kind,
					"event_id", job.ev.ID,
					"err", err,
				)
			}
			cancel()
		}
	}
}

func (e *Engine) dispatchNotifications(channels []core.ChannelRecord, rule protocol.AlertRule, ev protocol.AlertEvent) {
	if e == nil || len(channels) == 0 {
		return
	}
	select {
	case <-e.stopCh:
		return
	default:
	}

	wantSet := make(map[string]struct{}, len(rule.ChannelIDs))
	for _, cid := range rule.ChannelIDs {
		wantSet[cid] = struct{}{}
	}

	for _, ch := range channels {
		if !ch.Enabled {
			continue
		}
		// 若规则绑定了指定渠道 ID 则按绑定列表发送；若为空则默认发往全部已启用渠道
		if len(wantSet) > 0 {
			if _, ok := wantSet[ch.ID]; !ok {
				continue
			}
		}
		cq := e.getOrStartChannelQueue(ch.ID)
		if cq == nil {
			return
		}
		select {
		case <-e.stopCh:
			return
		case <-cq.ctx.Done():
			continue
		default:
		}
		job := alertNotifyJob{
			ch: ch,
			ev: ev,
		}
		select {
		case <-e.stopCh:
			return
		case <-cq.ctx.Done():
			continue
		case cq.ch <- job:
		default:
			chDrops := cq.dropped.Add(1)
			totalDrops := e.droppedTotal.Add(1)
			e.log().Warn("alert channel queue saturated; dropping notification",
				"channel_id", ch.ID,
				"channel_name", ch.Name,
				"channel_kind", ch.Kind,
				"event_id", ev.ID,
				"rule_id", rule.ID,
				"queue_cap", cap(cq.ch),
				"channel_dropped", chDrops,
				"total_dropped", totalDrops,
			)
		}
	}
}

// Evaluate 对当前全部节点快照执行一次防抖告警评估（Pending -> Firing -> Resolved）。
// 策略说明（M4 L4）：节点处于维护静默期（MutedUntil > now）内恢复告警时，仅将状态更新为 resolved 并刷新前端面板，不向外部渠道发送恢复通知，静默结束后也不补发。
func (e *Engine) Evaluate(nodes []protocol.NodeItem, probeStats map[string]ts.NodeProbeWindowStat) {
	e.EvaluateWithTasks(nodes, probeStats, nil)
}

// EvaluateWithTasks evaluates all enabled alert rules with both node-level and per-(node, task) probe stats.
func (e *Engine) EvaluateWithTasks(
	nodes []protocol.NodeItem,
	probeStats map[string]ts.NodeProbeWindowStat,
	taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat,
) {
	e.EvaluateWithCerts(nodes, probeStats, taskStats, nil)
}

// EvaluateWithCerts evaluates all enabled alert rules including SSL certificate remaining days.
func (e *Engine) EvaluateWithCerts(
	nodes []protocol.NodeItem,
	probeStats map[string]ts.NodeProbeWindowStat,
	taskStats map[ts.NodeTaskKey]ts.NodeProbeWindowStat,
	certStats map[ts.NodeTaskKey]int,
) {
	rules, err := e.loadRules()
	if err != nil {
		return
	}
	nowTime := time.Now()
	now := nowTime.Unix()
	settings, _ := e.core.GetSettings()
	quietNow := IsInQuietHours(settings.AlertQuietHours, nowTime)
	repeatInterval := int64(settings.AlertRepeatIntervalSec)
	certMinByNode := buildCertMinByNode(certStats)

	type dispatchJob struct {
		rule       protocol.AlertRule
		ev         protocol.AlertEvent
		group      string
		notifyOnly bool
	}
	type pendingCreate struct {
		k     key
		rule  protocol.AlertRule
		ev    protocol.AlertEvent
		group string
	}
	type pendingResolve struct {
		k              key
		rule           protocol.AlertRule
		ev             protocol.AlertEvent
		group          string
		notifyExternal bool
	}

	var pendingCreates []pendingCreate
	var pendingResolves []pendingResolve
	var reminderJobs []dispatchJob
	var deferredOnEvents []protocol.AlertEvent

	// Phase 1: Pure in-memory evaluation under e.mu (no SQLite I/O, no callbacks).
	e.mu.Lock()
	for _, rule := range rules {
		if !rule.Enabled {
			continue
		}
		for _, node := range nodes {
			if !matcher.Matches(node.Group, node.Tags, rule.Selector) {
				continue
			}
			val, ok := extractMetric(node, rule, now, probeStats, taskStats, certStats, certMinByNode)
			if !ok {
				continue
			}
			k := key{ruleID: rule.ID, nodeID: node.ID}
			st, exists := e.states[k]
			if !exists {
				st = &state{}
				e.states[k] = st
			}

			isMuted := node.MutedUntil > now
			breached := evalOp(val, rule.Operator, rule.Threshold)
			if breached {
				// 维护静默窗口内不累计触发新告警（抑制通知风暴）
				if isMuted {
					continue
				}
				if st.pendingSince == 0 {
					st.pendingSince = now
				}
				if st.firingEvent == nil && now-st.pendingSince >= int64(rule.DurationSec) {
					ev := protocol.AlertEvent{
						ID:        "evt-" + core.RandomHex(6),
						RuleID:    rule.ID,
						RuleName:  rule.Name,
						NodeID:    node.ID,
						NodeName:  node.Name,
						Status:    "firing",
						Value:     val,
						Message:   fmt.Sprintf("%s 当前值 %.1f %s 阈值 %.1f（持续 %ds）", rule.Metric, val, opSymbol(rule.Operator), rule.Threshold, rule.DurationSec),
						StartedAt: now,
					}
					pendingCreates = append(pendingCreates, pendingCreate{
						k:     k,
						rule:  rule,
						ev:    ev,
						group: node.Group,
					})
				} else if st.firingEvent != nil && repeatInterval >= 60 && now-st.lastNotifiedAt >= repeatInterval {
					st.lastNotifiedAt = now
					rem := *st.firingEvent
					rem.Value = val
					rem.Message = fmt.Sprintf("[持续告警提醒] %s 当前值 %.1f %s 阈值 %.1f", rule.Metric, val, opSymbol(rule.Operator), rule.Threshold)
					reminderJobs = append(reminderJobs, dispatchJob{rule: rule, ev: rem, group: node.Group, notifyOnly: true})
				}
			} else {
				st.pendingSince = 0
				if st.firingEvent != nil {
					ev := *st.firingEvent
					ev.Status = "resolved"
					ev.ResolvedAt = now
					pendingResolves = append(pendingResolves, pendingResolve{
						k:              k,
						rule:           rule,
						ev:             ev,
						group:          node.Group,
						notifyExternal: rule.NotifyRecovery && !isMuted,
					})
				}
			}
		}
	}

	needsPersist := len(pendingCreates) > 0 || len(pendingResolves) > 0
	if needsPersist {
		e.inFlightPersist++
	} else {
		e.pruneStaleStatesLocked(rules, nodes)
	}
	e.mu.Unlock()

	var jobs []dispatchJob

	// Phase 2: Batched SQLite persistence outside e.mu, followed by consistent state commit.
	if needsPersist {
		createdEvents := make([]protocol.AlertEvent, len(pendingCreates))
		for i, pc := range pendingCreates {
			createdEvents[i] = pc.ev
		}
		resolvedIDs := make([]string, len(pendingResolves))
		for i, pr := range pendingResolves {
			resolvedIDs[i] = pr.ev.ID
		}

		persistErr := e.core.BatchPersistAlertEvents(createdEvents, resolvedIDs, now)
		if persistErr != nil {
			log.Printf("alert batch persist failed (creates=%d resolves=%d): %v", len(createdEvents), len(resolvedIDs), persistErr)
		}

		e.mu.Lock()
		e.inFlightPersist--
		if persistErr == nil {
			for _, pc := range pendingCreates {
				if _, manuallyResolved := e.manualResolved[pc.ev.ID]; manuallyResolved {
					if st, ok := e.states[pc.k]; ok {
						st.firingEvent = nil
						st.pendingSince = 0
					}
					continue
				}
				st, ok := e.states[pc.k]
				if !ok {
					st = &state{}
					e.states[pc.k] = st
				}
				evCopy := pc.ev
				st.firingEvent = &evCopy
				st.lastNotifiedAt = now
				jobs = append(jobs, dispatchJob{rule: pc.rule, ev: pc.ev, group: pc.group})
			}
			for _, pr := range pendingResolves {
				if st, ok := e.states[pr.k]; ok && st.firingEvent != nil && st.firingEvent.ID == pr.ev.ID {
					st.firingEvent = nil
				}
				if _, manuallyResolved := e.manualResolved[pr.ev.ID]; manuallyResolved {
					continue
				}
				if pr.notifyExternal {
					jobs = append(jobs, dispatchJob{rule: pr.rule, ev: pr.ev, group: pr.group})
				} else if e.onEvent != nil {
					// 即便不发外部恢复通知，也通知前端面板刷新状态为 resolved
					deferredOnEvents = append(deferredOnEvents, pr.ev)
				}
			}
		}
		if e.inFlightPersist == 0 {
			e.manualResolved = nil
		}
		e.pruneStaleStatesLocked(rules, nodes)
		e.mu.Unlock()
	}

	// Emit deferred onEvent callbacks outside e.mu (muted or non-recovery resolves).
	if e.onEvent != nil {
		for _, ev := range deferredOnEvents {
			e.onEvent(ev)
		}
	}

	if len(reminderJobs) > 0 {
		jobs = append(jobs, reminderJobs...)
	}
	if len(jobs) == 0 {
		return
	}

	// 分组级告警风暴抑制：同一规则 + 同一分组在同一轮同时触发 >= 3 台告警时，合并为 1 条汇总通知
	type stormKey struct {
		ruleID string
		group  string
	}
	type stormSummary struct {
		rule protocol.AlertRule
		ev   protocol.AlertEvent
	}
	stormGroups := make(map[stormKey][]dispatchJob)
	for _, job := range jobs {
		if job.ev.Status == "firing" && !job.notifyOnly && job.group != "" {
			sk := stormKey{ruleID: job.rule.ID, group: job.group}
			stormGroups[sk] = append(stormGroups[sk], job)
		}
	}

	suppressed := make(map[string]bool)
	var summaries []stormSummary
	for sk, groupJobs := range stormGroups {
		if len(groupJobs) < 3 {
			continue
		}
		names := make([]string, 0, len(groupJobs))
		for _, gj := range groupJobs {
			suppressed[gj.ev.ID] = true
			names = append(names, gj.ev.NodeName)
		}
		if !quietNow {
			summaryEv := protocol.AlertEvent{
				ID:        "evt-grp-" + core.RandomHex(5),
				RuleID:    sk.ruleID,
				RuleName:  groupJobs[0].rule.Name + "（分组聚合）",
				NodeID:    "group:" + sk.group,
				NodeName:  fmt.Sprintf("分组 %s（%d 台）", sk.group, len(groupJobs)),
				Status:    "firing",
				Value:     float64(len(groupJobs)),
				Message:   fmt.Sprintf("分组「%s」共 %d 台节点同时触发「%s」（已合并告警风暴）：%s", sk.group, len(groupJobs), groupJobs[0].rule.Name, strings.Join(names, "、")),
				StartedAt: now,
			}
			summaries = append(summaries, stormSummary{rule: groupJobs[0].rule, ev: summaryEv})
		}
	}

	// Load and decrypt notification channels at most once per evaluation cycle when delivery is needed.
	needExternalNotify := false
	if !quietNow {
		if len(summaries) > 0 {
			needExternalNotify = true
		} else {
			for _, job := range jobs {
				if !suppressed[job.ev.ID] {
					needExternalNotify = true
					break
				}
			}
		}
	}

	var channels []core.ChannelRecord
	if needExternalNotify {
		if chs, err := e.core.ListChannelsWithConfig(); err == nil {
			channels = chs
			e.pruneChannelQueues(channels)
		}
	}

	for _, s := range summaries {
		e.dispatchNotifications(channels, s.rule, s.ev)
	}

	for _, job := range jobs {
		if !job.notifyOnly && e.onEvent != nil {
			e.onEvent(job.ev)
		}
		if !suppressed[job.ev.ID] && !quietNow {
			e.dispatchNotifications(channels, job.rule, job.ev)
		}
	}
}

func (e *Engine) pruneStaleStatesLocked(rules []protocol.AlertRule, nodes []protocol.NodeItem) {
	if len(e.states) <= len(rules)*len(nodes)+32 {
		return
	}
	activeRules := make(map[string]struct{}, len(rules))
	for _, r := range rules {
		activeRules[r.ID] = struct{}{}
	}
	activeNodes := make(map[string]struct{}, len(nodes))
	for _, n := range nodes {
		activeNodes[n.ID] = struct{}{}
	}
	for k, st := range e.states {
		if st.firingEvent == nil && st.pendingSince == 0 {
			_, rOK := activeRules[k.ruleID]
			_, nOK := activeNodes[k.nodeID]
			if !rOK || !nOK {
				delete(e.states, k)
			}
		}
	}
}

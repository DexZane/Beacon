package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/diag"
	"beacon/internal/hooks"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

const (
	backhaulWatchInterval         = 6 * time.Hour
	maxBackhaulRoutesPerResponse  = 16
	backhaulMaxFutureSkewSec      = 60
)

var allowedBackhaulCarrierOrder = []string{"ct", "cu", "cm"}

func isAllowedBackhaulCarrierCode(code string) bool {
	switch code {
	case "ct", "cu", "cm":
		return true
	default:
		return false
	}
}

func isValidBackhaulGrade(grade string) bool {
	switch grade {
	case "premium", "standard", "unknown":
		return true
	default:
		return false
	}
}

type backhaulSnapshot struct {
	Grade string
	Route string
}

type backhaulNodeCache struct {
	CheckedAt            int64                 `json:"checked_at"`
	Routes               []diag.BackhaulResult `json:"routes"`
	LastDowngradedAt     int64                 `json:"last_downgraded_at,omitempty"`
	LastDowngradeSummary string                `json:"last_downgrade_summary,omitempty"`
}

type BackhaulNodeRecord struct {
	NodeID               string                `json:"node_id"`
	NodeName             string                `json:"node_name"`
	Region               string                `json:"region"`
	Group                string                `json:"group"`
	Status               string                `json:"status"`
	CheckedAt            int64                 `json:"checked_at"`
	Routes               []diag.BackhaulResult `json:"routes"`
	LastDowngradedAt     int64                 `json:"last_downgraded_at,omitempty"`
	LastDowngradeSummary string                `json:"last_downgrade_summary,omitempty"`
}

type backhaulWatcher struct {
	mu            sync.Mutex
	running       bool
	lastCheckedAt time.Time
	lastGrades    map[string]map[string]backhaulSnapshot
	latestByNode  map[string]backhaulNodeCache
}

func newBackhaulWatcher() *backhaulWatcher {
	return &backhaulWatcher{
		lastGrades:   make(map[string]map[string]backhaulSnapshot),
		latestByNode: make(map[string]backhaulNodeCache),
	}
}

type backhaulPayload struct {
	CheckedAt int64                 `json:"checked_at"`
	Routes    []diag.BackhaulResult `json:"routes"`
}

func (s *Server) maybeRunBackhaulWatch() {
	s.startBackhaulWatch(false)
}

func (s *Server) startBackhaulWatch(force bool) bool {
	if s.backhaul == nil {
		return false
	}
	now := time.Now()
	s.backhaul.mu.Lock()
	if s.backhaul.running || (!force && !s.backhaul.lastCheckedAt.IsZero() && now.Sub(s.backhaul.lastCheckedAt) < backhaulWatchInterval) {
		s.backhaul.mu.Unlock()
		return false
	}
	s.backhaul.running = true
	s.backhaul.lastCheckedAt = now
	s.backhaul.mu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.backhaul.mu.Lock()
			s.backhaul.running = false
			s.backhaul.mu.Unlock()
		}()
		s.runBackhaulWatchPass()
	}()
	return true
}

func (s *Server) runBackhaulWatchPass() {
	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		return
	}

	sem := make(chan struct{}, 3)
	var wg sync.WaitGroup
	for _, n := range nodes {
		if n.Status != "online" {
			continue
		}
		select {
		case <-s.stopCh:
			wg.Wait()
			return
		default:
		}
		node := n
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()

			res, err := s.hub.RunNodeDiag(ctx, node.ID, protocol.AgentDiagRequest{
				ID:         "bh-" + core.RandomHex(5),
				Kind:       "route",
				Target:     "all",
				TimeoutSec: 20,
			})
			if err != nil || res.Output == "" {
				return
			}
			var payload backhaulPayload
			if err := json.Unmarshal([]byte(res.Output), &payload); err != nil {
				return
			}
			s.evaluateBackhaulResults(node.ID, node.Name, payload.CheckedAt, payload.Routes)
		}()
	}
	wg.Wait()
}

func (s *Server) recordManualBackhaulOutput(nodeID, nodeName, rawOutput string) {
	if s.backhaul == nil || rawOutput == "" {
		return
	}
	var payload backhaulPayload
	if err := json.Unmarshal([]byte(rawOutput), &payload); err != nil || len(payload.Routes) == 0 {
		return
	}
	s.evaluateBackhaulResults(nodeID, nodeName, payload.CheckedAt, payload.Routes)
}

func (s *Server) evaluateBackhaulResults(nodeID, nodeName string, checkedAt int64, routes []diag.BackhaulResult) {
	if s.backhaul == nil || len(routes) == 0 {
		return
	}
	now := time.Now().Unix()
	if checkedAt <= 0 || checkedAt > now+backhaulMaxFutureSkewSec {
		checkedAt = now
	}
	if len(routes) > maxBackhaulRoutesPerResponse {
		routes = routes[:maxBackhaulRoutesPerResponse]
	}

	// Validate carrier codes against the known allowlist and keep at most one
	// result per carrier per response so a single agent payload cannot pollute
	// backhaulWatcher state or amplify audit logs / webhooks.
	validByCode := make(map[string]diag.BackhaulResult, len(allowedBackhaulCarrierOrder))
	for _, r := range routes {
		code := strings.ToLower(strings.TrimSpace(r.Code))
		if !isAllowedBackhaulCarrierCode(code) {
			continue
		}
		if _, dup := validByCode[code]; dup {
			continue
		}
		r.Code = code
		r.Grade = strings.ToLower(strings.TrimSpace(r.Grade))
		r.Raw = ""
		validByCode[code] = r
	}
	if len(validByCode) == 0 {
		return
	}

	type downgradeEvent struct {
		prev   backhaulSnapshot
		result diag.BackhaulResult
	}
	var downgrades []downgradeEvent

	s.backhaul.mu.Lock()
	perCarrier := s.backhaul.lastGrades[nodeID]
	if perCarrier == nil {
		perCarrier = make(map[string]backhaulSnapshot, len(allowedBackhaulCarrierOrder))
		s.backhaul.lastGrades[nodeID] = perCarrier
	}
	for _, code := range allowedBackhaulCarrierOrder {
		r, ok := validByCode[code]
		if !ok || r.Error != "" || !isValidBackhaulGrade(r.Grade) {
			continue
		}
		prev, hasPrev := perCarrier[code]
		if hasPrev && prev.Grade == "premium" && (r.Grade == "standard" || r.Grade == "unknown") {
			downgrades = append(downgrades, downgradeEvent{prev: prev, result: r})
		}
		perCarrier[code] = backhaulSnapshot{
			Grade: r.Grade,
			Route: r.Route,
		}
	}

	prevCache := s.backhaul.latestByNode[nodeID]
	// Merge partial single-carrier checks into existing cached routes so all 3 carriers stay visible.
	mergedByCode := make(map[string]diag.BackhaulResult, len(allowedBackhaulCarrierOrder))
	for _, r := range prevCache.Routes {
		code := strings.ToLower(strings.TrimSpace(r.Code))
		if isAllowedBackhaulCarrierCode(code) {
			r.Code = code
			mergedByCode[code] = r
		}
	}
	for code, r := range validByCode {
		mergedByCode[code] = r
	}
	mergedRoutes := make([]diag.BackhaulResult, 0, len(mergedByCode))
	for _, code := range allowedBackhaulCarrierOrder {
		if r, ok := mergedByCode[code]; ok {
			mergedRoutes = append(mergedRoutes, r)
		}
	}

	nextCache := backhaulNodeCache{
		CheckedAt:            checkedAt,
		Routes:               mergedRoutes,
		LastDowngradedAt:     prevCache.LastDowngradedAt,
		LastDowngradeSummary: prevCache.LastDowngradeSummary,
	}
	if len(downgrades) > 0 {
		dg := downgrades[0]
		nextCache.LastDowngradedAt = checkedAt
		nextCache.LastDowngradeSummary = fmt.Sprintf("%s: %s → %s", dg.result.Carrier, dg.prev.Route, dg.result.Route)
	}
	s.backhaul.latestByNode[nodeID] = nextCache
	s.backhaul.mu.Unlock()

	for _, dg := range downgrades {
		r := dg.result
		s.recordAudit(
			"system",
			"node.route_downgrade",
			"node",
			nodeID,
			fmt.Sprintf("节点 %s %s(%s) 回程路由降级：%s (%s) → %s (%s)", nodeName, r.Carrier, r.City, dg.prev.Route, dg.prev.Grade, r.Route, r.Grade),
		)
		s.hub.Hooks().Emit(hooks.EventRouteDowngrade, map[string]any{
			"node_id":       nodeID,
			"node_name":     nodeName,
			"carrier":       r.Carrier,
			"code":          r.Code,
			"city":          r.City,
			"prev_route":    dg.prev.Route,
			"prev_grade":    dg.prev.Grade,
			"current_route": r.Route,
			"current_grade": r.Grade,
			"hops":          r.Hops,
		})
	}
}

func buildBackhaulNodeRecord(n protocol.NodeItem, cache backhaulNodeCache) BackhaulNodeRecord {
	routes := cache.Routes
	if routes == nil {
		routes = []diag.BackhaulResult{}
	}
	return BackhaulNodeRecord{
		NodeID:               n.ID,
		NodeName:             n.Name,
		Region:               n.Region,
		Group:                n.Group,
		Status:               n.Status,
		CheckedAt:            cache.CheckedAt,
		Routes:               routes,
		LastDowngradedAt:     cache.LastDowngradedAt,
		LastDowngradeSummary: cache.LastDowngradeSummary,
	}
}

func (s *Server) handleListNodesBackhaul(w http.ResponseWriter, r *http.Request) {
	nodeID := strings.TrimSpace(r.URL.Query().Get("node_id"))
	if nodeID != "" {
		node, err := s.hub.SnapshotNode(nodeID, false, false, false)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}

		s.backhaul.mu.Lock()
		running := s.backhaul.running
		var lastPass int64
		if !s.backhaul.lastCheckedAt.IsZero() {
			lastPass = s.backhaul.lastCheckedAt.Unix()
		}
		records := make([]BackhaulNodeRecord, 0, 1)
		if node != nil {
			cache := s.backhaul.latestByNode[node.ID]
			records = append(records, buildBackhaulNodeRecord(*node, cache))
		}
		s.backhaul.mu.Unlock()

		writeOK(w, http.StatusOK, map[string]any{
			"running":         running,
			"last_checked_at": lastPass,
			"items":           records,
		})
		return
	}

	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	s.backhaul.mu.Lock()
	running := s.backhaul.running
	var lastPass int64
	if !s.backhaul.lastCheckedAt.IsZero() {
		lastPass = s.backhaul.lastCheckedAt.Unix()
	}
	records := make([]BackhaulNodeRecord, 0, len(nodes))
	for _, n := range nodes {
		cache := s.backhaul.latestByNode[n.ID]
		records = append(records, buildBackhaulNodeRecord(n, cache))
	}
	s.backhaul.mu.Unlock()

	writeOK(w, http.StatusOK, map[string]any{
		"running":         running,
		"last_checked_at": lastPass,
		"items":           records,
	})
}

func (s *Server) handleRefreshNodesBackhaul(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	started := s.startBackhaulWatch(true)
	if started {
		s.recordAudit(actor, "node.backhaul_refresh", "system", "backhaul", "手动触发全机群三网回程路由巡检")
	}
	writeOK(w, http.StatusOK, map[string]any{
		"started": started,
		"running": true,
	})
}

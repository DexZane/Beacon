package api

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"beacon/internal/diag"
	"beacon/internal/hooks"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

const backhaulWatchInterval = 6 * time.Hour

type backhaulSnapshot struct {
	Grade string
	Route string
}

type backhaulWatcher struct {
	mu            sync.Mutex
	running       bool
	lastCheckedAt time.Time
	lastGrades    map[string]map[string]backhaulSnapshot
}

func newBackhaulWatcher() *backhaulWatcher {
	return &backhaulWatcher{
		lastGrades: make(map[string]map[string]backhaulSnapshot),
	}
}

type backhaulPayload struct {
	CheckedAt int64                 `json:"checked_at"`
	Routes    []diag.BackhaulResult `json:"routes"`
}

func (s *Server) maybeRunBackhaulWatch() {
	if s.backhaul == nil {
		return
	}
	now := time.Now()
	s.backhaul.mu.Lock()
	if s.backhaul.running || (!s.backhaul.lastCheckedAt.IsZero() && now.Sub(s.backhaul.lastCheckedAt) < backhaulWatchInterval) {
		s.backhaul.mu.Unlock()
		return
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
			s.evaluateBackhaulResults(node.ID, node.Name, payload.Routes)
		}()
	}
	wg.Wait()
}

func (s *Server) evaluateBackhaulResults(nodeID, nodeName string, routes []diag.BackhaulResult) {
	if s.backhaul == nil || len(routes) == 0 {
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
		perCarrier = make(map[string]backhaulSnapshot)
		s.backhaul.lastGrades[nodeID] = perCarrier
	}
	for _, r := range routes {
		if r.Error != "" || r.Code == "" || r.Grade == "" {
			continue
		}
		prev, hasPrev := perCarrier[r.Code]
		if hasPrev && prev.Grade == "premium" && (r.Grade == "standard" || r.Grade == "unknown") {
			downgrades = append(downgrades, downgradeEvent{prev: prev, result: r})
		}
		perCarrier[r.Code] = backhaulSnapshot{
			Grade: r.Grade,
			Route: r.Route,
		}
	}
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

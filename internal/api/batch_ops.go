package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"beacon/internal/matcher"
	"beacon/internal/ops"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

type batchOpsItemResult struct {
	NodeID     string `json:"node_id"`
	NodeName   string `json:"node_name"`
	Status     string `json:"status"` // ok | error | offline
	DurationMs int64  `json:"duration_ms"`
	Output     string `json:"output"`
	Error      string `json:"error,omitempty"`
}

func (s *Server) handleNodesBatchOps(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		IDs        []string               `json:"ids"`
		Selector   *protocol.SelectorRule `json:"selector"`
		Action     string                 `json:"action"`
		Target     string                 `json:"target"`
		TimeoutSec int                    `json:"timeout_sec"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	if err := ops.Validate(body.Action, body.Target); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, err.Error())
		return
	}
	if strings.EqualFold(strings.TrimSpace(body.Action), "service_restart") {
		if !s.checkStepUp(w, r) {
			return
		}
	}
	timeoutSec := body.TimeoutSec
	if timeoutSec <= 0 || timeoutSec > 25 {
		timeoutSec = 12
	}

	allNodes, err := s.core.ListNodes()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	idSet := make(map[string]bool, len(body.IDs))
	for _, id := range body.IDs {
		if id = strings.TrimSpace(id); id != "" {
			idSet[id] = true
		}
	}

	targets := make([]protocol.NodeItem, 0)
	for _, n := range allNodes {
		if len(idSet) > 0 {
			if idSet[n.ID] {
				targets = append(targets, n)
			}
			continue
		}
		if body.Selector != nil && matcher.Matches(n.Group, n.Tags, *body.Selector) {
			targets = append(targets, n)
		}
	}
	if len(targets) == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "未匹配到任何目标节点")
		return
	}
	if len(targets) > 64 {
		targets = targets[:64]
	}

	action := strings.ToLower(strings.TrimSpace(body.Action))
	target := strings.TrimSpace(body.Target)
	results := make([]batchOpsItemResult, len(targets))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup

	for i, node := range targets {
		wg.Add(1)
		go func(idx int, n protocol.NodeItem) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			ctx, cancel := context.WithTimeout(r.Context(), time.Duration(timeoutSec+3)*time.Second)
			defer cancel()
			res, err := s.hub.RunNodeOps(ctx, n.ID, protocol.AgentOpsRequest{
				ID:         "bops-" + core.RandomHex(5),
				Action:     action,
				Target:     target,
				TimeoutSec: timeoutSec,
			})
			if err != nil {
				st := "error"
				if strings.Contains(strings.ToLower(err.Error()), "offline") {
					st = "offline"
				}
				results[idx] = batchOpsItemResult{
					NodeID:   n.ID,
					NodeName: n.Name,
					Status:   st,
					Error:    err.Error(),
				}
				return
			}
			st := "ok"
			if !res.OK {
				st = "error"
			}
			results[idx] = batchOpsItemResult{
				NodeID:     n.ID,
				NodeName:   n.Name,
				Status:     st,
				DurationMs: res.DurationMs,
				Output:     res.Output,
				Error:      res.Error,
			}
		}(i, node)
	}
	wg.Wait()

	okCount := 0
	for _, r := range results {
		if r.Status == "ok" {
			okCount++
		}
	}
	s.recordAudit(actor, "node.batch_ops", "node", fmt.Sprintf("%d nodes", len(targets)), fmt.Sprintf("批量执行受控指令 %s (%d/%d 成功)", action, okCount, len(targets)))
	writeOK(w, http.StatusOK, map[string]any{
		"action":  action,
		"target":  target,
		"total":   len(results),
		"success": okCount,
		"results": results,
	})
}

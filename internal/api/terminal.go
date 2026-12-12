package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

const defaultPTYIdleTimeout = 15 * time.Minute

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.currentActor(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
		return
	}
	if !s.checkStepUp(w, r) {
		return
	}
	nodeID := r.PathValue("id")
	node, err := s.core.GetNode(nodeID)
	if err != nil || node == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "节点不存在")
		return
	}

	conn, err := streamWSUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(64 << 10)

	idleTimeout := s.ptyIdleTimeout
	if idleTimeout <= 0 {
		idleTimeout = defaultPTYIdleTimeout
	}

	sessionID := "pty-" + core.RandomHex(8)
	outCh := s.hub.RegisterPTYSession(sessionID)
	defer s.hub.UnregisterPTYSession(sessionID)

	if err := s.hub.SendPTYToAgent(nodeID, protocol.AgentPTYMessage{
		Type:      "pty.open",
		SessionID: sessionID,
		Cols:      100,
		Rows:      30,
	}); err != nil {
		errText := "节点终端启动失败: " + err.Error()
		if errors.Is(err, hub.ErrAgentOffline) {
			errText = "目标节点当前不在线，无法建立终端连接"
		}
		_ = conn.WriteJSON(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sessionID,
			Error:     errText,
		})
		return
	}

	startedAt := time.Now()
	var bytesIn atomic.Int64
	var bytesOut atomic.Int64
	var closeReason atomic.Value
	closeReason.Store("client_closed")

	activityCh := make(chan struct{}, 1)
	touchActivity := func() {
		select {
		case activityCh <- struct{}{}:
		default:
		}
	}

	s.recordAudit(actor, "node.terminal_open", "node", nodeID, fmt.Sprintf("开启节点 %s 远程终端会话 (%s)", node.Name, sessionID))
	defer func() {
		_ = s.hub.SendPTYToAgent(nodeID, protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sessionID,
		})
		dur := time.Since(startedAt).Round(time.Second)
		reason, _ := closeReason.Load().(string)
		s.recordAudit(
			actor,
			"node.terminal_close",
			"node",
			nodeID,
			fmt.Sprintf("关闭节点 %s 远程终端会话 (%s，耗时 %s，输入 %d B / 输出 %d B，原因 %s)", node.Name, sessionID, dur, bytesIn.Load(), bytesOut.Load(), reason),
		)
	}()

	done := make(chan struct{})
	// Forward agent -> browser
	go func() {
		defer close(done)
		for msg := range outCh {
			if len(msg.Data) > 0 {
				bytesOut.Add(int64(len(msg.Data)))
				touchActivity()
			}
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := conn.WriteJSON(msg); err != nil {
				return
			}
			if msg.Type == "pty.close" {
				closeReason.Store("agent_closed")
				return
			}
		}
	}()

	// Forward browser -> agent
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var in protocol.AgentPTYMessage
			if err := json.Unmarshal(raw, &in); err != nil {
				continue
			}
			switch in.Type {
			case "pty.in":
				bytesIn.Add(int64(len(in.Data)))
				touchActivity()
				in.SessionID = sessionID
				if err := s.hub.SendPTYToAgent(nodeID, in); err != nil {
					return
				}
			case "pty.resize":
				touchActivity()
				in.SessionID = sessionID
				if err := s.hub.SendPTYToAgent(nodeID, in); err != nil {
					return
				}
			case "pty.close":
				return
			}
		}
	}()

	idleTimer := time.NewTimer(idleTimeout)
	defer idleTimer.Stop()

	for {
		select {
		case <-activityCh:
			if !idleTimer.Stop() {
				select {
				case <-idleTimer.C:
				default:
				}
			}
			idleTimer.Reset(idleTimeout)
		case <-idleTimer.C:
			closeReason.Store("idle_timeout")
			_ = conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
			_ = conn.WriteJSON(protocol.AgentPTYMessage{
				Type:      "pty.close",
				SessionID: sessionID,
				Error:     fmt.Sprintf("终端空闲超时（%s 无活动），会话已自动断开", idleTimeout),
			})
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "idle_timeout"), time.Now().Add(time.Second))
			return
		case <-done:
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "closed"), time.Now().Add(time.Second))
			return
		case <-readDone:
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "closed"), time.Now().Add(time.Second))
			return
		}
	}
}

package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.currentActor(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, protocol.ErrUnauthorized, "请先登录管理控制台")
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

	s.recordAudit(actor, "node.terminal_open", "node", nodeID, fmt.Sprintf("开启节点 %s 远程终端会话 (%s)", node.Name, sessionID))
	defer func() {
		_ = s.hub.SendPTYToAgent(nodeID, protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sessionID,
		})
		s.recordAudit(actor, "node.terminal_close", "node", nodeID, fmt.Sprintf("关闭节点 %s 远程终端会话 (%s)", node.Name, sessionID))
	}()

	done := make(chan struct{})
	// Forward agent -> browser
	go func() {
		defer close(done)
		for msg := range outCh {
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := conn.WriteJSON(msg); err != nil {
				return
			}
			if msg.Type == "pty.close" {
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
			case "pty.in", "pty.resize":
				in.SessionID = sessionID
				if err := s.hub.SendPTYToAgent(nodeID, in); err != nil {
					return
				}
			case "pty.close":
				return
			}
		}
	}()

	select {
	case <-done:
	case <-readDone:
	}
	_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "closed"), time.Now().Add(time.Second))
}

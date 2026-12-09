package pty

import (
	"context"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	maxConcurrentSessions = 2
	idleTimeout           = 10 * time.Minute
	maxOutputChunkBytes   = 8192
)

type session struct {
	id         string
	cancel     context.CancelFunc
	stdin      io.WriteCloser
	lastActive time.Time
	mu         sync.Mutex
}

func (s *session) touch() {
	s.mu.Lock()
	s.lastActive = time.Now()
	s.mu.Unlock()
}

func (s *session) write(data string) error {
	s.touch()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stdin == nil {
		return io.ErrClosedPipe
	}
	_, err := io.WriteString(s.stdin, data)
	return err
}

func (s *session) close() {
	s.mu.Lock()
	if s.stdin != nil {
		_ = s.stdin.Close()
		s.stdin = nil
	}
	cancel := s.cancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// Manager manages controlled interactive shell sessions on the agent.
// Disabled by default; only active when allowPTY is explicitly true (-allow-pty).
type Manager struct {
	allowPTY bool
	send     func(protocol.AgentPTYMessage)
	mu       sync.Mutex
	sessions map[string]*session
}

func NewManager(allowPTY bool, send func(protocol.AgentPTYMessage)) *Manager {
	return &Manager{
		allowPTY: allowPTY,
		send:     send,
		sessions: make(map[string]*session),
	}
}

func (m *Manager) Handle(parentCtx context.Context, msg protocol.AgentPTYMessage) {
	sid := strings.TrimSpace(msg.SessionID)
	if sid == "" {
		return
	}
	switch msg.Type {
	case "pty.open":
		m.open(parentCtx, sid)
	case "pty.in":
		m.mu.Lock()
		s := m.sessions[sid]
		m.mu.Unlock()
		if s != nil {
			_ = s.write(msg.Data)
		}
	case "pty.resize":
		// Pipe-based zero-CGO shell does not require ioctl TIOCSWINSZ; acknowledge activity.
		m.mu.Lock()
		s := m.sessions[sid]
		m.mu.Unlock()
		if s != nil {
			s.touch()
		}
	case "pty.close":
		m.closeSession(sid)
	}
}

func (m *Manager) open(parentCtx context.Context, sid string) {
	if !m.allowPTY {
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "该节点未启用远程终端（需在 Agent 启动参数中显式开启 -allow-pty）",
		})
		return
	}

	m.mu.Lock()
	if _, exists := m.sessions[sid]; exists {
		m.mu.Unlock()
		return
	}
	if len(m.sessions) >= maxConcurrentSessions {
		m.mu.Unlock()
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "并发终端会话数已达上限（最多 2 个）",
		})
		return
	}

	shellPath, shellArgs := detectShell()
	ctx, cancel := context.WithCancel(parentCtx)
	cmd := exec.CommandContext(ctx, shellPath, shellArgs...)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "PS1=$ ")

	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		m.mu.Unlock()
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "创建终端输入通道失败: " + err.Error(),
		})
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		_ = stdin.Close()
		m.mu.Unlock()
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "创建终端输出通道失败: " + err.Error(),
		})
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		_ = stdin.Close()
		m.mu.Unlock()
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "创建终端错误通道失败: " + err.Error(),
		})
		return
	}

	if err := cmd.Start(); err != nil {
		cancel()
		_ = stdin.Close()
		m.mu.Unlock()
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     "启动 Shell 失败: " + err.Error(),
		})
		return
	}

	sess := &session{
		id:         sid,
		cancel:     cancel,
		stdin:      stdin,
		lastActive: time.Now(),
	}
	m.sessions[sid] = sess
	m.mu.Unlock()

	m.send(protocol.AgentPTYMessage{
		Type:      "pty.out",
		SessionID: sid,
		Data:      "Beacon 远程终端已连接 (" + shellPath + ")，空闲 10 分钟自动断开。\r\n",
	})

	var wg sync.WaitGroup
	pump := func(r io.Reader) {
		defer wg.Done()
		buf := make([]byte, maxOutputChunkBytes)
		for {
			n, readErr := r.Read(buf)
			if n > 0 {
				sess.touch()
				m.send(protocol.AgentPTYMessage{
					Type:      "pty.out",
					SessionID: sid,
					Data:      string(buf[:n]),
				})
			}
			if readErr != nil {
				return
			}
		}
	}

	wg.Add(2)
	go pump(stdout)
	go pump(stderr)

	// Idle watchdog
	stopWatch := make(chan struct{})
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				sess.mu.Lock()
				idle := time.Since(sess.lastActive)
				sess.mu.Unlock()
				if idle >= idleTimeout {
					m.send(protocol.AgentPTYMessage{
						Type:      "pty.out",
						SessionID: sid,
						Data:      "\r\n[终端空闲超时，已自动关闭]\r\n",
					})
					sess.close()
					return
				}
			case <-stopWatch:
				return
			case <-ctx.Done():
				return
			}
		}
	}()

	go func() {
		wg.Wait()
		err := cmd.Wait()
		close(stopWatch)
		m.mu.Lock()
		delete(m.sessions, sid)
		m.mu.Unlock()

		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		m.send(protocol.AgentPTYMessage{
			Type:      "pty.close",
			SessionID: sid,
			Error:     errMsg,
		})
	}()
}

func (m *Manager) closeSession(sid string) {
	m.mu.Lock()
	s := m.sessions[sid]
	delete(m.sessions, sid)
	m.mu.Unlock()
	if s != nil {
		s.close()
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	list := make([]*session, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.sessions = make(map[string]*session)
	m.mu.Unlock()
	for _, s := range list {
		s.close()
	}
}

func detectShell() (string, []string) {
	if runtime.GOOS == "windows" {
		return "cmd.exe", nil
	}
	if _, err := os.Stat("/bin/bash"); err == nil {
		return "/bin/bash", []string{"--noprofile", "--norc"}
	}
	return "/bin/sh", nil
}

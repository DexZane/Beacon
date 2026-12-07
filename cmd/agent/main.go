package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/probe"
	"beacon/internal/protocol"
)

const agentVersion = "v1.0.0"

type savedState struct {
	NodeID    string `json:"node_id"`
	NodeToken string `json:"node_token"`
}

func normalizeArgs(args []string) []string {
	if len(args) > 1 {
		sub := strings.ToLower(strings.TrimSpace(args[1]))
		// 兼容 `beacon-agent enroll --server ...` 与 `beacon-agent -server ...` 两种调用习惯
		if sub == "enroll" || sub == "run" || sub == "start" {
			return append([]string{args[0]}, args[2:]...)
		}
	}
	return args
}

func main() {
	os.Args = normalizeArgs(os.Args)

	serverURL := flag.String("server", "http://localhost:8080", "Beacon 服务端地址")
	enrollToken := flag.String("token", "", "首次注册 Enroll Token")
	name := flag.String("name", "", "节点名称（默认主机名）")
	group := flag.String("group", "prod", "节点分组")
	tagsRaw := flag.String("tags", "", "节点标签（逗号分隔）")
	region := flag.String("region", "LOCAL", "节点区域标识")
	stateFile := flag.String("state", defaultStatePath(), "节点持久凭证文件路径")
	flag.Parse()

	hostName := strings.TrimSpace(*name)
	if hostName == "" {
		if h, err := os.Hostname(); err == nil && h != "" {
			hostName = h
		} else {
			hostName = "beacon-node"
		}
	}

	tags := []string{}
	for _, t := range strings.Split(*tagsRaw, ",") {
		if s := strings.TrimSpace(t); s != "" {
			tags = append(tags, s)
		}
	}

	wsURL, err := toAgentWSURL(*serverURL)
	if err != nil {
		log.Fatalf("invalid server url: %v", err)
	}

	col := collector.New()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			log.Println("beacon-agent shutting down")
			return
		}
		connectedAt := time.Now()
		err := runSession(ctx, col, wsURL, strings.TrimSpace(*enrollToken), hostName, *group, tags, *region, *stateFile)
		if ctx.Err() != nil {
			log.Println("beacon-agent stopped")
			return
		}
		if time.Since(connectedAt) > 30*time.Second {
			backoff = 2 * time.Second
		}
		if err != nil {
			log.Printf("agent disconnected: %v (reconnecting in %s)", err, backoff)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func defaultStatePath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ".beacon-agent.json"
	}
	return filepath.Join(home, ".beacon-agent.json")
}

func loadState(path string) savedState {
	raw, err := os.ReadFile(path)
	if err != nil {
		return savedState{}
	}
	var st savedState
	_ = json.Unmarshal(raw, &st)
	return st
}

func saveState(path string, st savedState) {
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		_ = os.MkdirAll(dir, 0o700)
	}
	raw, _ := json.MarshalIndent(st, "", "  ")
	_ = os.WriteFile(path, raw, 0o600)
}

func toAgentWSURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "https", "wss":
		u.Scheme = "wss"
	case "http", "ws", "":
		u.Scheme = "ws"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws/agent"
	return u.String(), nil
}

func runSession(
	ctx context.Context,
	col *collector.Collector,
	wsURL, enrollToken, name, group string,
	tags []string,
	region, statePath string,
) error {
	dialer := *websocket.DefaultDialer
	dialer.HandshakeTimeout = 10 * time.Second
	conn, _, err := dialer.DialContext(ctx, wsURL, nil)
	if err != nil {
		return err
	}
	defer conn.Close()

	st := loadState(statePath)
	spec := col.Static()

	hello := protocol.AgentHello{
		Type:        "agent.hello",
		NodeToken:   st.NodeToken,
		EnrollToken: enrollToken,
		Name:        name,
		Group:       group,
		Tags:        tags,
		Region:      region,
		OS:          spec.OS,
		Arch:        spec.Arch,
		CPUCores:    spec.CPUCores,
		MemTotal:    spec.MemTotal,
		DiskTotal:   spec.DiskTotal,
		Version:     agentVersion,
	}
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := conn.WriteJSON(hello); err != nil {
		return err
	}

	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var welcome protocol.AgentWelcome
	if err := conn.ReadJSON(&welcome); err != nil {
		return err
	}
	_ = conn.SetReadDeadline(time.Time{})

	if welcome.NodeToken != "" {
		saveState(statePath, savedState{
			NodeID:    welcome.NodeID,
			NodeToken: welcome.NodeToken,
		})
		log.Printf("enrolled as node %s (token saved to %s)", welcome.NodeID, statePath)
	} else {
		log.Printf("connected as node %s", welcome.NodeID)
	}

	var (
		cfgMu        sync.RWMutex
		cfgVer       = 0
		intervalMs   = 2000
		activeProbes = []protocol.AgentProbeSpec{}
		lastProbeRun = map[string]int64{}
		writeMu      sync.Mutex
	)

	done := make(chan error, 1)
	go func() {
		for {
			var msg protocol.ConfigSyncMessage
			if err := conn.ReadJSON(&msg); err != nil {
				done <- err
				return
			}
			if msg.Type == "config.sync" {
				cfgMu.Lock()
				cfgVer = msg.ConfigVersion
				if msg.ReportIntervalMs >= 1000 {
					intervalMs = msg.ReportIntervalMs
				}
				activeProbes = msg.Probes
				cfgMu.Unlock()
				log.Printf("synced config v%d (%d probes, interval=%dms)", msg.ConfigVersion, len(msg.Probes), msg.ReportIntervalMs)
			}
		}
	}()

	sendReport := func() error {
		cfgMu.RLock()
		curVer := cfgVer
		probesCopy := append([]protocol.AgentProbeSpec(nil), activeProbes...)
		cfgMu.RUnlock()

		now := time.Now().Unix()
		live := col.Snapshot()

		var due []protocol.AgentProbeSpec
		for _, p := range probesCopy {
			interval := int64(p.IntervalSec)
			if interval <= 0 {
				interval = 60
			}
			if now-lastProbeRun[p.ID] >= interval {
				lastProbeRun[p.ID] = now
				due = append(due, p)
			}
		}

		// 并发执行到期拨测任务，避免单个超时目标阻塞心跳上报
		probeResults := make([]protocol.AgentProbeResult, len(due))
		if len(due) > 0 {
			var wg sync.WaitGroup
			wg.Add(len(due))
			for i, p := range due {
				go func(idx int, spec protocol.AgentProbeSpec) {
					defer wg.Done()
					probeResults[idx] = protocol.AgentProbeResult{
						TaskID:    spec.ID,
						TS:        now,
						LatencyMs: probe.Run(spec),
					}
				}(i, p)
			}
			wg.Wait()
		}

		rep := protocol.TelemetryReport{
			Type:          "telemetry.report",
			SyncedVersion: curVer,
			Live:          live,
			ProbeResults:  probeResults,
		}

		writeMu.Lock()
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		err := conn.WriteJSON(rep)
		writeMu.Unlock()
		return err
	}

	// 连接建立后先上报一次初始快照，实现控制台秒级亮灯
	if err := sendReport(); err != nil {
		return err
	}

	for {
		cfgMu.RLock()
		curInterval := time.Duration(intervalMs) * time.Millisecond
		cfgMu.RUnlock()

		select {
		case <-ctx.Done():
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "shutdown"), time.Now().Add(time.Second))
			return nil
		case err := <-done:
			return err
		case <-time.After(curInterval):
		}

		if err := sendReport(); err != nil {
			return err
		}
	}
}

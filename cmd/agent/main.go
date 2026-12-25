package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/diag"
	"beacon/internal/ops"
	"beacon/internal/protocol"
	"beacon/internal/pty"
	"beacon/internal/version"
)

type savedState struct {
	NodeID    string `json:"node_id"`
	NodeToken string `json:"node_token"`
}

type sessionConfig struct {
	WSURL           string
	EnrollToken     string
	Name            string
	Group           string
	Tags            []string
	Region          string
	StatePath       string
	DetectIP        bool
	FallbackLANIP   bool
	NoGeo           bool
	AllowOpsRestart bool
	AllowPTY        bool
	ProxyFn         func(*http.Request) (*url.URL, error)
	IPDetector      func(ctx context.Context) collector.PublicIPResult
	GeoDetector     func(ctx context.Context) collector.GeoInfo
	LookupTimeout   time.Duration
	MetadataCache   *networkMetadataCache
	Upgrader        *Upgrader
}

const (
	defaultNetworkLookupTimeout    = 3 * time.Second
	defaultMetadataCacheTTL        = 15 * time.Minute
	defaultMetadataFailureCooldown = 2 * time.Minute
)

type networkMetadataCache struct {
	mu              sync.Mutex
	positiveTTL     time.Duration
	failureCooldown time.Duration
	now             func() time.Time

	hasIP       bool
	ipResult    collector.PublicIPResult
	ipExpiresAt time.Time

	hasGeo       bool
	geoInfo      collector.GeoInfo
	geoExpiresAt time.Time
}

func newNetworkMetadataCache(positiveTTL, failureCooldown time.Duration) *networkMetadataCache {
	if positiveTTL <= 0 {
		positiveTTL = defaultMetadataCacheTTL
	}
	if failureCooldown <= 0 {
		failureCooldown = defaultMetadataFailureCooldown
	}
	return &networkMetadataCache{
		positiveTTL:     positiveTTL,
		failureCooldown: failureCooldown,
		now:             time.Now,
	}
}

func (c *networkMetadataCache) getIP() (collector.PublicIPResult, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.hasIP || !c.now().Before(c.ipExpiresAt) {
		return collector.PublicIPResult{}, false
	}
	return c.ipResult, true
}

func (c *networkMetadataCache) setIP(res collector.PublicIPResult) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ttl := c.failureCooldown
	if res.IPv4 != "" || res.IPv6 != "" {
		ttl = c.positiveTTL
	}
	c.ipResult = res
	c.hasIP = true
	c.ipExpiresAt = c.now().Add(ttl)
}

func (c *networkMetadataCache) getGeo() (collector.GeoInfo, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.hasGeo || !c.now().Before(c.geoExpiresAt) {
		return collector.GeoInfo{}, false
	}
	return c.geoInfo, true
}

func (c *networkMetadataCache) setGeo(info collector.GeoInfo) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ttl := c.failureCooldown
	if hasGeoMetadata(info) {
		ttl = c.positiveTTL
	}
	c.geoInfo = info
	c.hasGeo = true
	c.geoExpiresAt = c.now().Add(ttl)
}

func hasGeoMetadata(info collector.GeoInfo) bool {
	return info.HasCoords() || info.ASN != "" || info.ISP != "" || info.CountryCode != ""
}

func resolveNetworkMetadata(ctx context.Context, cfg sessionConfig) (collector.PublicIPResult, collector.GeoInfo) {
	var (
		pubIPs collector.PublicIPResult
		geo    collector.GeoInfo
	)

	needIP := cfg.DetectIP
	needGeo := cfg.DetectIP && !cfg.NoGeo

	if needIP && cfg.MetadataCache != nil {
		if cached, ok := cfg.MetadataCache.getIP(); ok {
			pubIPs = cached
			needIP = false
		}
	}
	if needGeo && cfg.MetadataCache != nil {
		if cached, ok := cfg.MetadataCache.getGeo(); ok {
			geo = cached
			needGeo = false
		}
	}

	if needIP || needGeo {
		timeout := cfg.LookupTimeout
		if timeout <= 0 {
			timeout = defaultNetworkLookupTimeout
		}
		lookupCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()

		var wg sync.WaitGroup
		if needIP {
			wg.Add(1)
			go func() {
				defer wg.Done()
				var res collector.PublicIPResult
				if cfg.IPDetector != nil {
					res = cfg.IPDetector(lookupCtx)
				} else {
					res = collector.DetectPublicIPs(lookupCtx, timeout)
				}
				pubIPs = res
				if cfg.MetadataCache != nil && ctx.Err() == nil {
					cfg.MetadataCache.setIP(res)
				}
			}()
		}
		if needGeo {
			wg.Add(1)
			go func() {
				defer wg.Done()
				var res collector.GeoInfo
				if cfg.GeoDetector != nil {
					res = cfg.GeoDetector(lookupCtx)
				} else {
					res = collector.DetectGeoInfo(lookupCtx, timeout)
				}
				geo = res
				if cfg.MetadataCache != nil && ctx.Err() == nil {
					cfg.MetadataCache.setGeo(res)
				}
			}()
		}
		wg.Wait()
	}

	if pubIPs.IPv4 == "" && cfg.FallbackLANIP {
		pubIPs.IPv4 = collector.FindPrivateIPv4()
	}
	return pubIPs, geo
}

func normalizeArgs(args []string) []string {
	if len(args) > 1 {
		sub := strings.ToLower(strings.TrimSpace(args[1]))
		// 兼容 `beacon-agent enroll --server ...`、`beacon-agent version` 与 `beacon-agent -server ...` 调用习惯
		if sub == "enroll" || sub == "run" || sub == "start" {
			return append([]string{args[0]}, args[2:]...)
		}
		if sub == "version" {
			return append([]string{args[0], "-version"}, args[2:]...)
		}
	}
	return args
}

func splitCSV(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if s := strings.TrimSpace(part); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func buildProxyFunc(proxyRaw string) (func(*http.Request) (*url.URL, error), error) {
	p := strings.TrimSpace(proxyRaw)
	if p == "" {
		return http.ProxyFromEnvironment, nil
	}
	u, err := url.Parse(p)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("invalid -proxy url %q", proxyRaw)
	}
	return http.ProxyURL(u), nil
}

func main() {
	rawArgs := append([]string(nil), os.Args...)
	execPath, _ := defaultExecutablePath()
	isRelaySubcmd := len(os.Args) > 1 && strings.EqualFold(strings.TrimSpace(os.Args[1]), "relay")
	if isRelaySubcmd {
		os.Args = append([]string{os.Args[0]}, os.Args[2:]...)
	} else {
		os.Args = normalizeArgs(os.Args)
	}

	showVersion := flag.Bool("version", false, "打印版本信息并退出")
	serverURL := flag.String("server", "http://localhost:8080", "Beacon 服务端地址")
	enrollToken := flag.String("token", "", "首次注册 Enroll Token")
	name := flag.String("name", "", "节点名称（默认主机名）")
	group := flag.String("group", "prod", "节点分组")
	tagsRaw := flag.String("tags", "", "节点标签（逗号分隔）")
	region := flag.String("region", "LOCAL", "节点区域标识")
	stateFile := flag.String("state", defaultStatePath(), "节点持久凭证文件路径")
	nicIncludeRaw := flag.String("nic-include", "", "仅采集匹配的网卡名称（逗号分隔，支持通配符如 eth0,ens*）")
	nicExcludeRaw := flag.String("nic-exclude", "", "排除匹配的网卡名称（逗号分隔，支持通配符如 docker*,veth*）")
	diskExcludeRaw := flag.String("disk-exclude", "", "排除匹配的磁盘挂载点或文件系统（逗号分隔，如 /boot,/snap*,tmpfs）")
	detectIP := flag.Bool("detect-ip", true, "启动时探测公网 IPv4/IPv6 并上报")
	fallbackLANIP := flag.Bool("lan-ip", true, "无公网 IP 时回退上报内网私有 IPv4（适合科研内网集群）")
	proxyURL := flag.String("proxy", "", "出向代理地址（支持 http://, https://, socks5://，用于内网节点通过跳板出网）")
	relayListen := flag.String("relay-listen", "", "启动内网轻量中继监听地址（如 :8090），将内网节点请求转发至 -server")
	gpuMode := flag.String("gpu", "auto", "NVIDIA GPU 采集模式（auto | on | off，默认 auto）")
	gpuInterval := flag.Duration("gpu-interval", collector.DefaultGPUInterval, "GPU 指标采集最小间隔（默认 5s）")
	upgradePubKey := flag.String("upgrade-pubkey", UpgradePublicKey, "远程升级 Ed25519 公钥（hex 或 base64，可选）")
	collectorsDir := flag.String("collectors-dir", "", "自定义指标采集目录（默认 <state目录>/collectors.d，未设置时回退 /etc/beacon/collectors.d）")
	collectorsInterval := flag.Duration("collectors-interval", collector.DefaultExtInterval, "自定义指标采集最小间隔（默认 10s）")
	enableDocker := flag.Bool("docker", false, "启用本地 Docker 容器原生状态观测")
	dockerSocket := flag.String("docker-socket", "/var/run/docker.sock", "Docker Unix Socket 路径")
	servicesRaw := flag.String("services", "", "要观测存活状态的 systemd/OpenRC 服务列表（逗号分隔）")
	enableThermal := flag.Bool("thermal", false, "启用 Linux 硬件温度传感器观测")
	allowOpsRestart := flag.Bool("allow-ops-restart", false, "允许控制面通过受控指令远程重启系统服务（默认关闭）")
	allowPTY := flag.Bool("allow-pty", false, "允许管理员通过控制面建立远程终端会话（默认关闭，需显式开启）")
	disablePTY := flag.Bool("disable-pty", false, "强制禁用远程终端会话（优先级高于 -allow-pty，亦可通过环境变量 BEACON_DISABLE_PTY=1 开启）")
	noGeo := flag.Bool("no-geo", false, "禁用启动时公网 ASN/ISP 归属探测")
	allowInsecureUpgrade := flag.Bool("allow-insecure-upgrade", false, "允许通过明文 HTTP 下载远程升级包（默认仅允许 HTTPS）")
	flag.Parse()

	if *showVersion {
		fmt.Println(versionString())
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	listenAddr := strings.TrimSpace(*relayListen)
	if isRelaySubcmd || listenAddr != "" {
		if listenAddr == "" {
			listenAddr = ":8090"
		}
		if err := runRelayServer(ctx, listenAddr, *serverURL, *proxyURL); err != nil {
			log.Fatalf("relay exited with error: %v", err)
		}
		return
	}

	proxyFn, err := buildProxyFunc(*proxyURL)
	if err != nil {
		log.Fatalf("%v", err)
	}

	hostName := strings.TrimSpace(*name)
	if hostName == "" {
		if h, err := os.Hostname(); err == nil && h != "" {
			hostName = h
		} else {
			hostName = "beacon-node"
		}
	}

	tags := splitCSV(*tagsRaw)
	if tags == nil {
		tags = []string{}
	}

	wsURL, err := toAgentWSURL(*serverURL)
	if err != nil {
		log.Fatalf("invalid server url: %v", err)
	}

	enrollTok := strings.TrimSpace(*enrollToken)
	if enrollTok == "" {
		enrollTok = strings.TrimSpace(os.Getenv("BEACON_ENROLL_TOKEN"))
	}

	col := collector.NewWithOptions(collector.Options{
		NICInclude:         splitCSV(*nicIncludeRaw),
		NICExclude:         splitCSV(*nicExcludeRaw),
		DiskExclude:        splitCSV(*diskExcludeRaw),
		CollectorsDir:      resolveCollectorsDir(*collectorsDir, *stateFile),
		CollectorsInterval: *collectorsInterval,
		GPUMode:            *gpuMode,
		GPUInterval:        *gpuInterval,
		Native: collector.NativeOptions{
			EnableDocker:  *enableDocker,
			DockerSocket:  *dockerSocket,
			Services:      splitCSV(*servicesRaw),
			EnableThermal: *enableThermal,
		},
	})
	col.Start(ctx)
	defer col.Close()

	effectiveAllowPTY := *allowPTY && !*disablePTY && strings.TrimSpace(os.Getenv("BEACON_DISABLE_PTY")) != "1"
	sessCfg := sessionConfig{
		WSURL:           wsURL,
		EnrollToken:     enrollTok,
		Name:            hostName,
		Group:           *group,
		Tags:            tags,
		Region:          *region,
		StatePath:       *stateFile,
		DetectIP:        *detectIP,
		FallbackLANIP:   *fallbackLANIP,
		NoGeo:           *noGeo,
		AllowOpsRestart: *allowOpsRestart,
		AllowPTY:        effectiveAllowPTY,
		ProxyFn:         proxyFn,
		MetadataCache:   newNetworkMetadataCache(defaultMetadataCacheTTL, defaultMetadataFailureCooldown),
		Upgrader: &Upgrader{
			PublicKey:         strings.TrimSpace(*upgradePubKey),
			AllowInsecureHTTP: *allowInsecureUpgrade,
		},
	}

	ringBuf := newTelemetryRingBuffer(150)
	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			log.Println("beacon-agent shutting down")
			return
		}
		connectedAt := time.Now()
		err := runSession(ctx, col, sessCfg, ringBuf)
		if errors.Is(err, errUpgradeRestart) {
			if execPath != "" {
				log.Printf("beacon-agent upgraded cleanly, restarting via %s", execPath)
				if execErr := reexecSelf(execPath, rawArgs); execErr != nil {
					log.Printf("re-exec failed (%v), exiting for supervisor restart", execErr)
				}
			} else {
				log.Println("beacon-agent upgraded cleanly, exiting for supervisor restart")
			}
			return
		}
		if ctx.Err() != nil {
			log.Println("beacon-agent stopped")
			return
		}
		if time.Since(connectedAt) > 30*time.Second {
			backoff = 2 * time.Second
		}
		wait := jitteredBackoff(backoff)
		if err != nil {
			log.Printf("agent disconnected: %v (reconnecting in %s)", err, wait.Round(100*time.Millisecond))
		}
		// 断线等待期间按 2s 间隔采样写入进程内极轻量环形缓冲，重连后自动回补曲线空白
		sampleDuringDisconnect(ctx, col, ringBuf, wait)
		if ctx.Err() != nil {
			return
		}
		if backoff < 30*time.Second {
			backoff *= 2
			if backoff > 30*time.Second {
				backoff = 30 * time.Second
			}
		}
	}
}

// jitteredBackoff applies ±25% random jitter to prevent thundering-herd reconnect storms.
func jitteredBackoff(base time.Duration) time.Duration {
	if base <= 0 {
		return time.Second
	}
	factor := 0.75 + rand.Float64()*0.5
	return time.Duration(float64(base) * factor)
}

type telemetryRingBuffer struct {
	mu    sync.Mutex
	items []protocol.TelemetryBackfillPoint
	max   int
}

func newTelemetryRingBuffer(max int) *telemetryRingBuffer {
	if max <= 0 {
		max = 150
	}
	return &telemetryRingBuffer{max: max}
}

func (b *telemetryRingBuffer) Push(pt protocol.TelemetryBackfillPoint) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.items) >= b.max {
		b.items = b.items[1:]
	}
	b.items = append(b.items, pt)
}

func (b *telemetryRingBuffer) Drain() []protocol.TelemetryBackfillPoint {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.items) == 0 {
		return nil
	}
	out := b.items
	b.items = nil
	return out
}

func sampleDuringDisconnect(ctx context.Context, col *collector.Collector, buf *telemetryRingBuffer, wait time.Duration) {
	if buf == nil || wait <= 0 {
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
		return
	}
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	sampleTicker := time.NewTicker(2 * time.Second)
	defer sampleTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-deadline.C:
			return
		case <-sampleTicker.C:
			buf.Push(col.SnapshotContext(ctx).BackfillPoint())
		}
	}
}

func flushTelemetryBackfill(ringBuf *telemetryRingBuffer, supportsBatch bool, syncedVersion int, writeFn func(any) error) error {
	if ringBuf == nil {
		return nil
	}
	buffered := ringBuf.Drain()
	if len(buffered) == 0 {
		return nil
	}
	if supportsBatch {
		for start := 0; start < len(buffered); start += protocol.MaxTelemetryBackfillPoints {
			end := start + protocol.MaxTelemetryBackfillPoints
			if end > len(buffered) {
				end = len(buffered)
			}
			batch := protocol.TelemetryBackfill{
				Type:          protocol.CapabilityTelemetryBackfill,
				SyncedVersion: syncedVersion,
				Points:        buffered[start:end],
			}
			if err := writeFn(batch); err != nil {
				for _, rem := range buffered[start:] {
					ringBuf.Push(rem)
				}
				return err
			}
		}
		return nil
	}
	for i, pt := range buffered {
		rep := protocol.TelemetryReport{
			Type:          "telemetry.report",
			SyncedVersion: syncedVersion,
			Live:          pt.ToLiveSnapshot(),
		}
		if err := writeFn(rep); err != nil {
			for _, rem := range buffered[i:] {
				ringBuf.Push(rem)
			}
			return err
		}
	}
	return nil
}

func defaultStatePath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ".beacon-agent.json"
	}
	return filepath.Join(home, ".beacon-agent.json")
}

func resolveCollectorsDir(explicitDir, statePath string) string {
	if d := strings.TrimSpace(explicitDir); d != "" {
		return d
	}
	if sp := strings.TrimSpace(statePath); sp != "" {
		if dir := filepath.Dir(sp); dir != "" && dir != "." {
			return filepath.Join(dir, "collectors.d")
		}
	}
	return "/etc/beacon/collectors.d"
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

func runSession(ctx context.Context, col *collector.Collector, cfg sessionConfig, ringBufs ...*telemetryRingBuffer) error {
	var ringBuf *telemetryRingBuffer
	if len(ringBufs) > 0 {
		ringBuf = ringBufs[0]
	}

	st := loadState(cfg.StatePath)
	spec := col.Static()
	pubIPs, geo := resolveNetworkMetadata(ctx, cfg)
	if err := ctx.Err(); err != nil {
		return err
	}

	regionVal := strings.TrimSpace(cfg.Region)
	if (regionVal == "" || strings.EqualFold(regionVal, "LOCAL")) && geo.CountryCode != "" {
		regionVal = geo.CountryCode
	}

	hello := protocol.AgentHello{
		Type:        "agent.hello",
		NodeToken:   st.NodeToken,
		EnrollToken: cfg.EnrollToken,
		Name:        cfg.Name,
		Group:       cfg.Group,
		Tags:        cfg.Tags,
		Region:      regionVal,
		OS:          spec.OS,
		Arch:        spec.Arch,
		CPUCores:    spec.CPUCores,
		MemTotal:    spec.MemTotal,
		DiskTotal:   spec.DiskTotal,
		IPv4:        pubIPs.IPv4,
		IPv6:        pubIPs.IPv6,
		ASN:         geo.ASN,
		ISP:         geo.ISP,
		GeoCity:     geo.City,
		GeoLat:      geo.Lat,
		GeoLon:      geo.Lon,
		Version:     version.Version,
	}

	dialer := *websocket.DefaultDialer
	dialer.HandshakeTimeout = 10 * time.Second
	if cfg.ProxyFn != nil {
		dialer.Proxy = cfg.ProxyFn
	} else {
		dialer.Proxy = http.ProxyFromEnvironment
	}
	conn, _, err := dialer.DialContext(ctx, cfg.WSURL, nil)
	if err != nil {
		return err
	}
	defer conn.Close()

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
		saveState(cfg.StatePath, savedState{
			NodeID:    welcome.NodeID,
			NodeToken: welcome.NodeToken,
		})
		log.Printf("enrolled as node %s (token saved to %s)", welcome.NodeID, cfg.StatePath)
	} else {
		log.Printf("connected as node %s", welcome.NodeID)
	}

	upgrader := cfg.Upgrader
	if upgrader == nil {
		upgrader = &Upgrader{PublicKey: UpgradePublicKey}
	}

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	probes := newProbePool(sessionCtx, probePoolConfig{})
	defer func() {
		sessionCancel()
		probes.Close()
	}()

	var (
		cfgMu      sync.RWMutex
		cfgVer     = 0
		intervalMs = 2000
		writeMu    sync.Mutex
		upgrading  atomic.Bool
	)

	ptyMgr := pty.NewManager(cfg.AllowPTY, func(msg protocol.AgentPTYMessage) {
		writeMu.Lock()
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_ = conn.WriteJSON(msg)
		writeMu.Unlock()
	})
	defer ptyMgr.CloseAll()

	done := make(chan error, 2)
	go func() {
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				done <- err
				return
			}
			var env struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(raw, &env); err != nil {
				continue
			}
			switch env.Type {
			case "config.sync":
				var msg protocol.ConfigSyncMessage
				if err := json.Unmarshal(raw, &msg); err != nil {
					continue
				}
				cfgMu.Lock()
				cfgVer = msg.ConfigVersion
				if msg.ReportIntervalMs >= 1000 {
					intervalMs = msg.ReportIntervalMs
				}
				cfgMu.Unlock()
				probes.SyncConfig(msg.Probes)
				log.Printf("synced config v%d (%d probes, interval=%dms)", msg.ConfigVersion, len(msg.Probes), msg.ReportIntervalMs)
			case "agent.upgrade":
				var msg protocol.AgentUpgradeMessage
				if err := json.Unmarshal(raw, &msg); err != nil {
					log.Printf("invalid agent.upgrade payload: %v", err)
					continue
				}
				if !upgrading.CompareAndSwap(false, true) {
					log.Printf("ignoring concurrent agent.upgrade to %s", msg.Version)
					continue
				}
				go func(cmd protocol.AgentUpgradeMessage) {
					log.Printf("starting agent upgrade to %s from %s", cmd.Version, cmd.URL)
					if err := upgrader.Apply(ctx, cmd); err != nil {
						log.Printf("agent upgrade to %s failed: %v", cmd.Version, err)
						upgrading.Store(false)
						return
					}
					log.Printf("agent upgrade to %s applied successfully", cmd.Version)
					done <- errUpgradeRestart
				}(msg)
			case "diag.req":
				var req protocol.AgentDiagRequest
				if err := json.Unmarshal(raw, &req); err != nil {
					continue
				}
				go func(r protocol.AgentDiagRequest) {
					res := diag.Run(ctx, diag.Request{
						ID:         r.ID,
						Kind:       r.Kind,
						Target:     r.Target,
						TimeoutSec: r.TimeoutSec,
					})
					msg := protocol.AgentDiagResult{
						Type:         "diag.res",
						ID:           res.ID,
						Kind:         res.Kind,
						Target:       res.Target,
						OK:           res.OK,
						DurationMs:   res.DurationMs,
						Output:       res.Output,
						CertDaysLeft: res.CertDaysLeft,
						Error:        res.Error,
					}
					writeMu.Lock()
					_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
					_ = conn.WriteJSON(msg)
					writeMu.Unlock()
				}(req)
			case "ops.req":
				var req protocol.AgentOpsRequest
				if err := json.Unmarshal(raw, &req); err != nil {
					continue
				}
				go func(r protocol.AgentOpsRequest) {
					res := ops.Run(ctx, ops.Request{
						ID:           r.ID,
						Action:       r.Action,
						Target:       r.Target,
						TimeoutSec:   r.TimeoutSec,
						AllowRestart: cfg.AllowOpsRestart,
					})
					msg := protocol.AgentOpsResult{
						Type:       "ops.res",
						ID:         res.ID,
						Action:     res.Action,
						Target:     res.Target,
						OK:         res.OK,
						DurationMs: res.DurationMs,
						Output:     res.Output,
						Error:      res.Error,
					}
					writeMu.Lock()
					_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
					_ = conn.WriteJSON(msg)
					writeMu.Unlock()
				}(req)
			case "pty.open", "pty.in", "pty.resize", "pty.close":
				var msg protocol.AgentPTYMessage
				if err := json.Unmarshal(raw, &msg); err != nil {
					continue
				}
				ptyMgr.Handle(ctx, msg)
			}
		}
	}()

	sendReport := func() error {
		live := col.SnapshotContext(sessionCtx)

		cfgMu.RLock()
		curVer := cfgVer
		cfgMu.RUnlock()

		probeResults := probes.DrainResults()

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

	// 若断线期间有缓存的历史摘要点，先按时间顺序批量回补，再上报最新实时快照
	if ringBuf != nil {
		cfgMu.RLock()
		curVer := cfgVer
		cfgMu.RUnlock()
		err := flushTelemetryBackfill(ringBuf, welcome.HasCapability(protocol.CapabilityTelemetryBackfill), curVer, func(v any) error {
			writeMu.Lock()
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			werr := conn.WriteJSON(v)
			writeMu.Unlock()
			return werr
		})
		if err != nil {
			return err
		}
	}

	// 连接建立后先上报一次初始快照，实现控制台秒级亮灯
	if err := sendReport(); err != nil {
		return err
	}

	timer := time.NewTimer(time.Duration(intervalMs) * time.Millisecond)
	defer timer.Stop()
	for {
		cfgMu.RLock()
		curInterval := time.Duration(intervalMs) * time.Millisecond
		cfgMu.RUnlock()
		timer.Reset(curInterval)

		select {
		case <-ctx.Done():
			writeMu.Lock()
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "shutdown"), time.Now().Add(time.Second))
			writeMu.Unlock()
			return nil
		case err := <-done:
			if errors.Is(err, errUpgradeRestart) {
				writeMu.Lock()
				_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "upgrading"), time.Now().Add(time.Second))
				writeMu.Unlock()
			}
			return err
		case <-timer.C:
		}

		if err := sendReport(); err != nil {
			return err
		}
	}
}

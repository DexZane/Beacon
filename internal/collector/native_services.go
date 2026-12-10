package collector

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

var (
	validServiceNameRe = regexp.MustCompile(`^[a-zA-Z0-9_.@-]+$`)
	cleanMetricKeyRe   = regexp.MustCompile(`[^a-zA-Z0-9_.-]+`)

	svcMgrOnce sync.Once
	svcMgrKind string
	svcMgrBin  string
)

// NativeOptions 控制 Agent 原生扩展观测开关（Docker / 系统服务 / 硬件温度）。
type NativeOptions struct {
	EnableDocker  bool
	DockerSocket  string
	Services      []string
	EnableThermal bool
}

type dockerContainerSummary struct {
	Names []string `json:"Names"`
	State string   `json:"State"`
}

func isValidServiceName(name string) bool {
	s := strings.TrimSpace(name)
	return s != "" && len(s) <= 64 && validServiceNameRe.MatchString(s)
}

func sanitizeMetricKey(s string) string {
	s = strings.TrimLeft(strings.TrimSpace(s), "/")
	s = cleanMetricKeyRe.ReplaceAllString(s, "_")
	if len(s) > 36 {
		s = s[:36]
	}
	return s
}

func parseDockerContainersJSON(raw []byte) map[string]protocol.ExtMetric {
	var list []dockerContainerSummary
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil
	}
	out := make(map[string]protocol.ExtMetric, len(list)+2)
	running := 0
	for i, c := range list {
		isRun := strings.EqualFold(strings.TrimSpace(c.State), "running")
		if isRun {
			running++
		}
		if i < 12 {
			name := "container_" + strconv.Itoa(i)
			if len(c.Names) > 0 && strings.TrimSpace(c.Names[0]) != "" {
				name = strings.TrimLeft(strings.TrimSpace(c.Names[0]), "/")
			}
			val := 0.0
			if isRun {
				val = 1.0
			}
			key := "docker.c." + sanitizeMetricKey(name)
			out[key] = protocol.ExtMetric{
				Value: val,
				Label: name,
				Group: "docker",
			}
		}
	}
	out["docker.containers_running"] = protocol.ExtMetric{
		Value: float64(running),
		Unit:  "个",
		Label: "运行中容器",
		Group: "docker",
	}
	out["docker.containers_total"] = protocol.ExtMetric{
		Value: float64(len(list)),
		Unit:  "个",
		Label: "容器总数",
		Group: "docker",
	}
	return out
}

func collectDockerMetrics(ctx context.Context, sockPath string) map[string]protocol.ExtMetric {
	if strings.TrimSpace(sockPath) == "" {
		sockPath = "/var/run/docker.sock"
	}
	if _, err := os.Stat(sockPath); err != nil {
		return nil
	}
	transport := &http.Transport{
		DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(dctx, "unix", sockPath)
		},
	}
	defer transport.CloseIdleConnections()

	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://unix/containers/json?all=1", nil)
	if err != nil {
		return nil
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil
	}
	return parseDockerContainersJSON(body)
}

func resolveServiceManager() (kind, bin string) {
	svcMgrOnce.Do(func() {
		if p, err := exec.LookPath("systemctl"); err == nil {
			svcMgrKind = "systemd"
			svcMgrBin = p
			return
		}
		if p, err := exec.LookPath("rc-service"); err == nil {
			svcMgrKind = "openrc"
			svcMgrBin = p
		}
	})
	return svcMgrKind, svcMgrBin
}

func checkServiceActive(ctx context.Context, svc string) (bool, bool) {
	kind, bin := resolveServiceManager()
	if kind == "" {
		return false, false
	}
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if kind == "systemd" {
		out, err := exec.CommandContext(cctx, bin, "is-active", svc).Output()
		active := err == nil && strings.TrimSpace(string(out)) == "active"
		return active, true
	}
	err := exec.CommandContext(cctx, bin, svc, "status").Run()
	return err == nil, true
}

func parseThermalRaw(raw string) (float64, bool) {
	v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || v <= 0 {
		return 0, false
	}
	if v > 1000 {
		v = v / 1000.0
	}
	if v < -40 || v > 160 {
		return 0, false
	}
	return math.Round(v*10) / 10, true
}

func collectThermalMetrics() map[string]protocol.ExtMetric {
	matches, err := filepath.Glob("/sys/class/thermal/thermal_zone*/temp")
	if err != nil || len(matches) == 0 {
		return nil
	}
	var maxC float64
	found := false
	for _, p := range matches {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if c, ok := parseThermalRaw(string(raw)); ok {
			if !found || c > maxC {
				maxC = c
				found = true
			}
		}
	}
	if !found {
		return nil
	}
	return map[string]protocol.ExtMetric{
		"thermal.max_c": {
			Value: maxC,
			Unit:  "°C",
			Label: "最高硬件温度",
			Group: "thermal",
		},
	}
}

// CollectNativeExt 采集可选的原生扩展指标（Docker 容器、系统服务存活、Linux 硬件温度）。
func CollectNativeExt(ctx context.Context, opts NativeOptions) map[string]protocol.ExtMetric {
	if !opts.EnableDocker && len(opts.Services) == 0 && !opts.EnableThermal {
		return nil
	}
	out := make(map[string]protocol.ExtMetric)
	if opts.EnableDocker {
		for k, v := range collectDockerMetrics(ctx, opts.DockerSocket) {
			out[k] = v
		}
	}
	for _, svc := range opts.Services {
		if !isValidServiceName(svc) {
			continue
		}
		active, supported := checkServiceActive(ctx, svc)
		if !supported {
			break
		}
		val := 0.0
		if active {
			val = 1.0
		}
		out["service."+sanitizeMetricKey(svc)] = protocol.ExtMetric{
			Value: val,
			Label: svc,
			Group: "service",
		}
	}
	if opts.EnableThermal {
		for k, v := range collectThermalMetrics() {
			out[k] = v
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

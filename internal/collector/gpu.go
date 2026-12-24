package collector

import (
	"context"
	"fmt"
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const DefaultGPUInterval = 5 * time.Second

// GPUMode controls how the agent discovers and polls GPUs.
type GPUMode string

const (
	GPUModeAuto GPUMode = "auto"
	GPUModeOn   GPUMode = "on"
	GPUModeOff  GPUMode = "off"
)

// GPUCollector polls NVIDIA GPU telemetry via nvidia-smi with interval caching.
type GPUCollector struct {
	mode     GPUMode
	interval time.Duration

	runMu      sync.Mutex
	mu         sync.Mutex
	probed     bool
	smiPath    string
	lastRunAt  time.Time
	cached     []protocol.GPUStat
	nowFn      func() time.Time
	lookPathFn func(file string) (string, error)
	runCmdFn   func(ctx context.Context, bin string, args ...string) ([]byte, error)
}

func NewGPUCollector(mode string, interval time.Duration) *GPUCollector {
	m := GPUMode(strings.ToLower(strings.TrimSpace(mode)))
	switch m {
	case GPUModeOn, GPUModeOff:
	default:
		m = GPUModeAuto
	}
	if interval <= 0 {
		interval = DefaultGPUInterval
	}
	return &GPUCollector{
		mode:       m,
		interval:   interval,
		nowFn:      time.Now,
		lookPathFn: exec.LookPath,
		runCmdFn: func(ctx context.Context, bin string, args ...string) ([]byte, error) {
			return exec.CommandContext(ctx, bin, args...).Output()
		},
	}
}

func (g *GPUCollector) Enabled() bool {
	return g != nil && g.mode != GPUModeOff
}

func (g *GPUCollector) Interval() time.Duration {
	if g == nil || g.interval <= 0 {
		return DefaultGPUInterval
	}
	return g.interval
}

func cloneGPUStats(src []protocol.GPUStat) []protocol.GPUStat {
	if len(src) == 0 {
		return nil
	}
	out := make([]protocol.GPUStat, len(src))
	copy(out, src)
	return out
}

// Cached returns a defensive clone of the last cached GPU stats without blocking on subprocesses.
func (g *GPUCollector) Cached() []protocol.GPUStat {
	if !g.Enabled() {
		return nil
	}
	g.mu.Lock()
	out := cloneGPUStats(g.cached)
	g.mu.Unlock()
	return out
}

// Refresh performs a single-flight nvidia-smi poll and updates the cache.
// Returns false when GPU collection is disabled or nvidia-smi is unavailable.
func (g *GPUCollector) Refresh(ctx context.Context) bool {
	if !g.Enabled() {
		return false
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return true
	}

	g.runMu.Lock()
	defer g.runMu.Unlock()

	if ctx.Err() != nil {
		return true
	}

	bin := g.resolveBinary()
	if bin == "" {
		return false
	}
	g.pollAndStore(ctx, bin, g.nowFn())
	return true
}

func (g *GPUCollector) resolveBinary() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.probed {
		g.probed = true
		if bin, err := g.lookPathFn("nvidia-smi"); err == nil {
			g.smiPath = bin
		}
	}
	return g.smiPath
}

func (g *GPUCollector) pollAndStore(ctx context.Context, bin string, now time.Time) []protocol.GPUStat {
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	raw, err := g.runCmdFn(
		qCtx,
		bin,
		"--query-gpu=index,name,uuid,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit",
		"--format=csv,noheader,nounits",
	)
	cancel()
	if err != nil {
		g.mu.Lock()
		// Keep last known snapshot for a short grace window if nvidia-smi transiently fails,
		// or return nil if never succeeded.
		out := cloneGPUStats(g.cached)
		if ctx.Err() == nil {
			g.lastRunAt = now
		}
		g.mu.Unlock()
		return out
	}

	gpus := parseNvidiaSMIGPUs(string(raw))
	if len(gpus) > 0 && ctx.Err() == nil {
		pCtx, pCancel := context.WithTimeout(ctx, 1500*time.Millisecond)
		procRaw, procErr := g.runCmdFn(
			pCtx,
			bin,
			"--query-compute-apps=gpu_uuid,pid,process_name,used_memory",
			"--format=csv,noheader,nounits",
		)
		pCancel()
		if procErr == nil {
			topProcs := parseNvidiaSMIComputeApps(string(procRaw))
			for i := range gpus {
				if tp, ok := topProcs[gpus[i].UUID]; ok {
					gpus[i].TopProc = tp
				}
			}
		}
	}

	if ctx.Err() != nil {
		g.mu.Lock()
		out := cloneGPUStats(g.cached)
		g.mu.Unlock()
		return out
	}

	g.mu.Lock()
	g.cached = gpus
	g.lastRunAt = now
	g.mu.Unlock()

	return cloneGPUStats(gpus)
}

func (g *GPUCollector) Collect(ctx context.Context) []protocol.GPUStat {
	if !g.Enabled() {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	bin := g.resolveBinary()
	if bin == "" {
		return nil
	}

	now := g.nowFn()
	g.mu.Lock()
	if !g.lastRunAt.IsZero() && now.Sub(g.lastRunAt) < g.interval {
		out := cloneGPUStats(g.cached)
		g.mu.Unlock()
		return out
	}
	g.mu.Unlock()

	g.runMu.Lock()
	defer g.runMu.Unlock()

	now = g.nowFn()
	g.mu.Lock()
	if !g.lastRunAt.IsZero() && now.Sub(g.lastRunAt) < g.interval {
		out := cloneGPUStats(g.cached)
		g.mu.Unlock()
		return out
	}
	g.mu.Unlock()

	return g.pollAndStore(ctx, bin, now)
}

func parseNvidiaSMIFloat(raw string) float64 {
	s := strings.TrimSpace(raw)
	if s == "" || strings.EqualFold(s, "[N/A]") || strings.EqualFold(s, "N/A") {
		return 0
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*10) / 10
}

func parseNvidiaSMIInt64(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" || strings.EqualFold(s, "[N/A]") || strings.EqualFold(s, "N/A") {
		return 0
	}
	if v, err := strconv.ParseInt(s, 10, 64); err == nil {
		return v
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return int64(math.Round(f))
	}
	return 0
}

func parseNvidiaSMIGPUs(raw string) []protocol.GPUStat {
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	out := make([]protocol.GPUStat, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		cols := strings.Split(line, ",")
		if len(cols) < 7 {
			continue
		}
		idx := int(parseNvidiaSMIInt64(cols[0]))
		name := strings.TrimSpace(cols[1])
		uuid := strings.TrimSpace(cols[2])
		temp := parseNvidiaSMIFloat(cols[3])
		util := math.Max(0, math.Min(100, parseNvidiaSMIFloat(cols[4])))
		memUsed := parseNvidiaSMIInt64(cols[5])
		memTotal := parseNvidiaSMIInt64(cols[6])

		var powerW, powerLimitW float64
		if len(cols) >= 8 {
			powerW = parseNvidiaSMIFloat(cols[7])
		}
		if len(cols) >= 9 {
			powerLimitW = parseNvidiaSMIFloat(cols[8])
		}

		out = append(out, protocol.GPUStat{
			Index:       idx,
			Name:        name,
			UUID:        uuid,
			TempC:       temp,
			UtilPct:     util,
			MemUsedMB:   memUsed,
			MemTotalMB:  memTotal,
			PowerW:      powerW,
			PowerLimitW: powerLimitW,
		})
	}
	return out
}

func parseNvidiaSMIComputeApps(raw string) map[string]string {
	type procEntry struct {
		label string
		memMB int64
	}
	best := make(map[string]procEntry)
	for _, line := range strings.Split(strings.TrimSpace(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		cols := strings.Split(line, ",")
		if len(cols) < 4 {
			continue
		}
		uuid := strings.TrimSpace(cols[0])
		pid := strings.TrimSpace(cols[1])
		procPath := strings.TrimSpace(cols[2])
		memMB := parseNvidiaSMIInt64(cols[3])
		if uuid == "" || memMB <= 0 {
			continue
		}
		procName := filepath.Base(procPath)
		if procName == "" || procName == "." {
			procName = "pid:" + pid
		}
		var memLabel string
		if memMB >= 1024 {
			memLabel = fmt.Sprintf("%.1fG", float64(memMB)/1024.0)
		} else {
			memLabel = fmt.Sprintf("%dM", memMB)
		}
		label := fmt.Sprintf("%s (%s)", procName, memLabel)
		if cur, ok := best[uuid]; !ok || memMB > cur.memMB {
			best[uuid] = procEntry{label: label, memMB: memMB}
		}
	}
	if len(best) == 0 {
		return nil
	}
	out := make(map[string]string, len(best))
	for k, v := range best {
		out[k] = v.label
	}
	return out
}

// BuildGPUExtMetrics bridges structured GPU telemetry into ext:* metrics
// so existing declarative alert rules (e.g. ext:gpu.max_temp >= 85) work natively.
func BuildGPUExtMetrics(gpus []protocol.GPUStat) map[string]protocol.ExtMetric {
	if len(gpus) == 0 {
		return nil
	}
	out := make(map[string]protocol.ExtMetric, 6+len(gpus)*2)
	var maxTemp float64
	var utilSum float64
	var usedMB, totalMB int64

	for i, g := range gpus {
		if g.TempC > maxTemp {
			maxTemp = g.TempC
		}
		utilSum += g.UtilPct
		usedMB += g.MemUsedMB
		totalMB += g.MemTotalMB

		if i < 8 {
			out[fmt.Sprintf("gpu.%d.temp", g.Index)] = protocol.ExtMetric{
				Value: g.TempC,
				Unit:  "°C",
				Label: fmt.Sprintf("GPU%d 温度", g.Index),
				Group: "gpu",
			}
			var cardVramPct float64
			if g.MemTotalMB > 0 {
				cardVramPct = math.Round((float64(g.MemUsedMB)/float64(g.MemTotalMB))*1000) / 10
			}
			out[fmt.Sprintf("gpu.%d.vram_pct", g.Index)] = protocol.ExtMetric{
				Value: cardVramPct,
				Unit:  "%",
				Label: fmt.Sprintf("GPU%d 显存", g.Index),
				Group: "gpu",
			}
		}
	}

	var vramPct float64
	if totalMB > 0 {
		vramPct = math.Round((float64(usedMB)/float64(totalMB))*1000) / 10
	}
	out["gpu.count"] = protocol.ExtMetric{
		Value: float64(len(gpus)),
		Unit:  "张",
		Label: "GPU 卡数",
		Group: "gpu",
	}
	out["gpu.max_temp"] = protocol.ExtMetric{
		Value: math.Round(maxTemp*10) / 10,
		Unit:  "°C",
		Label: "GPU 最高温度",
		Group: "gpu",
	}
	out["gpu.vram_pct"] = protocol.ExtMetric{
		Value: vramPct,
		Unit:  "%",
		Label: "总显存占用率",
		Group: "gpu",
	}
	out["gpu.vram_used_gb"] = protocol.ExtMetric{
		Value: math.Round((float64(usedMB)/1024.0)*100) / 100,
		Unit:  "GB",
		Label: "已用显存",
		Group: "gpu",
	}
	out["gpu.vram_total_gb"] = protocol.ExtMetric{
		Value: math.Round((float64(totalMB)/1024.0)*100) / 100,
		Unit:  "GB",
		Label: "总显存",
		Group: "gpu",
	}
	out["gpu.util_avg"] = protocol.ExtMetric{
		Value: math.Round((utilSum/float64(len(gpus)))*10) / 10,
		Unit:  "%",
		Label: "GPU 平均负载",
		Group: "gpu",
	}
	return out
}

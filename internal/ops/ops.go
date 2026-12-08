package ops

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maxOutputBytes = 16 * 1024

var serviceNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,63}$`)

// Request describes a whitelisted remote operational action.
type Request struct {
	ID           string
	Action       string
	Target       string
	TimeoutSec   int
	AllowRestart bool
}

// Result captures the output of an executed operational action.
type Result struct {
	ID         string
	Action     string
	Target     string
	OK         bool
	DurationMs int64
	Output     string
	Error      string
}

// Validate checks that action is in the strict allowlist and any target service name is safe.
func Validate(action, target string) error {
	a := strings.ToLower(strings.TrimSpace(action))
	t := strings.TrimSpace(target)
	switch a {
	case "uptime", "df", "free", "top_procs":
		return nil
	case "service_status", "service_logs", "service_restart":
		if !serviceNameRe.MatchString(t) {
			return errors.New("服务名称格式无效（仅允许字母、数字、._@- 且不超过 64 字符）")
		}
		return nil
	default:
		return fmt.Errorf("不支持的远程运维指令: %s", action)
	}
}

// Run executes a strictly whitelisted operational command with zero shell invocation.
func Run(ctx context.Context, req Request) Result {
	action := strings.ToLower(strings.TrimSpace(req.Action))
	target := strings.TrimSpace(req.Target)
	start := time.Now()
	res := Result{
		ID:     req.ID,
		Action: action,
		Target: target,
	}
	if err := Validate(action, target); err != nil {
		res.Error = err.Error()
		res.DurationMs = time.Since(start).Milliseconds()
		return res
	}
	if action == "service_restart" && !req.AllowRestart {
		res.Error = "该节点未启用远程重启权限（需在 Agent 启动参数开启 -allow-ops-restart）"
		res.DurationMs = time.Since(start).Milliseconds()
		return res
	}

	timeout := time.Duration(req.TimeoutSec) * time.Second
	if timeout <= 0 || timeout > 25*time.Second {
		timeout = 12 * time.Second
	}
	rctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var out string
	var err error
	switch action {
	case "uptime":
		out, err = runBin(rctx, "uptime")
	case "df":
		out, err = runBin(rctx, "df", "-h")
	case "free":
		if _, lookErr := exec.LookPath("free"); lookErr == nil {
			out, err = runBin(rctx, "free", "-h")
		} else {
			out, err = runBin(rctx, "vm_stat")
		}
	case "top_procs":
		out, err = runTopProcs(rctx)
	case "service_status":
		out, err = runServiceCmd(rctx, "status", target)
	case "service_logs":
		out, err = runServiceLogs(rctx, target)
	case "service_restart":
		out, err = runServiceCmd(rctx, "restart", target)
	}

	res.DurationMs = time.Since(start).Milliseconds()
	res.Output = truncate(out, maxOutputBytes)
	if err != nil {
		res.OK = false
		res.Error = err.Error()
	} else {
		res.OK = true
	}
	return res
}

func runBin(ctx context.Context, bin string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, bin, args...)
	raw, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(raw)), err
}

func runTopProcs(ctx context.Context) (string, error) {
	raw, err := runBin(ctx, "ps", "-eo", "pid,pcpu,pmem,comm")
	if err != nil {
		return raw, err
	}
	lines := strings.Split(raw, "\n")
	if len(lines) <= 1 {
		return raw, nil
	}
	type procRow struct {
		cpu  float64
		line string
	}
	header := lines[0]
	var rows []procRow
	for _, ln := range lines[1:] {
		fields := strings.Fields(ln)
		if len(fields) < 4 {
			continue
		}
		cpuVal, _ := strconv.ParseFloat(fields[1], 64)
		rows = append(rows, procRow{cpu: cpuVal, line: ln})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].cpu > rows[j].cpu })
	limit := 15
	if len(rows) < limit {
		limit = len(rows)
	}
	var b strings.Builder
	b.WriteString(header)
	for i := 0; i < limit; i++ {
		b.WriteByte('\n')
		b.WriteString(rows[i].line)
	}
	return b.String(), nil
}

func runServiceCmd(ctx context.Context, verb, svc string) (string, error) {
	if _, err := exec.LookPath("systemctl"); err == nil {
		if verb == "status" {
			return runBin(ctx, "systemctl", "status", svc, "--no-pager", "-n", "20")
		}
		return runBin(ctx, "systemctl", verb, svc)
	}
	if _, err := exec.LookPath("rc-service"); err == nil {
		return runBin(ctx, "rc-service", svc, verb)
	}
	return "", errors.New("当前系统未检测到 systemctl 或 rc-service")
}

func runServiceLogs(ctx context.Context, svc string) (string, error) {
	if _, err := exec.LookPath("journalctl"); err == nil {
		return runBin(ctx, "journalctl", "-u", svc, "-n", "40", "--no-pager")
	}
	return "", errors.New("当前系统未检测到 journalctl")
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "\n... (output truncated)"
}

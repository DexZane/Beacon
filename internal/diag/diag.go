package diag

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var safeHostRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$`)

type Request struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"` // dns | tcp | http | traceroute
	Target     string `json:"target"`
	TimeoutSec int    `json:"timeout_sec,omitempty"`
}

type Result struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Target       string `json:"target"`
	OK           bool   `json:"ok"`
	DurationMs   int64  `json:"duration_ms"`
	Output       string `json:"output"`
	CertDaysLeft *int   `json:"cert_days_left,omitempty"`
	Error        string `json:"error,omitempty"`
}

func isValidHostOrIP(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 253 {
		return false
	}
	if strings.ContainsAny(s, " \t\r\n;|&$`<>\\'\"()") {
		return false
	}
	if ip := net.ParseIP(strings.Trim(s, "[]")); ip != nil {
		return true
	}
	return safeHostRe.MatchString(s)
}

// ValidateTarget 严格校验诊断目标，杜绝任何命令注入或非法地址。
func ValidateTarget(kind, target string) error {
	k := strings.ToLower(strings.TrimSpace(kind))
	t := strings.TrimSpace(target)
	if t == "" {
		return errors.New("诊断目标不能为空")
	}
	if strings.ContainsAny(t, " \t\r\n;|&$`<>\\'\"()") {
		return errors.New("目标包含非法字符")
	}

	switch k {
	case "conns":
		lower := strings.ToLower(t)
		if lower == "all" || lower == "tcp" || lower == "udp" {
			return nil
		}
		return errors.New("连接探测目标应为 all、tcp 或 udp")
	case "route":
		lower := strings.ToLower(t)
		if lower == "all" || lower == "ct" || lower == "cu" || lower == "cm" || isValidHostOrIP(t) {
			return nil
		}
		return errors.New("回程检测目标应为 all/ct/cu/cm 或合法 IP")
	case "dns", "traceroute":
		if !isValidHostOrIP(t) {
			return fmt.Errorf("%s 目标必须为合法域名或 IP", k)
		}
		return nil
	case "tcp":
		host, portStr, err := net.SplitHostPort(t)
		if err != nil {
			if !isValidHostOrIP(t) {
				return errors.New("TCP 目标格式应为 host:port 或合法主机名")
			}
			return nil
		}
		if !isValidHostOrIP(host) {
			return errors.New("TCP 主机名无效")
		}
		p, err := strconv.Atoi(portStr)
		if err != nil || p < 1 || p > 65535 {
			return errors.New("TCP 端口必须在 1-65535 之间")
		}
		return nil
	case "http":
		raw := t
		if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
			raw = "https://" + raw
		}
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !isValidHostOrIP(u.Hostname()) {
			return errors.New("HTTP 目标必须为合法 http(s):// URL")
		}
		return nil
	default:
		return fmt.Errorf("不支持的诊断类型: %s", kind)
	}
}

// Run 执行单次按需网络诊断任务并返回格式化结果。
func Run(ctx context.Context, req Request) Result {
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	target := strings.TrimSpace(req.Target)
	res := Result{
		ID:     req.ID,
		Kind:   kind,
		Target: target,
	}
	if err := ValidateTarget(kind, target); err != nil {
		res.Error = err.Error()
		return res
	}

	timeout := time.Duration(req.TimeoutSec) * time.Second
	if timeout <= 0 || timeout > 30*time.Second {
		timeout = 12 * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	start := time.Now()
	switch kind {
	case "dns":
		addrs, err := net.DefaultResolver.LookupHost(runCtx, target)
		res.DurationMs = time.Since(start).Milliseconds()
		if err != nil {
			res.Error = err.Error()
			res.Output = fmt.Sprintf("DNS 解析失败 (%s): %v", target, err)
			return res
		}
		res.OK = true
		res.Output = fmt.Sprintf("目标: %s\n解析记录 (%d 条):\n%s\n耗时: %d ms",
			target, len(addrs), strings.Join(addrs, "\n"), res.DurationMs)
	case "tcp":
		addr := target
		if _, _, err := net.SplitHostPort(addr); err != nil {
			addr = net.JoinHostPort(strings.Trim(addr, "[]"), "443")
		}
		const attempts = 3
		var lines []string
		var rtts []float64
		for i := 1; i <= attempts; i++ {
			t0 := time.Now()
			d := net.Dialer{Timeout: 3 * time.Second}
			conn, err := d.DialContext(runCtx, "tcp", addr)
			if err != nil {
				lines = append(lines, fmt.Sprintf("#%d 连接失败: %v", i, err))
				continue
			}
			_ = conn.Close()
			ms := math.Round(float64(time.Since(t0).Microseconds())/100.0) / 10.0
			rtts = append(rtts, ms)
			lines = append(lines, fmt.Sprintf("#%d 已连通 %s (%.1f ms)", i, addr, ms))
		}
		res.DurationMs = time.Since(start).Milliseconds()
		loss := float64(attempts-len(rtts)) / float64(attempts) * 100
		if len(rtts) > 0 {
			res.OK = true
			minV, maxV, sum := rtts[0], rtts[0], 0.0
			for _, v := range rtts {
				if v < minV {
					minV = v
				}
				if v > maxV {
					maxV = v
				}
				sum += v
			}
			avg := sum / float64(len(rtts))
			lines = append(lines, fmt.Sprintf("汇总: 成功 %d/%d, 丢包 %.0f%%, min/avg/max = %.1f/%.1f/%.1f ms",
				len(rtts), attempts, loss, minV, avg, maxV))
		} else {
			res.Error = "所有 TCP 连接尝试均失败"
		}
		res.Output = strings.Join(lines, "\n")
	case "http":
		rawURL := target
		if !strings.HasPrefix(rawURL, "http://") && !strings.HasPrefix(rawURL, "https://") {
			rawURL = "https://" + rawURL
		}
		client := &http.Client{Timeout: timeout}
		httpReq, err := http.NewRequestWithContext(runCtx, http.MethodGet, rawURL, nil)
		if err != nil {
			res.Error = err.Error()
			return res
		}
		httpReq.Header.Set("User-Agent", "Beacon-Diag/1.0")
		resp, err := client.Do(httpReq)
		res.DurationMs = time.Since(start).Milliseconds()
		if err != nil {
			res.Error = err.Error()
			res.Output = fmt.Sprintf("HTTP 请求失败 (%s): %v", rawURL, err)
			return res
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		res.OK = resp.StatusCode < 500
		var lines []string
		lines = append(lines, fmt.Sprintf("URL: %s", rawURL))
		lines = append(lines, fmt.Sprintf("状态码: %s", resp.Status))
		lines = append(lines, fmt.Sprintf("响应耗时: %d ms", res.DurationMs))
		if resp.TLS != nil && len(resp.TLS.PeerCertificates) > 0 {
			leaf := resp.TLS.PeerCertificates[0]
			days := int(math.Floor(time.Until(leaf.NotAfter).Hours() / 24.0))
			res.CertDaysLeft = &days
			lines = append(lines, fmt.Sprintf("TLS 证书: CN=%s, 颁发者=%s, 剩余 %d 天 (到期 %s)",
				leaf.Subject.CommonName, leaf.Issuer.CommonName, days, leaf.NotAfter.UTC().Format("2006-01-02")))
		}
		res.Output = strings.Join(lines, "\n")
	case "traceroute":
		bin, args, err := resolveTraceCommand(target)
		if err != nil {
			res.DurationMs = time.Since(start).Milliseconds()
			res.Error = err.Error()
			res.Output = err.Error()
			return res
		}
		cmd := exec.CommandContext(runCtx, bin, args...)
		out, err := cmd.CombinedOutput()
		res.DurationMs = time.Since(start).Milliseconds()
		text := strings.TrimSpace(string(out))
		if len(text) > 16384 {
			text = text[:16384] + "\n... (输出已截断)"
		}
		if err != nil && text == "" {
			res.Error = err.Error()
			res.Output = fmt.Sprintf("路由追踪执行失败: %v", err)
			return res
		}
		res.OK = err == nil
		if err != nil {
			res.Error = err.Error()
		}
		res.Output = text
	case "route":
		ok, outJSON, errMsg := runBackhaulRoute(runCtx, target)
		res.DurationMs = time.Since(start).Milliseconds()
		res.OK = ok
		res.Output = outJSON
		res.Error = errMsg
	case "conns":
		ok, outJSON, errMsg := runConnsDiag(target)
		res.DurationMs = time.Since(start).Milliseconds()
		res.OK = ok
		res.Output = outJSON
		res.Error = errMsg
	}
	return res
}

func resolveTraceCommand(target string) (string, []string, error) {
	if p, err := exec.LookPath("mtr"); err == nil {
		return p, []string{"-rwzc", "3", "--no-dns", target}, nil
	}
	if p, err := exec.LookPath("traceroute"); err == nil {
		return p, []string{"-n", "-w", "2", "-q", "1", "-m", "15", target}, nil
	}
	return "", nil, errors.New("节点未安装 mtr 或 traceroute（Alpine: apk add mtr；Debian/Ubuntu: apt install mtr-tiny）")
}

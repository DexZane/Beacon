package diag

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

// BackhaulTarget describes one Chinese carrier target for return-route inspection.
type BackhaulTarget struct {
	Code    string `json:"code"`    // ct | cu | cm
	Carrier string `json:"carrier"` // 电信 | 联通 | 移动
	City    string `json:"city"`
	IP      string `json:"ip"`
}

// BackhaulResult holds the classified route result for one carrier.
type BackhaulResult struct {
	Code    string `json:"code"`
	Carrier string `json:"carrier"`
	City    string `json:"city"`
	Target  string `json:"target"`
	Route   string `json:"route"` // e.g. CN2 GIA / CN2 GT / 电信 163 / 联通 9929 / 联通 4837 / 移动 CMIN2 / 移动 CMI / 普通直连
	Grade   string `json:"grade"` // premium | standard | unknown
	Hops    int    `json:"hops"`
	Raw     string `json:"raw"`
	Error   string `json:"error,omitempty"`
}

var defaultBackhaulTargets = []BackhaulTarget{
	{Code: "ct", Carrier: "电信", City: "上海", IP: "101.226.4.6"},
	{Code: "cu", Carrier: "联通", City: "上海", IP: "210.22.97.1"},
	{Code: "cm", Carrier: "移动", City: "上海", IP: "211.136.112.50"},
}

var ipv4TokenRe = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)

// ClassifyBackhaul inspects traceroute/mtr text and identifies common Chinese carrier backhaul lines.
func ClassifyBackhaul(carrierCode, traceOutput string) (route string, grade string, hops int) {
	ips := ipv4TokenRe.FindAllString(traceOutput, -1)
	seen := make(map[string]bool)
	uniqueIPs := make([]string, 0, len(ips))
	for _, ip := range ips {
		if !seen[ip] {
			seen[ip] = true
			uniqueIPs = append(uniqueIPs, ip)
		}
	}
	hops = len(uniqueIPs)

	hasPrefix := func(prefixes ...string) bool {
		for _, ip := range uniqueIPs {
			for _, p := range prefixes {
				if strings.HasPrefix(ip, p) {
					return true
				}
			}
		}
		return false
	}

	has5943 := hasPrefix("59.43.")
	has20297 := hasPrefix("202.97.")
	has9929 := hasPrefix("210.51.", "218.105.", "210.13.")
	has4837 := hasPrefix("219.158.")
	hasCMIN2 := hasPrefix("58.254.", "223.118.", "223.119.")
	hasCMI := hasPrefix("223.120.", "221.183.", "221.176.")

	switch strings.ToLower(carrierCode) {
	case "ct":
		if has5943 && !has20297 {
			return "电信 CN2 GIA (AS4809)", "premium", hops
		}
		if has5943 && has20297 {
			return "电信 CN2 GT (59.43+163)", "standard", hops
		}
		if has20297 {
			return "电信 163 骨干网 (AS4134)", "standard", hops
		}
	case "cu":
		if has9929 {
			return "联通 9929 精品网 (AS9929)", "premium", hops
		}
		if has4837 {
			return "联通 4837 骨干网 (AS4837)", "standard", hops
		}
	case "cm":
		if hasCMIN2 {
			return "移动 CMIN2 精品网 (AS58807)", "premium", hops
		}
		if hasCMI {
			return "移动 CMI 国际直连 (AS58453)", "standard", hops
		}
	default:
		if has5943 && !has20297 {
			return "CN2 GIA", "premium", hops
		}
		if has9929 {
			return "联通 9929", "premium", hops
		}
		if hasCMIN2 {
			return "移动 CMIN2", "premium", hops
		}
		if has20297 {
			return "电信 163", "standard", hops
		}
		if has4837 {
			return "联通 4837", "standard", hops
		}
		if hasCMI {
			return "移动 CMI", "standard", hops
		}
	}

	if hops == 0 {
		return "未获取到有效路由跳点", "unknown", 0
	}
	return "普通国际路由 / 直连", "unknown", hops
}

func runBackhaulRoute(ctx context.Context, targetSpec string) (bool, string, string) {
	var targets []BackhaulTarget
	switch strings.ToLower(strings.TrimSpace(targetSpec)) {
	case "", "all":
		targets = defaultBackhaulTargets
	case "ct":
		targets = defaultBackhaulTargets[0:1]
	case "cu":
		targets = defaultBackhaulTargets[1:2]
	case "cm":
		targets = defaultBackhaulTargets[2:3]
	default:
		targets = []BackhaulTarget{{Code: "custom", Carrier: "自定义", City: "", IP: targetSpec}}
	}

	results := make([]BackhaulResult, len(targets))
	var wg sync.WaitGroup
	for i, tgt := range targets {
		wg.Add(1)
		go func(idx int, t BackhaulTarget) {
			defer wg.Done()
			r := BackhaulResult{
				Code:    t.Code,
				Carrier: t.Carrier,
				City:    t.City,
				Target:  t.IP,
			}
			bin, args, err := resolveFastTraceCommand(t.IP)
			if err != nil {
				r.Error = err.Error()
				r.Route = "缺少 mtr/traceroute"
				r.Grade = "unknown"
				results[idx] = r
				return
			}
			cmd := exec.CommandContext(ctx, bin, args...)
			out, err := cmd.CombinedOutput()
			raw := strings.TrimSpace(string(out))
			if len(raw) > 4096 {
				raw = raw[:4096] + "\n... (截断)"
			}
			r.Raw = raw
			if err != nil && raw == "" {
				r.Error = err.Error()
				r.Route = "检测超时或失败"
				r.Grade = "unknown"
			} else {
				r.Route, r.Grade, r.Hops = ClassifyBackhaul(t.Code, raw)
			}
			results[idx] = r
		}(i, tgt)
	}
	wg.Wait()

	anyOK := false
	for _, r := range results {
		if r.Error == "" {
			anyOK = true
			break
		}
	}

	payload := map[string]any{
		"checked_at": time.Now().Unix(),
		"routes":     results,
	}
	rawJSON, _ := json.Marshal(payload)
	if !anyOK && len(results) > 0 && results[0].Error != "" {
		return false, string(rawJSON), results[0].Error
	}
	return true, string(rawJSON), ""
}

func resolveFastTraceCommand(target string) (string, []string, error) {
	if p, err := exec.LookPath("mtr"); err == nil {
		return p, []string{"-rwzc", "2", "--no-dns", target}, nil
	}
	if p, err := exec.LookPath("traceroute"); err == nil {
		return p, []string{"-n", "-w", "1", "-q", "1", "-m", "15", target}, nil
	}
	return "", nil, fmt.Errorf("节点未安装 mtr 或 traceroute（Alpine: apk add mtr；Debian/Ubuntu: apt install mtr-tiny）")
}

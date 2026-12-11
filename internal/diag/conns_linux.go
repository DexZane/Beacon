//go:build linux

package diag

import (
	"errors"
	"os"
	"strconv"
	"strings"
)

func collectConnDiag(filter string) (ConnDiagPayload, error) {
	agg := newConnAggregator()
	wantTCP := filter == "all" || filter == "tcp"
	wantUDP := filter == "all" || filter == "udp"
	readAny := false

	if wantTCP {
		if f, err := os.Open("/proc/self/net/tcp"); err == nil {
			agg.parseProcNetStream(f, true, false)
			_ = f.Close()
			readAny = true
		}
		if f, err := os.Open("/proc/self/net/tcp6"); err == nil {
			agg.parseProcNetStream(f, true, true)
			_ = f.Close()
			readAny = true
		}
	}
	if wantUDP {
		if f, err := os.Open("/proc/self/net/udp"); err == nil {
			agg.parseProcNetStream(f, false, false)
			_ = f.Close()
			readAny = true
		}
		if f, err := os.Open("/proc/self/net/udp6"); err == nil {
			agg.parseProcNetStream(f, false, true)
			_ = f.Close()
			readAny = true
		}
	}
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_count"); err == nil {
		if v, err := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil && v >= 0 {
			agg.summary.ConntrackUsed = v
		}
	}
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_max"); err == nil {
		if v, err := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil && v >= 0 {
			agg.summary.ConntrackMax = v
		}
	}
	if !readAny {
		return ConnDiagPayload{}, errors.New("无法读取 /proc/self/net 连接表")
	}
	return agg.finalize("netns (/proc/self/net)", filter), nil
}

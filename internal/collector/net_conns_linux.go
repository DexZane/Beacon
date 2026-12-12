//go:build linux

package collector

import (
	"os"

	"beacon/internal/protocol"
)

// collectNetConns collects netns-scoped TCP/UDP socket counts.
// Prefers AF_NETLINK (NETLINK_SOCK_DIAG) for low overhead at high concurrency, and
// seamlessly falls back to /proc/self/net/{tcp,tcp6,udp,udp6} in restricted containers.
func collectNetConns() *protocol.NetConnStat {
	st, ok := collectNetConnsNetlink()
	if !ok {
		st = &protocol.NetConnStat{}
		readAny := false

		if f, err := os.Open("/proc/self/net/tcp"); err == nil {
			parseProcNetTCP(f, st, false)
			_ = f.Close()
			readAny = true
		}
		if f, err := os.Open("/proc/self/net/tcp6"); err == nil {
			parseProcNetTCP(f, st, true)
			_ = f.Close()
			readAny = true
		}
		if f, err := os.Open("/proc/self/net/udp"); err == nil {
			parseProcNetUDP(f, st, false)
			_ = f.Close()
			readAny = true
		}
		if f, err := os.Open("/proc/self/net/udp6"); err == nil {
			parseProcNetUDP(f, st, true)
			_ = f.Close()
			readAny = true
		}
		if !readAny {
			return nil
		}
	}

	// Optional netns-aware nf_conntrack stats (helpful on NAT/KVM VPS; gracefully ignored if absent).
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_count"); err == nil {
		st.ConntrackUsed = parseSingleInt(raw)
	}
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_max"); err == nil {
		st.ConntrackMax = parseSingleInt(raw)
	}

	return st
}

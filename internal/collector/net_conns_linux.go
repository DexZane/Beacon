//go:build linux

package collector

import (
	"os"

	"beacon/internal/protocol"
)

// collectNetConns reads /proc/self/net/{tcp,tcp6,udp,udp6} which are strictly scoped
// to the current Linux network namespace (this VPS / NAT container, never the host).
func collectNetConns() *protocol.NetConnStat {
	st := &protocol.NetConnStat{}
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

	// Optional netns-aware nf_conntrack stats (helpful on NAT/KVM VPS; gracefully ignored if absent).
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_count"); err == nil {
		st.ConntrackUsed = parseSingleInt(raw)
	}
	if raw, err := os.ReadFile("/proc/sys/net/netfilter/nf_conntrack_max"); err == nil {
		st.ConntrackMax = parseSingleInt(raw)
	}

	if !readAny {
		return nil
	}
	return st
}

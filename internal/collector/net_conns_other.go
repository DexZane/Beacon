//go:build !linux

package collector

import (
	"strings"
	"syscall"

	gnet "github.com/shirou/gopsutil/v4/net"

	"beacon/internal/protocol"
)

func collectNetConns() *protocol.NetConnStat {
	st := &protocol.NetConnStat{}
	readAny := false

	if tcpConns, err := gnet.Connections("tcp"); err == nil {
		readAny = true
		for _, c := range tcpConns {
			st.TCPTotal++
			if c.Family == syscall.AF_INET6 {
				st.TCPv6++
			} else {
				st.TCPv4++
			}
			switch strings.ToUpper(strings.TrimSpace(c.Status)) {
			case "ESTABLISHED":
				st.TCPEstablished++
			case "TIME_WAIT":
				st.TCPTimeWait++
			case "LISTEN":
				st.TCPListen++
			case "CLOSE_WAIT":
				st.TCPCloseWait++
			case "SYN_SENT", "SYN_RECV":
				st.TCPSyn++
			default:
				st.TCPOther++
			}
		}
	}

	if udpConns, err := gnet.Connections("udp"); err == nil {
		readAny = true
		for _, c := range udpConns {
			st.UDPTotal++
			if c.Family == syscall.AF_INET6 {
				st.UDPv6++
			} else {
				st.UDPv4++
			}
		}
	}

	if !readAny {
		return nil
	}
	return st
}

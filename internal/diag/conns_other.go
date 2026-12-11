//go:build !linux

package diag

import (
	"errors"
	"strings"
	"syscall"

	gnet "github.com/shirou/gopsutil/v4/net"
)

func collectConnDiag(filter string) (ConnDiagPayload, error) {
	agg := newConnAggregator()
	wantTCP := filter == "all" || filter == "tcp"
	wantUDP := filter == "all" || filter == "udp"
	readAny := false

	if wantTCP {
		if conns, err := gnet.Connections("tcp"); err == nil {
			readAny = true
			for _, c := range conns {
				var st byte
				switch strings.ToUpper(strings.TrimSpace(c.Status)) {
				case "ESTABLISHED":
					st = 0x01
				case "SYN_SENT":
					st = 0x02
				case "SYN_RECV":
					st = 0x03
				case "TIME_WAIT":
					st = 0x06
				case "CLOSE_WAIT":
					st = 0x08
				case "LISTEN":
					st = 0x0A
				default:
					st = 0x04
				}
				agg.recordTCP(c.Family == syscall.AF_INET6, st, int(c.Laddr.Port), c.Raddr.IP)
			}
		}
	}
	if wantUDP {
		if conns, err := gnet.Connections("udp"); err == nil {
			readAny = true
			for _, c := range conns {
				agg.recordUDP(c.Family == syscall.AF_INET6, int(c.Laddr.Port), c.Raddr.IP)
			}
		}
	}
	if !readAny {
		return ConnDiagPayload{}, errors.New("无法读取当前主机网络连接表")
	}
	return agg.finalize("host-socket", filter), nil
}

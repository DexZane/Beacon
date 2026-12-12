//go:build linux

package collector

import (
	"syscall"

	"beacon/internal/protocol"
)

// collectNetConnsNetlink queries the current network namespace's TCP/UDP sockets via
// AF_NETLINK + NETLINK_SOCK_DIAG. This avoids /proc/self/net/* text formatting locks under
// high connection counts while staying strictly scoped to the VPS/NAT netns.
// Returns (st, true) on success, or (nil, false) so the caller can fall back to /proc.
func collectNetConnsNetlink() (*protocol.NetConnStat, bool) {
	fd, err := syscall.Socket(syscall.AF_NETLINK, syscall.SOCK_DGRAM|syscall.SOCK_CLOEXEC, netlinkSockDiag)
	if err != nil {
		return nil, false
	}
	defer syscall.Close(fd)

	sa := &syscall.SockaddrNetlink{Family: syscall.AF_NETLINK}
	if err := syscall.Bind(fd, sa); err != nil {
		return nil, false
	}

	tv := syscall.Timeval{Sec: 1, Usec: 0}
	_ = syscall.SetsockoptTimeval(fd, syscall.SOL_SOCKET, syscall.SO_RCVTIMEO, &tv)
	_ = syscall.SetsockoptTimeval(fd, syscall.SOL_SOCKET, syscall.SO_SNDTIMEO, &tv)

	st := &protocol.NetConnStat{}
	buf := make([]byte, 32*1024)
	kernel := &syscall.SockaddrNetlink{Family: syscall.AF_NETLINK}

	queries := []struct {
		family uint8
		proto  uint8
		ipv6   bool
	}{
		{afInet4, ipprotoTCP, false},
		{afInet6, ipprotoTCP, true},
		{afInet4, ipprotoUDP, false},
		{afInet6, ipprotoUDP, true},
	}

	succeeded := 0
	for i, q := range queries {
		req := buildInetDiagRequest(q.family, q.proto, uint32(i+1))
		if err := syscall.Sendto(fd, req, 0, kernel); err != nil {
			continue
		}
		queryFailed := false
		for {
			n, _, err := syscall.Recvfrom(fd, buf, 0)
			if err != nil || n <= 0 {
				queryFailed = true
				break
			}
			done, errFlag := parseInetDiagMessages(buf[:n], q.proto, q.ipv6, st)
			if errFlag {
				queryFailed = true
				break
			}
			if done {
				break
			}
		}
		if !queryFailed {
			succeeded++
		}
	}

	// Require at least IPv4 TCP/UDP queries to succeed; otherwise fall back to /proc/self/net/*.
	if succeeded == 0 {
		return nil, false
	}
	return st, true
}

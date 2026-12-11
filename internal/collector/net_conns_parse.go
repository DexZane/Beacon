package collector

import (
	"bufio"
	"bytes"
	"io"
	"strconv"
	"strings"

	"beacon/internal/protocol"
)

// parseProcNetTCP parses /proc/self/net/tcp or /proc/self/net/tcp6 content.
// On Linux, /proc/self/net/* is strictly scoped to the current network namespace
// (the VPS / NAT container itself, never the hypervisor host).
func parseProcNetTCP(r io.Reader, dst *protocol.NetConnStat, isV6 bool) {
	sc := bufio.NewScanner(r)
	// Allow long lines safely while keeping allocations minimal.
	buf := make([]byte, 0, 64*1024)
	sc.Buffer(buf, 512*1024)
	first := true
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		st, ok := extractProcNetState(sc.Bytes())
		if !ok {
			continue
		}
		dst.TCPTotal++
		if isV6 {
			dst.TCPv6++
		} else {
			dst.TCPv4++
		}
		switch st {
		case 0x01: // TCP_ESTABLISHED
			dst.TCPEstablished++
		case 0x02, 0x03: // TCP_SYN_SENT, TCP_SYN_RECV
			dst.TCPSyn++
		case 0x06: // TCP_TIME_WAIT
			dst.TCPTimeWait++
		case 0x08: // TCP_CLOSE_WAIT
			dst.TCPCloseWait++
		case 0x0A: // TCP_LISTEN
			dst.TCPListen++
		default: // FIN_WAIT1/2, CLOSE, LAST_ACK, CLOSING, NEW_SYN_RECV
			dst.TCPOther++
		}
	}
}

// parseProcNetUDP parses /proc/self/net/udp or /proc/self/net/udp6 content.
func parseProcNetUDP(r io.Reader, dst *protocol.NetConnStat, isV6 bool) {
	sc := bufio.NewScanner(r)
	buf := make([]byte, 0, 64*1024)
	sc.Buffer(buf, 512*1024)
	first := true
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		if _, ok := extractProcNetState(sc.Bytes()); !ok {
			continue
		}
		dst.UDPTotal++
		if isV6 {
			dst.UDPv6++
		} else {
			dst.UDPv4++
		}
	}
}

// extractProcNetState extracts the 4th whitespace-separated field (hex socket state "st")
// from a /proc/net/{tcp,tcp6,udp,udp6} line without allocating a slice of strings.
// Format: "   0: 0100007F:1F90 00000000:0000 0A ..."
func extractProcNetState(line []byte) (byte, bool) {
	n := len(line)
	i := 0
	field := 0
	for i < n {
		for i < n && (line[i] == ' ' || line[i] == '\t') {
			i++
		}
		if i >= n {
			break
		}
		start := i
		for i < n && line[i] != ' ' && line[i] != '\t' {
			i++
		}
		if field == 3 {
			tok := line[start:i]
			if len(tok) != 2 {
				return 0, false
			}
			hi, ok1 := fromHexNibble(tok[0])
			lo, ok2 := fromHexNibble(tok[1])
			if !ok1 || !ok2 {
				return 0, false
			}
			return (hi << 4) | lo, true
		}
		field++
	}
	return 0, false
}

func fromHexNibble(b byte) (byte, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	default:
		return 0, false
	}
}

func parseSingleInt(data []byte) int {
	s := strings.TrimSpace(string(bytes.TrimSpace(data)))
	if s == "" {
		return 0
	}
	v, err := strconv.Atoi(s)
	if err != nil || v < 0 {
		return 0
	}
	return v
}

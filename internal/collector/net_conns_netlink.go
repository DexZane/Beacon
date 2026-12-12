package collector

import (
	"encoding/binary"

	"beacon/internal/protocol"
)

const (
	nlmsgHdrLen     = 16
	inetDiagReqV2Sz = 56
	inetDiagMsgSz   = 72

	nlmsgError      = 2
	nlmsgDone       = 3
	sockDiagByFam   = 20
	nlmFRequest     = 0x0001
	nlmFDump        = 0x0300 // NLM_F_ROOT | NLM_F_MATCH
	netlinkSockDiag = 4

	afInet4    = 2
	afInet6    = 10
	ipprotoTCP = 6
	ipprotoUDP = 17
)

// buildInetDiagRequest constructs a 72-byte NETLINK_SOCK_DIAG dump request (nlmsghdr + inet_diag_req_v2).
func buildInetDiagRequest(family, proto uint8, seq uint32) []byte {
	buf := make([]byte, nlmsgHdrLen+inetDiagReqV2Sz)
	// nlmsghdr (native endian on Linux x86_64/arm64 is little-endian)
	binary.LittleEndian.PutUint32(buf[0:4], uint32(len(buf)))
	binary.LittleEndian.PutUint16(buf[4:6], sockDiagByFam)
	binary.LittleEndian.PutUint16(buf[6:8], nlmFRequest|nlmFDump)
	binary.LittleEndian.PutUint32(buf[8:12], seq)
	// pid = 0 (kernel)

	// inet_diag_req_v2
	req := buf[nlmsgHdrLen:]
	req[0] = family
	req[1] = proto
	// idiag_ext = 0, pad = 0
	binary.LittleEndian.PutUint32(req[4:8], 0xffffffff) // all states
	return buf
}

// parseInetDiagMessages parses a single netlink recv buffer and tallies socket states into st.
// Returns (done, errFlag).
func parseInetDiagMessages(buf []byte, proto uint8, ipv6 bool, st *protocol.NetConnStat) (done bool, errFlag bool) {
	offset := 0
	for offset+nlmsgHdrLen <= len(buf) {
		msgLen := int(binary.LittleEndian.Uint32(buf[offset : offset+4]))
		msgType := binary.LittleEndian.Uint16(buf[offset+4 : offset+6])
		if msgLen < nlmsgHdrLen || offset+msgLen > len(buf) {
			break
		}
		payload := buf[offset+nlmsgHdrLen : offset+msgLen]
		switch msgType {
		case nlmsgDone:
			return true, false
		case nlmsgError:
			if len(payload) >= 4 {
				code := int32(binary.LittleEndian.Uint32(payload[0:4]))
				if code != 0 {
					return true, true
				}
			}
			return true, false
		case sockDiagByFam:
			if len(payload) >= inetDiagMsgSz {
				tallyInetDiagMsg(payload[:inetDiagMsgSz], proto, ipv6, st)
			}
		}
		// Netlink messages are 4-byte aligned.
		aligned := (msgLen + 3) &^ 3
		if aligned <= 0 {
			break
		}
		offset += aligned
	}
	return false, false
}

func tallyInetDiagMsg(msg []byte, proto uint8, ipv6 bool, st *protocol.NetConnStat) {
	state := msg[1]
	if proto == ipprotoTCP {
		st.TCPTotal++
		switch state {
		case 0x01: // TCP_ESTABLISHED
			st.TCPEstablished++
			if ipv6 {
				st.TCPv6++
			} else {
				st.TCPv4++
			}
		case 0x06: // TCP_TIME_WAIT
			st.TCPTimeWait++
		case 0x0a: // TCP_LISTEN
			st.TCPListen++
		case 0x08: // TCP_CLOSE_WAIT
			st.TCPCloseWait++
		case 0x02, 0x03: // TCP_SYN_SENT, TCP_SYN_RECV
			st.TCPSyn++
		default:
			st.TCPOther++
		}
		return
	}

	if proto == ipprotoUDP {
		st.UDPTotal++
		// inet_diag_sockid starts at offset 4:
		// sport: 4..5, dport: 6..7, src: 8..23, dst: 24..39
		dport := binary.BigEndian.Uint16(msg[6:8])
		dstLen := 4
		if ipv6 {
			dstLen = 16
		}
		hasRemote := dport != 0
		if !hasRemote {
			for i := 0; i < dstLen; i++ {
				if msg[24+i] != 0 {
					hasRemote = true
					break
				}
			}
		}
		if state == 0x01 || hasRemote {
			st.UDPActive++
			if ipv6 {
				st.UDPv6++
			} else {
				st.UDPv4++
			}
		}
	}
}

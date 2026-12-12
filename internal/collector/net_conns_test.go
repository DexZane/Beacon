package collector

import (
	"encoding/binary"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestParseProcNetTCPAndUDP(t *testing.T) {
	tcpSample := strings.Join([]string{
		"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
		"   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0",
		"   1: 0A000002:01BB C0A80105:D432 01 00000000:00000000 02:00000010 00000000     0        0 23456 2 0000000000000000 20 4 30 10 -1",
		"   2: 0A000002:01BB C0A80106:D433 06 00000000:00000000 03:00000005 00000000     0        0 0 2 0000000000000000",
		"   3: 0A000002:01BB C0A80107:D434 08 00000000:00000000 00:00000000 00000000     0        0 34567 1 0000000000000000",
		"   4: 0A000002:01BB C0A80108:D435 02 00000000:00000000 01:00000001 00000000     0        0 45678 1 0000000000000000",
		"   5: 0A000002:01BB C0A80109:D436 04 00000000:00000000 01:00000001 00000000     0        0 56789 1 0000000000000000",
	}, "\n")

	tcp6Sample := strings.Join([]string{
		"  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
		"   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 99999",
		"   1: 0000000000000000FFFF00000A000002:01BB 0000000000000000FFFF0000C0A8010A:E100 01 00000000:00000000 00:00000000 00000000     0        0 99998",
	}, "\n")

	udpSample := strings.Join([]string{
		"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops",
		"   0: 00000000:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 11111 2 0000000000000000 0",
		"   1: 0A000002:01BB C0A8010B:C350 01 00000000:00000000 00:00000000 00000000     0        0 22222 2 0000000000000000 0",
	}, "\n")

	udp6Sample := strings.Join([]string{
		"  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops",
		"   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00:00000000     0        0 33333 2 0000000000000000 0",
	}, "\n")

	st := &protocol.NetConnStat{}
	parseProcNetTCP(strings.NewReader(tcpSample), st, false)
	parseProcNetTCP(strings.NewReader(tcp6Sample), st, true)
	parseProcNetUDP(strings.NewReader(udpSample), st, false)
	parseProcNetUDP(strings.NewReader(udp6Sample), st, true)

	if st.TCPTotal != 8 || st.TCPEstablished != 2 || st.TCPv4 != 1 || st.TCPv6 != 1 {
		t.Fatalf("unexpected TCP active/total stats: %+v", st)
	}
	if st.TCPListen != 2 || st.TCPTimeWait != 1 || st.TCPCloseWait != 1 || st.TCPSyn != 1 || st.TCPOther != 1 {
		t.Fatalf("unexpected TCP state breakdown: %+v", st)
	}
	if st.UDPTotal != 3 || st.UDPActive != 1 || st.UDPv4 != 1 || st.UDPv6 != 0 {
		t.Fatalf("unexpected UDP active/total stats: %+v", st)
	}
}

func makeNetlinkDiagFrame(family, state uint8, dport uint16, dst []byte) []byte {
	total := nlmsgHdrLen + inetDiagMsgSz
	buf := make([]byte, total)
	binary.LittleEndian.PutUint32(buf[0:4], uint32(total))
	binary.LittleEndian.PutUint16(buf[4:6], sockDiagByFam)
	msg := buf[nlmsgHdrLen:]
	msg[0] = family
	msg[1] = state
	binary.BigEndian.PutUint16(msg[6:8], dport)
	copy(msg[24:40], dst)
	return buf
}

func makeNetlinkDoneFrame() []byte {
	buf := make([]byte, nlmsgHdrLen)
	binary.LittleEndian.PutUint32(buf[0:4], nlmsgHdrLen)
	binary.LittleEndian.PutUint16(buf[4:6], nlmsgDone)
	return buf
}

func TestParseInetDiagMessages(t *testing.T) {
	st := &protocol.NetConnStat{}

	var tcpBuf []byte
	tcpBuf = append(tcpBuf, makeNetlinkDiagFrame(afInet4, 0x01, 443, []byte{1, 1, 1, 1})...) // ESTABLISHED
	tcpBuf = append(tcpBuf, makeNetlinkDiagFrame(afInet4, 0x0a, 0, nil)...)                   // LISTEN
	tcpBuf = append(tcpBuf, makeNetlinkDiagFrame(afInet4, 0x06, 443, []byte{1, 1, 1, 1})...) // TIME_WAIT
	tcpBuf = append(tcpBuf, makeNetlinkDiagFrame(afInet4, 0x08, 443, []byte{1, 1, 1, 1})...) // CLOSE_WAIT
	tcpBuf = append(tcpBuf, makeNetlinkDoneFrame()...)

	done, errFlag := parseInetDiagMessages(tcpBuf, ipprotoTCP, false, st)
	if !done || errFlag {
		t.Fatalf("expected clean done for TCP netlink parse, got done=%v err=%v", done, errFlag)
	}

	var udpBuf []byte
	udpBuf = append(udpBuf, makeNetlinkDiagFrame(afInet4, 0x07, 0, nil)...)                    // idle local listener
	udpBuf = append(udpBuf, makeNetlinkDiagFrame(afInet4, 0x01, 53, []byte{8, 8, 8, 8})...)   // active connected UDP
	udpBuf = append(udpBuf, makeNetlinkDiagFrame(afInet6, 0x07, 443, []byte{0x26, 0x06})...)  // active UDPv6 with remote
	udpBuf = append(udpBuf, makeNetlinkDoneFrame()...)

	done, errFlag = parseInetDiagMessages(udpBuf[:len(udpBuf)-nlmsgHdrLen-(nlmsgHdrLen+inetDiagMsgSz)], ipprotoUDP, false, st)
	if done || errFlag {
		t.Fatalf("unexpected status on partial UDPv4 parse: done=%v err=%v", done, errFlag)
	}
	done, errFlag = parseInetDiagMessages(udpBuf[2*(nlmsgHdrLen+inetDiagMsgSz):], ipprotoUDP, true, st)
	if !done || errFlag {
		t.Fatalf("expected clean done on UDPv6 parse: done=%v err=%v", done, errFlag)
	}

	if st.TCPTotal != 4 || st.TCPEstablished != 1 || st.TCPv4 != 1 || st.TCPListen != 1 || st.TCPTimeWait != 1 || st.TCPCloseWait != 1 {
		t.Fatalf("unexpected TCP netlink stats: %+v", st)
	}
	if st.UDPTotal != 3 || st.UDPActive != 2 || st.UDPv4 != 1 || st.UDPv6 != 1 {
		t.Fatalf("unexpected UDP netlink stats: %+v", st)
	}
}

func TestNetConnSamplerAdaptiveThrottle(t *testing.T) {
	now := time.Unix(1700000000, 0)
	calls := 0
	current := &protocol.NetConnStat{TCPTotal: 6000, TCPEstablished: 4200, UDPTotal: 200, UDPActive: 80}

	sampler := &netConnSampler{
		nowFn: func() time.Time { return now },
		fetchFn: func() *protocol.NetConnStat {
			calls++
			cp := *current
			return &cp
		},
	}

	r1 := sampler.Sample()
	if calls != 1 || r1.TCPEstablished != 4200 {
		t.Fatalf("expected first sample fetch, calls=%d r1=%+v", calls, r1)
	}

	// Within 3s TTL for >=5000 sockets: should serve cached copy without re-fetching.
	now = now.Add(2 * time.Second)
	current.TCPEstablished = 9999
	r2 := sampler.Sample()
	if calls != 1 || r2.TCPEstablished != 4200 {
		t.Fatalf("expected cached sample within 3s TTL, calls=%d r2=%+v", calls, r2)
	}

	// After 3s TTL expires: should fetch fresh stats.
	now = now.Add(2 * time.Second)
	r3 := sampler.Sample()
	if calls != 2 || r3.TCPEstablished != 9999 {
		t.Fatalf("expected fresh sample after TTL, calls=%d r3=%+v", calls, r3)
	}
}

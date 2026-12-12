package collector

import (
	"strings"
	"testing"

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
		"   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 33333 2 0000000000000000 0",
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

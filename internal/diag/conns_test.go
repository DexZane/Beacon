package diag

import (
	"strings"
	"testing"
)

func TestConnAggregatorParseProcNet(t *testing.T) {
	tcpSample := strings.Join([]string{
		"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
		"   0: 00000000:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 100",
		"   1: 0A000002:01BB 01020304:C350 01 00000000:00000000 00:00000000 00000000     0        0 101",
		"   2: 0A000002:01BB 01020304:C351 06 00000000:00000000 00:00000000 00000000     0        0 102",
		"   3: 0A000002:0050 05060708:C352 01 00000000:00000000 00:00000000 00000000     0        0 103",
	}, "\n")
	udpSample := strings.Join([]string{
		"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
		"   0: 0A000002:01BB 01020304:D000 01 00000000:00000000 00:00000000 00000000     0        0 201",
	}, "\n")

	agg := newConnAggregator()
	agg.parseProcNetStream(strings.NewReader(tcpSample), true, false)
	agg.parseProcNetStream(strings.NewReader(udpSample), false, false)
	payload := agg.finalize("netns (/proc/self/net)", "all")

	if payload.Summary.TCPTotal != 4 || payload.Summary.TCPEstablished != 2 || payload.Summary.TCPTimeWait != 1 || payload.Summary.TCPListen != 1 {
		t.Fatalf("unexpected TCP summary: %+v", payload.Summary)
	}
	if payload.Summary.UDPTotal != 1 {
		t.Fatalf("unexpected UDP summary: %+v", payload.Summary)
	}
	if len(payload.TopLocalPorts) == 0 || payload.TopLocalPorts[0].Port != 443 || payload.TopLocalPorts[0].Total != 3 {
		t.Fatalf("expected port 443 top with 3 active conns, got %+v", payload.TopLocalPorts)
	}
	if len(payload.TopRemoteIPs) == 0 || payload.TopRemoteIPs[0].IP != "4.3.2.1" || payload.TopRemoteIPs[0].Total != 3 {
		t.Fatalf("expected peer 4.3.2.1 top with 3 conns, got %+v", payload.TopRemoteIPs)
	}
}

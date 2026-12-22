package alert

import (
	"math"
	"testing"

	"beacon/internal/protocol"
)

func TestConnAndConntrackMetricExtraction(t *testing.T) {
	if !IsValidMetric("conntrack_pct") || !IsValidMetric("tcp_time_wait") {
		t.Fatalf("expected conntrack_pct and tcp_time_wait to be valid alert metrics")
	}

	node := protocol.NodeItem{
		ID:     "node-nat-1",
		Status: "online",
		Live: protocol.LiveSnapshot{
			TCPConns: 120,
			UDPConns: 35,
			NetConns: &protocol.NetConnStat{
				TCPTotal:       900,
				TCPEstablished: 120,
				TCPTimeWait:    640,
				UDPActive:      35,
				ConntrackUsed:  52428,
				ConntrackMax:   65536,
			},
		},
	}

	val, ok := extractMetric(node, protocol.AlertRule{Metric: "conntrack_pct"}, 0, nil, nil, nil, nil)
	if !ok || math.Abs(val-79.9987) > 0.05 {
		t.Fatalf("unexpected conntrack_pct: ok=%v val=%v", ok, val)
	}

	tw, ok := extractMetric(node, protocol.AlertRule{Metric: "tcp_time_wait"}, 0, nil, nil, nil, nil)
	if !ok || tw != 640 {
		t.Fatalf("unexpected tcp_time_wait: ok=%v val=%v", ok, tw)
	}

	tcp, ok := extractMetric(node, protocol.AlertRule{Metric: "tcp_conns"}, 0, nil, nil, nil, nil)
	if !ok || tcp != 120 {
		t.Fatalf("expected active-only tcp_conns=120, got ok=%v val=%v", ok, tcp)
	}

	udp, ok := extractMetric(node, protocol.AlertRule{Metric: "udp_conns"}, 0, nil, nil, nil, nil)
	if !ok || udp != 35 {
		t.Fatalf("expected active-only udp_conns=35, got ok=%v val=%v", ok, udp)
	}

	// Without ConntrackMax, conntrack_pct must not emit a bogus 0%.
	node.Live.NetConns.ConntrackMax = 0
	if _, ok := extractMetric(node, protocol.AlertRule{Metric: "conntrack_pct"}, 0, nil, nil, nil, nil); ok {
		t.Fatalf("expected conntrack_pct to skip when ConntrackMax == 0")
	}
}

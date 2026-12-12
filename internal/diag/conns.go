package diag

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"beacon/internal/protocol"
)

type ConnPortStat struct {
	Port        int `json:"port"`
	TCP         int `json:"tcp"`
	UDP         int `json:"udp"`
	Established int `json:"established"`
	Total       int `json:"total"`
}

type ConnPeerStat struct {
	IP          string `json:"ip"`
	TCP         int    `json:"tcp"`
	UDP         int    `json:"udp"`
	Established int    `json:"established"`
	TimeWait    int    `json:"time_wait"`
	Total       int    `json:"total"`
}

type ConnDiagPayload struct {
	CheckedAt     int64                `json:"checked_at"`
	Scope         string               `json:"scope"`
	Filter        string               `json:"filter"`
	Summary       protocol.NetConnStat `json:"summary"`
	TopLocalPorts []ConnPortStat       `json:"top_local_ports"`
	TopRemoteIPs  []ConnPeerStat       `json:"top_remote_ips"`
}

type connAggregator struct {
	summary protocol.NetConnStat
	ports   map[int]*ConnPortStat
	peers   map[string]*ConnPeerStat
}

func newConnAggregator() *connAggregator {
	return &connAggregator{
		ports: make(map[int]*ConnPortStat),
		peers: make(map[string]*ConnPeerStat),
	}
}

func (a *connAggregator) recordTCP(isV6 bool, state byte, localPort int, remoteIP string) {
	a.summary.TCPTotal++
	switch state {
	case 0x01:
		a.summary.TCPEstablished++
		if isV6 {
			a.summary.TCPv6++
		} else {
			a.summary.TCPv4++
		}
	case 0x02, 0x03:
		a.summary.TCPSyn++
	case 0x06:
		a.summary.TCPTimeWait++
	case 0x08:
		a.summary.TCPCloseWait++
	case 0x0A:
		a.summary.TCPListen++
	default:
		a.summary.TCPOther++
	}

	if localPort > 0 && state != 0x0A {
		ps := a.ports[localPort]
		if ps == nil {
			ps = &ConnPortStat{Port: localPort}
			a.ports[localPort] = ps
		}
		ps.TCP++
		ps.Total++
		if state == 0x01 {
			ps.Established++
		}
	}

	if remoteIP != "" && !isUnspecifiedIP(remoteIP) && state != 0x0A {
		pr := a.peers[remoteIP]
		if pr == nil {
			pr = &ConnPeerStat{IP: remoteIP}
			a.peers[remoteIP] = pr
		}
		pr.TCP++
		pr.Total++
		if state == 0x01 {
			pr.Established++
		} else if state == 0x06 {
			pr.TimeWait++
		}
	}
}

func (a *connAggregator) recordUDP(isV6 bool, localPort int, remoteIP string) {
	a.summary.UDPTotal++
	active := remoteIP != "" && !isUnspecifiedIP(remoteIP)
	if active {
		a.summary.UDPActive++
		if isV6 {
			a.summary.UDPv6++
		} else {
			a.summary.UDPv4++
		}
	}
	if localPort > 0 && active {
		ps := a.ports[localPort]
		if ps == nil {
			ps = &ConnPortStat{Port: localPort}
			a.ports[localPort] = ps
		}
		ps.UDP++
		ps.Total++
	}
	if active {
		pr := a.peers[remoteIP]
		if pr == nil {
			pr = &ConnPeerStat{IP: remoteIP}
			a.peers[remoteIP] = pr
		}
		pr.UDP++
		pr.Total++
	}
}

func (a *connAggregator) finalize(scope, filter string) ConnDiagPayload {
	topPorts := make([]ConnPortStat, 0, len(a.ports))
	for _, p := range a.ports {
		topPorts = append(topPorts, *p)
	}
	sort.Slice(topPorts, func(i, j int) bool {
		if topPorts[i].Total != topPorts[j].Total {
			return topPorts[i].Total > topPorts[j].Total
		}
		return topPorts[i].Port < topPorts[j].Port
	})
	if len(topPorts) > 10 {
		topPorts = topPorts[:10]
	}

	topPeers := make([]ConnPeerStat, 0, len(a.peers))
	for _, p := range a.peers {
		topPeers = append(topPeers, *p)
	}
	sort.Slice(topPeers, func(i, j int) bool {
		if topPeers[i].Total != topPeers[j].Total {
			return topPeers[i].Total > topPeers[j].Total
		}
		return topPeers[i].IP < topPeers[j].IP
	})
	if len(topPeers) > 10 {
		topPeers = topPeers[:10]
	}

	return ConnDiagPayload{
		CheckedAt:     time.Now().Unix(),
		Scope:         scope,
		Filter:        filter,
		Summary:       a.summary,
		TopLocalPorts: topPorts,
		TopRemoteIPs:  topPeers,
	}
}

func (a *connAggregator) parseProcNetStream(r io.Reader, isTCP, isV6 bool) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 512*1024)
	first := true
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		fields := strings.Fields(sc.Text())
		if len(fields) < 4 {
			continue
		}
		_, localPort, okL := parseProcAddr(fields[1], isV6)
		remoteIP, _, okR := parseProcAddr(fields[2], isV6)
		stVal, err := strconv.ParseUint(fields[3], 16, 8)
		if !okL || !okR || err != nil {
			continue
		}
		if isTCP {
			a.recordTCP(isV6, byte(stVal), localPort, remoteIP)
		} else {
			a.recordUDP(isV6, localPort, remoteIP)
		}
	}
}

func parseProcAddr(tok string, isV6 bool) (string, int, bool) {
	ipHex, portHex, ok := strings.Cut(tok, ":")
	if !ok {
		return "", 0, false
	}
	portVal, err := strconv.ParseUint(portHex, 16, 16)
	if err != nil {
		return "", 0, false
	}
	if !isV6 {
		if len(ipHex) != 8 {
			return "", 0, false
		}
		b, err := hex.DecodeString(ipHex)
		if err != nil || len(b) != 4 {
			return "", 0, false
		}
		// Linux /proc/net/tcp stores IPv4 in host-endian 32-bit hex (little-endian on x86/arm64).
		ip := net.IPv4(b[3], b[2], b[1], b[0])
		return ip.String(), int(portVal), true
	}
	if len(ipHex) != 32 {
		return "", 0, false
	}
	raw, err := hex.DecodeString(ipHex)
	if err != nil || len(raw) != 16 {
		return "", 0, false
	}
	// Linux /proc/net/tcp6 stores IPv6 as four 32-bit host-endian words.
	var ipBytes [16]byte
	for w := 0; w < 4; w++ {
		word := binary.LittleEndian.Uint32(raw[w*4 : w*4+4])
		binary.BigEndian.PutUint32(ipBytes[w*4:w*4+4], word)
	}
	ip := net.IP(ipBytes[:])
	if ip4 := ip.To4(); ip4 != nil {
		return ip4.String(), int(portVal), true
	}
	return ip.String(), int(portVal), true
}

func isUnspecifiedIP(ip string) bool {
	return ip == "" || ip == "0.0.0.0" || ip == "::" || ip == "*"
}

func runConnsDiag(target string) (bool, string, string) {
	filter := strings.ToLower(strings.TrimSpace(target))
	if filter == "" {
		filter = "all"
	}
	payload, err := collectConnDiag(filter)
	if err != nil {
		return false, "", err.Error()
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return false, "", err.Error()
	}
	return true, string(raw), ""
}

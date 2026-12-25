package hub

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unsafe"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

func TestStreamClientEnqueueDropsOldestWithoutBlocking(t *testing.T) {
	c := &StreamClient{
		send: make(chan []byte, streamClientQueueCap),
		done: make(chan struct{}),
	}

	// Fill queue beyond capacity with dropOldest=true; must never block.
	start := time.Now()
	for i := 0; i < streamClientQueueCap*4; i++ {
		c.enqueue([]byte(fmt.Sprintf("frame-%d", i)), true)
	}
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("enqueue blocked unexpectedly: %v", elapsed)
	}
	if got := len(c.send); got != streamClientQueueCap {
		t.Fatalf("expected queue len %d, got %d", streamClientQueueCap, got)
	}
	// Verify oldest frames were evicted and newest frame is retained.
	var last string
	for len(c.send) > 0 {
		last = string(<-c.send)
	}
	wantLast := fmt.Sprintf("frame-%d", streamClientQueueCap*4-1)
	if last != wantLast {
		t.Fatalf("expected newest frame %q, got %q", wantLast, last)
	}
}

func TestHubStatsReflectRegisteredClients(t *testing.T) {
	dir := t.TempDir()
	coreStore, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer coreStore.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	h := New(coreStore, tsStore)
	defer h.Close()

	agents, streams := h.Stats()
	if agents != 0 || streams != 0 {
		t.Fatalf("expected 0/0 initially, got %d/%d", agents, streams)
	}

	client := &StreamClient{
		send: make(chan []byte, streamClientQueueCap),
		done: make(chan struct{}),
	}
	h.mu.Lock()
	h.streams[client] = struct{}{}
	h.mu.Unlock()

	_, streams = h.Stats()
	if streams != 1 {
		t.Fatalf("expected 1 stream client, got %d", streams)
	}
}

func BenchmarkSnapshotNodes(b *testing.B) {
	dir := b.TempDir()
	coreStore, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		b.Fatalf("open core: %v", err)
	}
	defer coreStore.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		b.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	for i := 0; i < 64; i++ {
		_, _, err := coreStore.EnrollNode(protocol.AgentHello{
			Name:      fmt.Sprintf("bench-node-%02d", i),
			Group:     "prod",
			Tags:      []string{"bench", "edge"},
			Region:    "US-West",
			OS:        "linux",
			Arch:      "amd64",
			CPUCores:  4,
			MemTotal:  8 << 30,
			DiskTotal: 100 << 30,
		}, "198.51.100.10")
		if err != nil {
			b.Fatalf("enroll node %d: %v", i, err)
		}
	}

	h := New(coreStore, tsStore)
	defer h.Close()

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		list, err := h.SnapshotNodes(false, false, false)
		if err != nil || len(list) != 64 {
			b.Fatalf("unexpected snapshot result: len=%d err=%v", len(list), err)
		}
	}
}

func BenchmarkSnapshotNode(b *testing.B) {
	for _, nodeCount := range []int{50, 200, 500} {
		dir := b.TempDir()
		coreStore, err := core.Open(filepath.Join(dir, "core.db"))
		if err != nil {
			b.Fatalf("open core: %v", err)
		}
		tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
		if err != nil {
			_ = coreStore.Close()
			b.Fatalf("open ts: %v", err)
		}

		var targetID string
		for i := 0; i < nodeCount; i++ {
			node, _, err := coreStore.EnrollNode(protocol.AgentHello{
				Name:      fmt.Sprintf("bench-node-%03d", i),
				Group:     "prod",
				Tags:      []string{"bench", "edge"},
				Region:    "US-West",
				OS:        "linux",
				Arch:      "amd64",
				CPUCores:  4,
				MemTotal:  8 << 30,
				DiskTotal: 100 << 30,
			}, "198.51.100.10")
			if err != nil {
				b.Fatalf("enroll node %d: %v", i, err)
			}
			if i == nodeCount/2 {
				targetID = node.ID
			}
		}

		h := New(coreStore, tsStore)

		b.Run(fmt.Sprintf("warm/%d", nodeCount), func(b *testing.B) {
			if _, err := h.SnapshotNodes(false, false, false); err != nil {
				b.Fatalf("warm cache: %v", err)
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				node, err := h.SnapshotNode(targetID, false, false, false)
				if err != nil || node == nil || node.ID != targetID {
					b.Fatalf("unexpected snapshot node result: node=%+v err=%v", node, err)
				}
			}
		})

		b.Run(fmt.Sprintf("cold/%d", nodeCount), func(b *testing.B) {
			h.InvalidateNodesCache()
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				node, err := h.SnapshotNode(targetID, false, false, false)
				if err != nil || node == nil || node.ID != targetID {
					b.Fatalf("unexpected cold snapshot node result: node=%+v err=%v", node, err)
				}
			}
		})

		h.Close()
		_ = tsStore.Close()
		_ = coreStore.Close()
	}
}

func TestHubSSEBroadcastSharedFrameAndSlowClient(t *testing.T) {
	dir := t.TempDir()
	coreStore, err := core.Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer coreStore.Close()
	tsStore, err := ts.Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts: %v", err)
	}
	defer tsStore.Close()

	site, err := coreStore.GetSettings()
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	site.MaskConnsOnPublic = true
	if err := coreStore.SaveSettings(site); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	node, _, err := coreStore.EnrollNode(protocol.AgentHello{
		Name:      "sse-node-01",
		Group:     "prod",
		Region:    "US-West",
		OS:        "linux",
		Arch:      "amd64",
		CPUCores:  4,
		MemTotal:  8 << 30,
		DiskTotal: 100 << 30,
	}, "198.51.100.20")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}

	h := New(coreStore, tsStore)
	defer h.Close()

	authed1, initAuthed1, err := h.RegisterSSESubscriber(true)
	if err != nil {
		t.Fatalf("register authed1: %v", err)
	}
	defer h.UnregisterSSESubscriber(authed1)

	authed2, _, err := h.RegisterSSESubscriber(true)
	if err != nil {
		t.Fatalf("register authed2: %v", err)
	}
	defer h.UnregisterSSESubscriber(authed2)

	public1, _, err := h.RegisterSSESubscriber(false)
	if err != nil {
		t.Fatalf("register public1: %v", err)
	}
	defer h.UnregisterSSESubscriber(public1)

	public2, _, err := h.RegisterSSESubscriber(false)
	if err != nil {
		t.Fatalf("register public2: %v", err)
	}
	defer h.UnregisterSSESubscriber(public2)

	slowSub, _, err := h.RegisterSSESubscriber(true)
	if err != nil {
		t.Fatalf("register slowSub: %v", err)
	}
	defer h.UnregisterSSESubscriber(slowSub)

	// Verify initial frame has valid SSE framing and StreamNodePatch schema (no static NodeItem fields).
	if !bytes.HasPrefix(initAuthed1, []byte("event: snapshot\ndata: ")) || !bytes.HasSuffix(initAuthed1, []byte("\n\n")) {
		t.Fatalf("unexpected initial SSE frame: %q", string(initAuthed1))
	}
	if strings.Contains(string(initAuthed1), `"os":`) || strings.Contains(string(initAuthed1), `"arch":`) {
		t.Fatalf("expected compact StreamNodePatch payload without static NodeItem fields, got: %s", string(initAuthed1))
	}

	nodes := []protocol.NodeItem{
		{
			ID:     node.ID,
			Name:   node.Name,
			OS:     "linux",
			Status: "online",
			Live: protocol.LiveSnapshot{
				CPU:      42.5,
				TCPConns: 123,
				UDPConns: 45,
			},
		},
	}

	// Single BroadcastSnapshot must share identical pre-marshaled byte slices per masking class.
	h.BroadcastSnapshot(nodes)

	readFrame := func(sub *SSESubscriber, label string) []byte {
		t.Helper()
		select {
		case f := <-sub.C():
			return f
		case <-time.After(time.Second):
			t.Fatalf("%s: timed out waiting for SSE frame", label)
			return nil
		}
	}

	af1 := readFrame(authed1, "authed1")
	af2 := readFrame(authed2, "authed2")
	pf1 := readFrame(public1, "public1")
	pf2 := readFrame(public2, "public2")

	if !bytes.Equal(af1, af2) || unsafe.SliceData(af1) != unsafe.SliceData(af2) {
		t.Fatalf("expected authed SSE subscribers to share identical pre-marshaled frame slice")
	}
	if !bytes.Equal(pf1, pf2) || unsafe.SliceData(pf1) != unsafe.SliceData(pf2) {
		t.Fatalf("expected public SSE subscribers to share identical pre-marshaled frame slice")
	}

	parseMsg := func(frame []byte) protocol.StreamMessage {
		t.Helper()
		raw := bytes.TrimSuffix(bytes.TrimPrefix(frame, []byte("event: snapshot\ndata: ")), []byte("\n\n"))
		var msg protocol.StreamMessage
		if err := json.Unmarshal(raw, &msg); err != nil {
			t.Fatalf("unmarshal SSE frame JSON: %v (raw=%s)", err, string(raw))
		}
		return msg
	}

	authedMsg := parseMsg(af1)
	if authedMsg.Type != "snapshot" || len(authedMsg.Nodes) != 1 || authedMsg.Nodes[0].Live.TCPConns != 123 || authedMsg.Nodes[0].Live.UDPConns != 45 {
		t.Fatalf("unexpected authed snapshot payload: %+v", authedMsg)
	}
	publicMsg := parseMsg(pf1)
	if publicMsg.Type != "snapshot" || len(publicMsg.Nodes) != 1 || publicMsg.Nodes[0].Live.TCPConns != 0 || publicMsg.Nodes[0].Live.UDPConns != 0 {
		t.Fatalf("expected public snapshot conns to be masked, got: %+v", publicMsg)
	}

	// New subscriber immediately receives cached frame without re-marshaling.
	authed3, cachedInit, err := h.RegisterSSESubscriber(true)
	if err != nil {
		t.Fatalf("register authed3: %v", err)
	}
	defer h.UnregisterSSESubscriber(authed3)
	if unsafe.SliceData(cachedInit) != unsafe.SliceData(af1) {
		t.Fatalf("expected new subscriber to receive cached formatted SSE frame")
	}

	// BroadcastAlert and BroadcastAudit must NOT be forwarded to SSE subscribers.
	h.BroadcastAlert(protocol.AlertEvent{ID: "ev-1", Status: "firing"})
	h.BroadcastAudit(protocol.AuditLogItem{ID: 1, Action: "test"})
	select {
	case unexpected := <-authed1.C():
		t.Fatalf("expected alert/audit not to be sent to SSE subscriber, got %q", string(unexpected))
	case <-time.After(50 * time.Millisecond):
	}

	// Slow client (never drained) must not block BroadcastSnapshot or fast clients.
	start := time.Now()
	const bursts = streamClientQueueCap * 3
	for i := 0; i < bursts; i++ {
		nodes[0].Live.CPU = float64(10 + i)
		h.BroadcastSnapshot(nodes)
		fastFrame := readFrame(authed1, fmt.Sprintf("fast-burst-%d", i))
		fastMsg := parseMsg(fastFrame)
		if fastMsg.Nodes[0].Live.CPU != float64(10+i) {
			t.Fatalf("fast client expected CPU %.0f, got %.0f", float64(10+i), fastMsg.Nodes[0].Live.CPU)
		}
		_ = readFrame(authed2, "drain-authed2")
		_ = readFrame(authed3, "drain-authed3")
		_ = readFrame(public1, "drain-public1")
		_ = readFrame(public2, "drain-public2")
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("BroadcastSnapshot blocked due to slow SSE client: %v", elapsed)
	}

	// Slow subscriber queue must be bounded and retain the newest frame.
	var lastSlow protocol.StreamMessage
	drained := 0
	for {
		select {
		case f := <-slowSub.C():
			lastSlow = parseMsg(f)
			drained++
		default:
			goto doneDrain
		}
	}
doneDrain:
	if drained != streamClientQueueCap {
		t.Fatalf("expected slow subscriber queue len %d, got %d", streamClientQueueCap, drained)
	}
	wantLastCPU := float64(10 + bursts - 1)
	if lastSlow.Nodes[0].Live.CPU != wantLastCPU {
		t.Fatalf("expected slow subscriber newest frame CPU %.0f, got %.0f", wantLastCPU, lastSlow.Nodes[0].Live.CPU)
	}
}

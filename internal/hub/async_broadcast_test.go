package hub

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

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

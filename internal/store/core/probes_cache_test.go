package core

import (
	"path/filepath"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestListProbesCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	// Seed a probe so the list is non-empty.
	p1 := protocol.ProbeTask{
		ID:          "probe-cache-1",
		Name:        "Cache Probe 1",
		Kind:        "tcp",
		Target:      "1.1.1.1:443",
		IntervalSec: 30,
		TimeoutMs:   2000,
		Enabled:     true,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"asia"}},
	}
	if err := st.CreateProbe(p1); err != nil {
		t.Fatalf("CreateProbe p1: %v", err)
	}

	beforeQueries := st.ProbeListQueryCount()
	got1, err := st.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes cold: %v", err)
	}
	if st.ProbeListQueryCount() != beforeQueries+1 {
		t.Fatalf("expected 1 SQLite query on cold ListProbes, got delta=%d", st.ProbeListQueryCount()-beforeQueries)
	}
	if len(got1) == 0 {
		t.Fatalf("expected non-empty probes list")
	}

	// Mutate returned copy to verify cache defensive cloning.
	got1[0].Name = "mutated-name"
	if len(got1[0].Selector.Groups) > 0 {
		got1[0].Selector.Groups[0] = "mutated-group"
	}

	// Repeated reads must hit the in-memory cache with zero additional SQLite queries.
	for i := 0; i < 5; i++ {
		gotWarm, err := st.ListProbes()
		if err != nil {
			t.Fatalf("ListProbes warm %d: %v", i, err)
		}
		if st.ProbeListQueryCount() != beforeQueries+1 {
			t.Fatalf("expected warm ListProbes to hit cache, got query delta=%d", st.ProbeListQueryCount()-beforeQueries)
		}
		if gotWarm[0].Name == "mutated-name" {
			t.Fatalf("cache was mutated through returned slice")
		}
		if len(gotWarm[0].Selector.Groups) > 0 && gotWarm[0].Selector.Groups[0] == "mutated-group" {
			t.Fatalf("cache selector groups were mutated through returned slice")
		}
	}

	// CreateProbe invalidates cache.
	p2 := protocol.ProbeTask{
		ID:          "probe-cache-2",
		Name:        "Cache Probe 2",
		Kind:        "http",
		Target:      "https://example.com",
		IntervalSec: 60,
		TimeoutMs:   3000,
		Enabled:     true,
		Selector:    protocol.SelectorRule{Groups: []string{"edge"}},
	}
	if err := st.CreateProbe(p2); err != nil {
		t.Fatalf("CreateProbe p2: %v", err)
	}
	afterCreate, err := st.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes after create: %v", err)
	}
	if st.ProbeListQueryCount() != beforeQueries+2 {
		t.Fatalf("expected CreateProbe to invalidate cache, got query delta=%d", st.ProbeListQueryCount()-beforeQueries)
	}
	foundP2 := false
	for _, p := range afterCreate {
		if p.ID == p2.ID {
			foundP2 = true
		}
	}
	if !foundP2 {
		t.Fatalf("created probe %s not found after cache invalidation", p2.ID)
	}

	// UpdateProbe invalidates cache.
	p2.Name = "Cache Probe 2 Updated"
	if ok, err := st.UpdateProbe(p2); err != nil || !ok {
		t.Fatalf("UpdateProbe p2: ok=%v err=%v", ok, err)
	}
	afterUpdate, err := st.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes after update: %v", err)
	}
	if st.ProbeListQueryCount() != beforeQueries+3 {
		t.Fatalf("expected UpdateProbe to invalidate cache, got query delta=%d", st.ProbeListQueryCount()-beforeQueries)
	}
	updatedName := ""
	for _, p := range afterUpdate {
		if p.ID == p2.ID {
			updatedName = p.Name
		}
	}
	if updatedName != "Cache Probe 2 Updated" {
		t.Fatalf("expected updated probe name, got %q", updatedName)
	}

	// SetProbeEnabled invalidates cache.
	if err := st.SetProbeEnabled(p2.ID, false); err != nil {
		t.Fatalf("SetProbeEnabled: %v", err)
	}
	afterDisable, err := st.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes after SetProbeEnabled: %v", err)
	}
	if st.ProbeListQueryCount() != beforeQueries+4 {
		t.Fatalf("expected SetProbeEnabled to invalidate cache, got query delta=%d", st.ProbeListQueryCount()-beforeQueries)
	}
	for _, p := range afterDisable {
		if p.ID == p2.ID && p.Enabled {
			t.Fatalf("expected probe %s to be disabled after cache invalidation", p2.ID)
		}
	}

	// DeleteProbe invalidates cache.
	if err := st.DeleteProbe(p2.ID); err != nil {
		t.Fatalf("DeleteProbe: %v", err)
	}
	afterDelete, err := st.ListProbes()
	if err != nil {
		t.Fatalf("ListProbes after delete: %v", err)
	}
	if st.ProbeListQueryCount() != beforeQueries+5 {
		t.Fatalf("expected DeleteProbe to invalidate cache, got query delta=%d", st.ProbeListQueryCount()-beforeQueries)
	}
	for _, p := range afterDelete {
		if p.ID == p2.ID {
			t.Fatalf("deleted probe %s still present after cache invalidation", p2.ID)
		}
	}
}

func TestApplyNodeHelloMatchesUpdateNodeHello(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	enrolled, _, err := st.EnrollNode(protocol.AgentHello{
		Name:      "hello-match-01",
		Group:     "prod",
		Tags:      []string{"asia"},
		OS:        "linux",
		Arch:      "amd64",
		CPUCores:  4,
		MemTotal:  8192,
		DiskTotal: 100000,
		IPv4:      "198.51.100.1",
		Version:   "v1.0.0",
	}, "198.51.100.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}

	hello := protocol.AgentHello{
		OS:        "linux",
		Arch:      "arm64",
		CPUCores:  16,
		MemTotal:  32768,
		DiskTotal: 500000,
		IPv4:      "",
		IPv6:      "2001:db8::99",
		ASN:       " AS13335 ",
		ISP:       " Cloudflare ",
		GeoCity:   " Tokyo ",
		GeoLat:    35.6762,
		GeoLon:    139.6503,
		Version:   " v2.1.0 ",
	}
	remoteIP := "203.0.113.42"
	now := time.Now().Unix()

	if err := st.UpdateNodeHello(enrolled.ID, hello, remoteIP); err != nil {
		t.Fatalf("UpdateNodeHello: %v", err)
	}
	persisted, err := st.GetNode(enrolled.ID)
	if err != nil || persisted == nil {
		t.Fatalf("GetNode: err=%v node=%+v", err, persisted)
	}

	applied := ApplyNodeHello(enrolled, hello, remoteIP, now)
	if applied.OS != persisted.OS ||
		applied.Arch != persisted.Arch ||
		applied.CPUCores != persisted.CPUCores ||
		applied.MemTotal != persisted.MemTotal ||
		applied.DiskTotal != persisted.DiskTotal ||
		applied.IPv4 != persisted.IPv4 ||
		applied.IPv6 != persisted.IPv6 ||
		applied.ASN != persisted.ASN ||
		applied.ISP != persisted.ISP ||
		applied.GeoCity != persisted.GeoCity ||
		applied.GeoLat != persisted.GeoLat ||
		applied.GeoLon != persisted.GeoLon ||
		applied.AgentVersion != persisted.AgentVersion {
		t.Fatalf("ApplyNodeHello mismatch:\n  applied:   %+v\n  persisted: %+v", applied, persisted)
	}
}

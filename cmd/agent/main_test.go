package main

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"beacon/internal/version"
)

func TestNormalizeArgs(t *testing.T) {
	in := []string{"./beacon-agent", "enroll", "--server", "https://obs.example.com", "--group", "prod"}
	want := []string{"./beacon-agent", "--server", "https://obs.example.com", "--group", "prod"}
	if got := normalizeArgs(in); !reflect.DeepEqual(got, want) {
		t.Fatalf("normalizeArgs() = %v, want %v", got, want)
	}

	ver := []string{"./beacon-agent", "version"}
	wantVer := []string{"./beacon-agent", "-version"}
	if got := normalizeArgs(ver); !reflect.DeepEqual(got, wantVer) {
		t.Fatalf("normalizeArgs(version) = %v, want %v", got, wantVer)
	}

	direct := []string{"./beacon-agent", "-server", "http://localhost:8080"}
	if got := normalizeArgs(direct); !reflect.DeepEqual(got, direct) {
		t.Fatalf("normalizeArgs(direct) = %v, want %v", got, direct)
	}
}

func TestToAgentWSURL(t *testing.T) {
	u, err := toAgentWSURL("https://beacon.example.com/")
	if err != nil || u != "wss://beacon.example.com/ws/agent" {
		t.Fatalf("got (%q, %v), want wss://beacon.example.com/ws/agent", u, err)
	}
	u2, err := toAgentWSURL("http://127.0.0.1:8080")
	if err != nil || u2 != "ws://127.0.0.1:8080/ws/agent" {
		t.Fatalf("got (%q, %v), want ws://127.0.0.1:8080/ws/agent", u2, err)
	}
}

func TestSplitCSV(t *testing.T) {
	got := splitCSV(" eth0, ens* , , docker0 ")
	want := []string{"eth0", "ens*", "docker0"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("splitCSV() = %v, want %v", got, want)
	}
	if empty := splitCSV(" , "); len(empty) != 0 {
		t.Fatalf("splitCSV empty = %v, want empty", empty)
	}
}

func TestVersionString(t *testing.T) {
	origV, origC, origB := version.Version, version.Commit, version.BuildDate
	t.Cleanup(func() {
		version.Version, version.Commit, version.BuildDate = origV, origC, origB
	})
	version.Version = "v1.2.0"
	version.Commit = "abc1234"
	version.BuildDate = "2026-12-07T00:00:00Z"

	got := versionString()
	want := "beacon-agent v1.2.0 (commit abc1234, built 2026-12-07T00:00:00Z)"
	if got != want {
		t.Fatalf("versionString() = %q, want %q", got, want)
	}
}

func TestSaveAndLoadState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "agent.json")
	want := savedState{NodeID: "node-1", NodeToken: "tok-secret"}
	saveState(path, want)

	got := loadState(path)
	if got != want {
		t.Fatalf("loadState() = %+v, want %+v", got, want)
	}
	if !strings.HasSuffix(defaultStatePath(), ".beacon-agent.json") {
		t.Fatalf("unexpected defaultStatePath: %q", defaultStatePath())
	}
}

func TestResolveCollectorsDir(t *testing.T) {
	if got := resolveCollectorsDir("/custom/dir", "/var/lib/beacon/state.json"); got != "/custom/dir" {
		t.Fatalf("explicit dir = %q, want /custom/dir", got)
	}
	wantFromState := filepath.Join("/var/lib/beacon", "collectors.d")
	if got := resolveCollectorsDir("", "/var/lib/beacon/state.json"); got != wantFromState {
		t.Fatalf("from state = %q, want %q", got, wantFromState)
	}
	if got := resolveCollectorsDir("", ".beacon-agent.json"); got != "/etc/beacon/collectors.d" {
		t.Fatalf("relative state fallback = %q, want /etc/beacon/collectors.d", got)
	}
	if got := resolveCollectorsDir("", ""); got != "/etc/beacon/collectors.d" {
		t.Fatalf("empty fallback = %q, want /etc/beacon/collectors.d", got)
	}
}

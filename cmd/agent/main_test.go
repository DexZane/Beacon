package main

import (
	"reflect"
	"testing"
)

func TestNormalizeArgs(t *testing.T) {
	in := []string{"./beacon-agent", "enroll", "--server", "https://obs.example.com", "--group", "prod"}
	want := []string{"./beacon-agent", "--server", "https://obs.example.com", "--group", "prod"}
	if got := normalizeArgs(in); !reflect.DeepEqual(got, want) {
		t.Fatalf("normalizeArgs() = %v, want %v", got, want)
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
}

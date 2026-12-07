package version

import (
	"strings"
	"testing"
)

func TestString(t *testing.T) {
	got := String("beacon-server")
	if !strings.HasPrefix(got, "beacon-server ") || !strings.Contains(got, "commit ") || !strings.Contains(got, "built ") {
		t.Fatalf("unexpected version string: %q", got)
	}
}

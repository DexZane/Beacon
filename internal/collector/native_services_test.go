package collector

import (
	"context"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"reflect"
	"runtime"
	"sync/atomic"
	"testing"
)

func TestParseDockerContainersJSON(t *testing.T) {
	raw := []byte(`[
		{"Names": ["/nginx-proxy"], "State": "running"},
		{"Names": ["/redis-cache"], "State": "exited"},
		{"Names": ["/beacon-server"], "State": "running"}
	]`)
	m := parseDockerContainersJSON(raw)
	if m == nil {
		t.Fatalf("expected parsed metrics")
	}
	if m["docker.containers_running"].Value != 2 || m["docker.containers_total"].Value != 3 {
		t.Fatalf("unexpected container counts: %+v", m)
	}
	if m["docker.c.nginx-proxy"].Value != 1 || m["docker.c.redis-cache"].Value != 0 {
		t.Fatalf("unexpected per-container states: %+v", m)
	}
}

func TestValidateServiceNameAndThermalParse(t *testing.T) {
	if !isValidServiceName("nginx") || !isValidServiceName("beacon-server.service") || !isValidServiceName("php8.2-fpm") {
		t.Fatalf("expected valid service names")
	}
	if isValidServiceName("nginx;id") || isValidServiceName("../etc") || isValidServiceName("") {
		t.Fatalf("expected invalid service names to be rejected")
	}
	if v, ok := parseThermalRaw("54320\n"); !ok || v != 54.3 {
		t.Fatalf("expected 54.3C, got (%v, %v)", v, ok)
	}
	if _, ok := parseThermalRaw("-100"); ok {
		t.Fatalf("expected negative invalid raw to fail")
	}
}

func TestCollectNativeExtBatchesSystemctlAndHandlesNonZeroExit(t *testing.T) {
	origResolve := resolveServiceManagerFn
	origRun := runServiceCmdFn
	t.Cleanup(func() {
		resolveServiceManagerFn = origResolve
		runServiceCmdFn = origRun
	})

	resolveServiceManagerFn = func() (string, string) {
		return "systemd", "/usr/bin/systemctl"
	}

	var calls atomic.Int32
	var gotArgs []string
	runServiceCmdFn = func(_ context.Context, bin string, args ...string) ([]byte, error) {
		if bin != "/usr/bin/systemctl" {
			t.Errorf("unexpected bin %q", bin)
		}
		calls.Add(1)
		gotArgs = append([]string(nil), args...)
		// systemctl is-active exits non-zero (code 3) when any unit is inactive/failed,
		// while still printing one status line per unit in input order.
		return []byte("active\ninactive\nfailed\nactive\n"), errors.New("exit status 3")
	}

	got := CollectNativeExt(context.Background(), NativeOptions{
		Services: []string{"nginx", "bad;cmd", "redis", "worker", "postgres"},
	})
	if calls.Load() != 1 {
		t.Fatalf("expected 1 batched systemctl call, got %d", calls.Load())
	}
	wantArgs := []string{"is-active", "nginx", "redis", "worker", "postgres"}
	if !reflect.DeepEqual(gotArgs, wantArgs) {
		t.Fatalf("systemctl args = %v, want %v", gotArgs, wantArgs)
	}
	if len(got) != 4 {
		t.Fatalf("len(got) = %d, want 4: %+v", len(got), got)
	}
	if got["service.nginx"].Value != 1 || got["service.redis"].Value != 0 || got["service.worker"].Value != 0 || got["service.postgres"].Value != 1 {
		t.Fatalf("unexpected service states: %+v", got)
	}
}

func TestCollectDockerMetricsReusesHTTPClient(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix domain socket test skipped on windows")
	}

	sockPath := filepath.Join(t.TempDir(), "docker.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	var reqCount atomic.Int32
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reqCount.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"Names":["/web"],"State":"running"},{"Names":["/db"],"State":"exited"}]`))
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() {
		closeDockerHTTPClientIdle(sockPath)
		_ = srv.Close()
	})

	c1 := getDockerHTTPClient(sockPath)
	c2 := getDockerHTTPClient(sockPath)
	if c1 != c2 {
		t.Fatalf("expected persistent http.Client reuse for %s", sockPath)
	}

	for i := 0; i < 2; i++ {
		m := CollectNativeExt(context.Background(), NativeOptions{
			EnableDocker: true,
			DockerSocket: sockPath,
		})
		if m["docker.containers_running"].Value != 1 || m["docker.containers_total"].Value != 2 {
			t.Fatalf("iteration %d: unexpected docker metrics: %+v", i, m)
		}
	}
	if reqCount.Load() != 2 {
		t.Fatalf("expected 2 docker HTTP requests, got %d", reqCount.Load())
	}
}

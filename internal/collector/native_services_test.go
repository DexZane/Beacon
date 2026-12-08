package collector

import "testing"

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

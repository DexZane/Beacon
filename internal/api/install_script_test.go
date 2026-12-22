package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"

	"beacon/internal/protocol"
)

func TestPosixShellQuote(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"default", "'default'"},
		{"http://[::1]:8080", "'http://[::1]:8080'"},
		{"a'b", `'a'\''b'`},
		{"';id;'", `''\'';id;'\'''`},
	}
	for _, tc := range cases {
		if got := posixShellQuote(tc.in); got != tc.want {
			t.Fatalf("posixShellQuote(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestHandleInstallScript_RejectsInvalidAndMetacharacters(t *testing.T) {
	srv, _, sessTok := newTestHardeningServer(t)
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	cases := []struct {
		name string
		host string
		body string
	}{
		{
			name: "malformed json",
			host: "127.0.0.1:8080",
			body: `{"server_url":`,
		},
		{
			name: "combined shell injection payload",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080;echo_srv_marker","group":"prod;echo_grp_marker","tags":["a$(echo_tag_marker)"],"services":["nginx;echo_svc_marker"]}`,
		},
		{
			name: "server_url semicolon injection",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080;id"}`,
		},
		{
			name: "server_url disallowed scheme",
			host: "127.0.0.1:8080",
			body: `{"server_url":"file:///etc/passwd"}`,
		},
		{
			name: "server_url userinfo rejected",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://user:pass@127.0.0.1:8080"}`,
		},
		{
			name: "server_url query rejected",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080?a=1"}`,
		},
		{
			name: "server_url fragment rejected",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080#frag"}`,
		},
		{
			name: "server_url whitespace rejected",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080 /tmp"}`,
		},
		{
			name: "server_url path metacharacter rejected",
			host: "127.0.0.1:8080",
			body: `{"server_url":"http://127.0.0.1:8080/$(id)"}`,
		},
		{
			name: "host header injection when server_url omitted",
			host: "127.0.0.1:8080;echo_host_marker",
			body: `{}`,
		},
		{
			name: "empty host header when server_url omitted",
			host: "",
			body: `{}`,
		},
		{
			name: "group shell metacharacters",
			host: "127.0.0.1:8080",
			body: `{"group":"prod;echo_grp_marker"}`,
		},
		{
			name: "group whitespace",
			host: "127.0.0.1:8080",
			body: `{"group":"prod us"}`,
		},
		{
			name: "group quote",
			host: "127.0.0.1:8080",
			body: `{"group":"prod'evil"}`,
		},
		{
			name: "tag command substitution",
			host: "127.0.0.1:8080",
			body: `{"tags":["a$(echo_tag_marker)"]}`,
		},
		{
			name: "tag backtick injection",
			host: "127.0.0.1:8080",
			body: "{\"tags\":[\"a`id`\"]}",
		},
		{
			name: "tag comma smuggling",
			host: "127.0.0.1:8080",
			body: `{"tags":["a,b"]}`,
		},
		{
			name: "service semicolon injection",
			host: "127.0.0.1:8080",
			body: `{"services":["nginx;echo_svc_marker"]}`,
		},
		{
			name: "service whitespace",
			host: "127.0.0.1:8080",
			body: `{"services":["nginx status"]}`,
		},
		{
			name: "group exceeds max length",
			host: "127.0.0.1:8080",
			body: `{"group":"` + strings.Repeat("a", maxInstallIdentLen+1) + `"}`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/install-script", strings.NewReader(tc.body))
			req.Host = tc.host
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Beacon-Request", "1")
			req.Header.Set(csrfHeaderName, csrfTok)
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400, got %d body=%s", rec.Code, rec.Body.String())
			}
			var env struct {
				OK    bool `json:"ok"`
				Error struct {
					Code protocol.ErrorCode `json:"code"`
				} `json:"error"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
				t.Fatalf("unmarshal error response: %v body=%s", err, rec.Body.String())
			}
			if env.OK || env.Error.Code != protocol.ErrInvalidArgument {
				t.Fatalf("expected ErrInvalidArgument, got ok=%v code=%q body=%s", env.OK, env.Error.Code, rec.Body.String())
			}
		})
	}
}

func TestHandleInstallScript_ValidInputsAndPosixQuoting(t *testing.T) {
	srv, _, sessTok := newTestHardeningServer(t)
	handler := srv.Handler()
	csrfTok := fetchTestCSRFToken(t, handler, sessTok)

	cases := []struct {
		name     string
		host     string
		body     string
		wantURL  string
		wantGrp  string
		wantTags string
		wantSvcs string
		docker   bool
		thermal  bool
	}{
		{
			name:     "standard valid params with services and flags",
			host:     "beacon.local",
			body:     `{"server_url":"https://beacon.example.com:8443/","group":"prod-us","tags":["edge:01","node_a"],"docker":true,"services":["docker.service","nginx@main"],"thermal":true}`,
			wantURL:  "https://beacon.example.com:8443",
			wantGrp:  "prod-us",
			wantTags: "edge:01,node_a",
			wantSvcs: "docker.service,nginx@main",
			docker:   true,
			thermal:  true,
		},
		{
			name:    "ipv6 literal server_url with port",
			host:    "beacon.local",
			body:    `{"server_url":"http://[::1]:8080","group":"香港"}`,
			wantURL: "http://[::1]:8080",
			wantGrp: "香港",
		},
		{
			name:    "omitted server_url falls back to sanitized Host",
			host:    "[::1]:8080",
			body:    `{}`,
			wantURL: "http://[::1]:8080",
			wantGrp: "default",
		},
		{
			name:    "empty body uses defaults",
			host:    "127.0.0.1:9090",
			body:    "",
			wantURL: "http://127.0.0.1:9090",
			wantGrp: "default",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/nodes/install-script", strings.NewReader(tc.body))
			req.Host = tc.host
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Beacon-Request", "1")
			req.Header.Set(csrfHeaderName, csrfTok)
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: sessTok})
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
			}
			var env struct {
				OK   bool `json:"ok"`
				Data struct {
					Command     string `json:"command"`
					EnrollToken string `json:"enroll_token"`
				} `json:"data"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil || !env.OK {
				t.Fatalf("unexpected response: %s", rec.Body.String())
			}

			wantPrefix := "curl -fsSL " + posixShellQuote(tc.wantURL+"/install.sh") +
				" | sh -s -- agent --server " + posixShellQuote(tc.wantURL) +
				" --token " + posixShellQuote(env.Data.EnrollToken) +
				" --group " + posixShellQuote(tc.wantGrp)
			if !strings.HasPrefix(env.Data.Command, wantPrefix) {
				t.Fatalf("command mismatch:\ngot:  %s\nwant prefix: %s", env.Data.Command, wantPrefix)
			}
			if tc.wantTags != "" && !strings.Contains(env.Data.Command, " --tags "+posixShellQuote(tc.wantTags)) {
				t.Fatalf("expected quoted tags in command: %s", env.Data.Command)
			}
			if tc.wantSvcs != "" && !strings.Contains(env.Data.Command, " --services "+posixShellQuote(tc.wantSvcs)) {
				t.Fatalf("expected quoted services in command: %s", env.Data.Command)
			}
			if tc.docker && !strings.Contains(env.Data.Command, " --docker") {
				t.Fatalf("expected --docker in command: %s", env.Data.Command)
			}
			if tc.thermal && !strings.Contains(env.Data.Command, " --thermal") {
				t.Fatalf("expected --thermal in command: %s", env.Data.Command)
			}

			// Verify POSIX /bin/sh parses the quoted arguments after "sh -s --" cleanly.
			if shPath, err := exec.LookPath("sh"); err == nil {
				parts := strings.SplitN(env.Data.Command, " | sh -s -- ", 2)
				if len(parts) != 2 {
					t.Fatalf("unexpected pipeline format: %s", env.Data.Command)
				}
				out, err := exec.Command(shPath, "-c", `printf '%s\n' `+parts[1]).Output()
				if err != nil {
					t.Fatalf("sh parse failed: %v", err)
				}
				lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
				if len(lines) < 7 || lines[0] != "agent" || lines[1] != "--server" || lines[2] != tc.wantURL || lines[3] != "--token" || lines[4] != env.Data.EnrollToken || lines[5] != "--group" || lines[6] != tc.wantGrp {
					t.Fatalf("POSIX sh parsed unexpected args: %#v", lines)
				}
			}
		})
	}
}

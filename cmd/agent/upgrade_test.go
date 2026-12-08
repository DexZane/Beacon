package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"beacon/internal/collector"
	"beacon/internal/protocol"
	"beacon/internal/version"
)

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestUpgraderSHA256SuccessAndMismatch(t *testing.T) {
	newBin := []byte("#!/bin/sh\necho new-agent-v1.2.0\n")
	origBin := []byte("#!/bin/sh\necho old-agent-v1.0.0\n")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(newBin)
	}))
	defer srv.Close()

	exePath := filepath.Join(t.TempDir(), "beacon-agent")
	if err := os.WriteFile(exePath, origBin, 0o755); err != nil {
		t.Fatalf("write orig binary: %v", err)
	}

	u := &Upgrader{
		HTTPClient:        srv.Client(),
		ExecutablePath:    func() (string, error) { return exePath, nil },
		AllowInsecureHTTP: true,
	}

	// Mismatch must fail and preserve original binary.
	err := u.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:    "agent.upgrade",
		Version: "v1.2.0",
		URL:     srv.URL + "/beacon-agent",
		SHA256:  strings.Repeat("0", 64),
	})
	if err == nil || !strings.Contains(err.Error(), "sha256 mismatch") {
		t.Fatalf("expected sha256 mismatch error, got %v", err)
	}
	got, _ := os.ReadFile(exePath)
	if !bytes.Equal(got, origBin) {
		t.Fatalf("original binary was modified on checksum mismatch")
	}

	// Matching SHA256 must atomically replace binary.
	err = u.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:    "agent.upgrade",
		Version: "v1.2.0",
		URL:     srv.URL + "/beacon-agent",
		SHA256:  sha256Hex(newBin),
	})
	if err != nil {
		t.Fatalf("Apply() failed: %v", err)
	}
	got, _ = os.ReadFile(exePath)
	if !bytes.Equal(got, newBin) {
		t.Fatalf("binary content mismatch after upgrade")
	}
}

func TestUpgraderEd25519Verification(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}
	payload := []byte("signed-agent-binary-bytes")
	sig := ed25519.Sign(priv, payload)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	exePath := filepath.Join(t.TempDir(), "beacon-agent")
	_ = os.WriteFile(exePath, []byte("old"), 0o755)

	// Signature provided without configured public key -> reject.
	noKeyUpgrader := &Upgrader{
		HTTPClient:        srv.Client(),
		ExecutablePath:    func() (string, error) { return exePath, nil },
		AllowInsecureHTTP: true,
	}
	if err := noKeyUpgrader.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:      "agent.upgrade",
		Version:   "v1.2.0",
		URL:       srv.URL,
		SHA256:    sha256Hex(payload),
		Signature: hex.EncodeToString(sig),
	}); err == nil {
		t.Fatalf("expected error when signature provided without public key")
	}

	// Public key configured but signature missing -> reject.
	signedUpgrader := &Upgrader{
		HTTPClient:        srv.Client(),
		PublicKey:         base64.StdEncoding.EncodeToString(pub),
		ExecutablePath:    func() (string, error) { return exePath, nil },
		AllowInsecureHTTP: true,
	}
	if err := signedUpgrader.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:    "agent.upgrade",
		Version: "v1.2.0",
		URL:     srv.URL,
		SHA256:  sha256Hex(payload),
	}); err == nil {
		t.Fatalf("expected error when public key configured but signature missing")
	}

	// Tampered signature -> reject.
	badSig := append([]byte(nil), sig...)
	badSig[0] ^= 0xff
	if err := signedUpgrader.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:      "agent.upgrade",
		Version:   "v1.2.0",
		URL:       srv.URL,
		SHA256:    sha256Hex(payload),
		Signature: hex.EncodeToString(badSig),
	}); err == nil || !strings.Contains(err.Error(), "signature verification failed") {
		t.Fatalf("expected signature verification failure, got %v", err)
	}

	// Valid signature (base64 pubkey + hex sig) -> succeed.
	if err := signedUpgrader.Apply(context.Background(), protocol.AgentUpgradeMessage{
		Type:      "agent.upgrade",
		Version:   "v1.2.0",
		URL:       srv.URL,
		SHA256:    sha256Hex(payload),
		Signature: hex.EncodeToString(sig),
	}); err != nil {
		t.Fatalf("expected signed upgrade to succeed, got %v", err)
	}
	got, _ := os.ReadFile(exePath)
	if !bytes.Equal(got, payload) {
		t.Fatalf("upgraded binary mismatch")
	}
}

func TestRunSessionHelloAndUpgrade(t *testing.T) {
	origVersion := version.Version
	version.Version = "v1.1.0-test"
	t.Cleanup(func() { version.Version = origVersion })

	newBin := []byte("upgraded-binary-v1.2.0")
	binSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(newBin)
	}))
	defer binSrv.Close()

	exePath := filepath.Join(t.TempDir(), "beacon-agent")
	_ = os.WriteFile(exePath, []byte("old-binary"), 0o755)
	statePath := filepath.Join(t.TempDir(), "state.json")

	var gotHello protocol.AgentHello
	var gotTelemetry protocol.TelemetryReport

	wsUpgrader := websocket.Upgrader{}
	wsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := wsUpgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		if err := conn.ReadJSON(&gotHello); err != nil {
			return
		}
		_ = conn.WriteJSON(protocol.AgentWelcome{
			Type:      "agent.welcome",
			NodeID:    "node-test-1",
			NodeToken: "tok-test-1",
		})
		if err := conn.ReadJSON(&gotTelemetry); err != nil {
			return
		}
		_ = conn.WriteJSON(protocol.AgentUpgradeMessage{
			Type:    "agent.upgrade",
			Version: "v1.2.0",
			URL:     binSrv.URL + "/agent",
			SHA256:  sha256Hex(newBin),
		})
		// Keep connection open until agent closes it.
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}))
	defer wsSrv.Close()

	wsURL, err := toAgentWSURL(wsSrv.URL)
	if err != nil {
		t.Fatalf("toAgentWSURL: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	err = runSession(ctx, collector.New(), sessionConfig{
		WSURL:       wsURL,
		EnrollToken: "enroll-123",
		Name:        "test-host",
		Group:       "prod",
		Tags:        []string{"edge"},
		Region:      "US",
		StatePath:   statePath,
		DetectIP:    true,
		IPDetector: func(context.Context) collector.PublicIPResult {
			return collector.PublicIPResult{IPv4: "203.0.113.10", IPv6: "2001:db8::10"}
		},
		Upgrader: &Upgrader{
			HTTPClient:        binSrv.Client(),
			ExecutablePath:    func() (string, error) { return exePath, nil },
			AllowInsecureHTTP: true,
		},
	})
	if !errors.Is(err, errUpgradeRestart) {
		t.Fatalf("runSession() = %v, want errUpgradeRestart", err)
	}
	if gotHello.Version != "v1.1.0-test" {
		t.Fatalf("AgentHello.Version = %q, want v1.1.0-test", gotHello.Version)
	}
	if gotHello.IPv4 != "203.0.113.10" || gotHello.IPv6 != "2001:db8::10" {
		t.Fatalf("AgentHello IPs = (%q, %q), want (203.0.113.10, 2001:db8::10)", gotHello.IPv4, gotHello.IPv6)
	}
	if gotTelemetry.Type != "telemetry.report" {
		t.Fatalf("expected telemetry.report, got %q", gotTelemetry.Type)
	}
	replaced, _ := os.ReadFile(exePath)
	if !bytes.Equal(replaced, newBin) {
		t.Fatalf("expected executable to be atomically replaced")
	}
}

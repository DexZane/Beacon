package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/version"
)

// UpgradePublicKey may be set at build time via -ldflags (hex or base64 Ed25519 public key).
var UpgradePublicKey = ""

var errUpgradeRestart = errors.New("agent upgraded, exiting for restart")

const defaultMaxUpgradeBytes int64 = 200 << 20 // 200 MiB

// Upgrader downloads, verifies, and atomically replaces the agent executable.
type Upgrader struct {
	HTTPClient        *http.Client
	PublicKey         string
	ExecutablePath    func() (string, error)
	MaxBytes          int64
	AllowInsecureHTTP bool
}

func defaultExecutablePath() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		return resolved, nil
	}
	return exe, nil
}

// Apply executes an agent.upgrade command: downloads the target binary,
// verifies its SHA256 checksum (and Ed25519 signature when provided or required),
// and atomically replaces the current executable on disk.
func (u *Upgrader) Apply(ctx context.Context, msg protocol.AgentUpgradeMessage) error {
	targetURL := strings.TrimSpace(msg.URL)
	parsed, err := url.Parse(targetURL)
	if err != nil || parsed.Host == "" {
		return fmt.Errorf("invalid upgrade url: %q", msg.URL)
	}
	if parsed.Scheme != "https" && !(u.AllowInsecureHTTP && parsed.Scheme == "http") {
		return fmt.Errorf("upgrade url must use https: %q", msg.URL)
	}

	expectedSHAHex := strings.ToLower(strings.TrimSpace(msg.SHA256))
	expectedSHA, err := hex.DecodeString(expectedSHAHex)
	if err != nil || len(expectedSHA) != sha256.Size {
		return fmt.Errorf("invalid upgrade sha256 checksum")
	}

	pubKeyStr := strings.TrimSpace(u.PublicKey)
	sigStr := strings.TrimSpace(msg.Signature)
	var (
		pubKey ed25519.PublicKey
		sig    []byte
	)
	if sigStr != "" && pubKeyStr == "" {
		return errors.New("upgrade signature provided but no Ed25519 public key configured")
	}
	if pubKeyStr != "" {
		pubKey, err = decodeEd25519Key(pubKeyStr, ed25519.PublicKeySize)
		if err != nil {
			return fmt.Errorf("invalid Ed25519 public key: %w", err)
		}
		if sigStr == "" {
			return errors.New("upgrade requires Ed25519 signature when public key is configured")
		}
		sig, err = decodeEd25519Key(sigStr, ed25519.SignatureSize)
		if err != nil {
			return fmt.Errorf("invalid Ed25519 signature: %w", err)
		}
	}

	execPathFn := u.ExecutablePath
	if execPathFn == nil {
		execPathFn = defaultExecutablePath
	}
	execPath, err := execPathFn()
	if err != nil {
		return fmt.Errorf("resolve executable path: %w", err)
	}

	client := u.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 2 * time.Minute}
	}
	maxBytes := u.MaxBytes
	if maxBytes <= 0 {
		maxBytes = defaultMaxUpgradeBytes
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fmt.Errorf("build upgrade request: %w", err)
	}
	req.Header.Set("User-Agent", "beacon-agent/"+version.Version)

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("download upgrade binary: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download upgrade binary: unexpected status %d", resp.StatusCode)
	}

	dir := filepath.Dir(execPath)
	tmpFile, err := os.CreateTemp(dir, ".beacon-agent-upgrade-*")
	if err != nil {
		return fmt.Errorf("create temp file in %s: %w", dir, err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	limited := io.LimitReader(resp.Body, maxBytes+1)
	written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), limited)
	closeErr := tmpFile.Close()
	if copyErr != nil {
		return fmt.Errorf("write upgrade binary: %w", copyErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close temp binary: %w", closeErr)
	}
	if written == 0 {
		return errors.New("downloaded upgrade binary is empty")
	}
	if written > maxBytes {
		return fmt.Errorf("downloaded upgrade binary exceeds limit (%d bytes)", maxBytes)
	}

	actualSHA := hasher.Sum(nil)
	if subtle.ConstantTimeCompare(actualSHA, expectedSHA) != 1 {
		return fmt.Errorf("sha256 mismatch: got %x, want %s", actualSHA, expectedSHAHex)
	}

	if len(pubKey) == ed25519.PublicKeySize {
		payload, err := os.ReadFile(tmpPath)
		if err != nil {
			return fmt.Errorf("read downloaded binary for signature check: %w", err)
		}
		if !ed25519.Verify(pubKey, payload, sig) {
			return errors.New("Ed25519 signature verification failed")
		}
	}

	mode := os.FileMode(0o755)
	if info, err := os.Stat(execPath); err == nil {
		mode = info.Mode().Perm()
		if runtime.GOOS != "windows" && mode&0o111 == 0 {
			mode |= 0o755
		}
	}
	if err := os.Chmod(tmpPath, mode); err != nil {
		return fmt.Errorf("chmod upgrade binary: %w", err)
	}

	if err := replaceExecutable(tmpPath, execPath); err != nil {
		return fmt.Errorf("replace executable: %w", err)
	}
	cleanupTmp = false
	return nil
}

func replaceExecutable(tmpPath, execPath string) error {
	if runtime.GOOS == "windows" {
		backupPath := execPath + ".old"
		_ = os.Remove(backupPath)
		if err := os.Rename(execPath, backupPath); err != nil {
			return err
		}
		if err := os.Rename(tmpPath, execPath); err != nil {
			_ = os.Rename(backupPath, execPath)
			return err
		}
		return nil
	}
	return os.Rename(tmpPath, execPath)
}

func decodeEd25519Key(raw string, expectedLen int) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if b, err := hex.DecodeString(s); err == nil && len(b) == expectedLen {
		return b, nil
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding,
		base64.RawStdEncoding,
		base64.URLEncoding,
		base64.RawURLEncoding,
	} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == expectedLen {
			return b, nil
		}
	}
	return nil, fmt.Errorf("expected %d-byte hex or base64 value", expectedLen)
}

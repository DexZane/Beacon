package backup

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestUploadWebDAV(t *testing.T) {
	var gotMethod, gotPath, gotUser, gotPass string
	var gotContentLength int64
	var gotBody []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotContentLength = r.ContentLength
		gotUser, gotPass, _ = r.BasicAuth()
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()

	cfg := protocol.RemoteBackupConfig{
		Enabled:  true,
		Provider: "webdav",
		Endpoint: srv.URL + "/dav",
		Prefix:   "beacon",
		Username: "alice",
		Secret:   "s3cr3t",
	}
	payload := []byte("sqlite-backup-bytes")
	err := uploadWithClient(context.Background(), srv.Client(), cfg, "beacon-core-20260101-000000.db", bytes.NewReader(payload), int64(len(payload)), time.Now())
	if err != nil {
		t.Fatalf("uploadWebDAV failed: %v", err)
	}
	if gotMethod != http.MethodPut || gotPath != "/dav/beacon/beacon-core-20260101-000000.db" {
		t.Fatalf("unexpected request: %s %s", gotMethod, gotPath)
	}
	if gotContentLength != int64(len(payload)) {
		t.Fatalf("unexpected ContentLength: got %d, want %d", gotContentLength, len(payload))
	}
	if gotUser != "alice" || gotPass != "s3cr3t" || string(gotBody) != string(payload) {
		t.Fatalf("unexpected auth/body: user=%q pass=%q body=%q", gotUser, gotPass, string(gotBody))
	}
}

func TestUploadS3SigV4(t *testing.T) {
	var gotAuth, gotPath, gotDate, gotHash string
	var gotContentLength int64
	var gotBody []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotDate = r.Header.Get("X-Amz-Date")
		gotHash = r.Header.Get("X-Amz-Content-Sha256")
		gotContentLength = r.ContentLength
		gotPath = r.URL.Path
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	cfg := protocol.RemoteBackupConfig{
		Enabled:  true,
		Provider: "s3",
		Endpoint: srv.URL,
		Bucket:   "my-backups",
		Region:   "auto",
		Prefix:   "beacon",
		Username: "AKIAEXAMPLE",
		Secret:   "SECRETKEYEXAMPLE",
	}
	payload := []byte("r2-backup-data")
	fixedTime := time.Date(2026, 4, 15, 12, 0, 0, 0, time.UTC)
	err := uploadWithClient(context.Background(), srv.Client(), cfg, "snap.db", bytes.NewReader(payload), int64(len(payload)), fixedTime)
	if err != nil {
		t.Fatalf("uploadS3 failed: %v", err)
	}
	if gotPath != "/my-backups/beacon/snap.db" {
		t.Fatalf("unexpected S3 path: %s", gotPath)
	}
	if gotContentLength != int64(len(payload)) {
		t.Fatalf("unexpected ContentLength: got %d, want %d", gotContentLength, len(payload))
	}
	if gotDate != "20260415T120000Z" || gotHash != sha256Hex(payload) {
		t.Fatalf("unexpected amz headers: date=%q hash=%q", gotDate, gotHash)
	}
	if !strings.HasPrefix(gotAuth, "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20260415/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=") {
		t.Fatalf("unexpected Authorization header: %s", gotAuth)
	}
	if string(gotBody) != string(payload) {
		t.Fatalf("body mismatch: %q", string(gotBody))
	}
}

func TestUploadStreamingFromFileWebDAVAndS3(t *testing.T) {
	// Write a multi-chunk payload (~256 KiB) to disk and stream it via *os.File.
	payload := bytes.Repeat([]byte("beacon-streaming-backup-chunk-0123456789abcdef\n"), 5500)
	filePath := filepath.Join(t.TempDir(), "beacon-core-20261227-000000.db")
	if err := os.WriteFile(filePath, payload, 0o600); err != nil {
		t.Fatalf("write temp backup file: %v", err)
	}
	wantHash := sha256Hex(payload)

	t.Run("WebDAV", func(t *testing.T) {
		var gotCL int64
		var gotBody []byte
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotCL = r.ContentLength
			gotBody, _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusCreated)
		}))
		defer srv.Close()

		f, err := os.Open(filePath)
		if err != nil {
			t.Fatalf("open file: %v", err)
		}
		defer f.Close()

		cfg := protocol.RemoteBackupConfig{
			Enabled:  true,
			Provider: "webdav",
			Endpoint: srv.URL + "/dav",
			Prefix:   "snapshots",
		}
		// Pass size=-1 to also exercise Seek-based size detection.
		if err := uploadWithClient(context.Background(), srv.Client(), cfg, filepath.Base(filePath), f, -1, time.Now()); err != nil {
			t.Fatalf("streaming WebDAV upload failed: %v", err)
		}
		if gotCL != int64(len(payload)) {
			t.Fatalf("WebDAV Content-Length = %d, want %d", gotCL, len(payload))
		}
		if !bytes.Equal(gotBody, payload) {
			t.Fatalf("WebDAV streamed body mismatch: got %d bytes, want %d bytes", len(gotBody), len(payload))
		}
		// Verify file descriptor was not closed by http.Client.
		if _, err := f.Stat(); err != nil {
			t.Fatalf("expected caller file handle to remain open after uploadWithClient: %v", err)
		}
	})

	t.Run("S3", func(t *testing.T) {
		var gotCL int64
		var gotHash, gotAuth string
		var gotBody []byte
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotCL = r.ContentLength
			gotHash = r.Header.Get("X-Amz-Content-Sha256")
			gotAuth = r.Header.Get("Authorization")
			gotBody, _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		f, err := os.Open(filePath)
		if err != nil {
			t.Fatalf("open file: %v", err)
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			t.Fatalf("stat file: %v", err)
		}

		cfg := protocol.RemoteBackupConfig{
			Enabled:  true,
			Provider: "s3",
			Endpoint: srv.URL,
			Bucket:   "backups",
			Region:   "us-east-1",
			Username: "AKIASTREAM",
			Secret:   "SECRETSTREAM",
		}
		fixedTime := time.Date(2026, 12, 27, 20, 0, 0, 0, time.UTC)
		if err := uploadWithClient(context.Background(), srv.Client(), cfg, filepath.Base(filePath), f, info.Size(), fixedTime); err != nil {
			t.Fatalf("streaming S3 upload failed: %v", err)
		}
		if gotCL != int64(len(payload)) {
			t.Fatalf("S3 Content-Length = %d, want %d", gotCL, len(payload))
		}
		if gotHash != wantHash {
			t.Fatalf("S3 X-Amz-Content-Sha256 = %q, want %q", gotHash, wantHash)
		}
		if !strings.HasPrefix(gotAuth, "AWS4-HMAC-SHA256 Credential=AKIASTREAM/20261227/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=") {
			t.Fatalf("unexpected S3 Authorization header: %s", gotAuth)
		}
		if !bytes.Equal(gotBody, payload) {
			t.Fatalf("S3 streamed body mismatch: got %d bytes, want %d bytes", len(gotBody), len(payload))
		}
	})
}

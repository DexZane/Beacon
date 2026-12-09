package backup

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestUploadWebDAV(t *testing.T) {
	var gotMethod, gotPath, gotUser, gotPass string
	var gotBody []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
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
	err := uploadWithClient(context.Background(), srv.Client(), cfg, "beacon-core-20260101-000000.db", payload, time.Now())
	if err != nil {
		t.Fatalf("uploadWebDAV failed: %v", err)
	}
	if gotMethod != http.MethodPut || gotPath != "/dav/beacon/beacon-core-20260101-000000.db" {
		t.Fatalf("unexpected request: %s %s", gotMethod, gotPath)
	}
	if gotUser != "alice" || gotPass != "s3cr3t" || string(gotBody) != string(payload) {
		t.Fatalf("unexpected auth/body: user=%q pass=%q body=%q", gotUser, gotPass, string(gotBody))
	}
}

func TestUploadS3SigV4(t *testing.T) {
	var gotAuth, gotPath, gotDate, gotHash string
	var gotBody []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotDate = r.Header.Get("X-Amz-Date")
		gotHash = r.Header.Get("X-Amz-Content-Sha256")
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
	err := uploadWithClient(context.Background(), srv.Client(), cfg, "snap.db", payload, fixedTime)
	if err != nil {
		t.Fatalf("uploadS3 failed: %v", err)
	}
	if gotPath != "/my-backups/beacon/snap.db" {
		t.Fatalf("unexpected S3 path: %s", gotPath)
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

package backup

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
)

// Upload uploads an in-memory backup payload to the configured WebDAV or S3-compatible endpoint.
func Upload(ctx context.Context, cfg protocol.RemoteBackupConfig, filename string, data []byte) error {
	return UploadReader(ctx, cfg, filename, bytes.NewReader(data), int64(len(data)))
}

// UploadFile streams a local backup file from disk to the configured WebDAV or S3-compatible endpoint
// without buffering the entire file in memory.
func UploadFile(ctx context.Context, cfg protocol.RemoteBackupConfig, filename, localPath string) error {
	f, err := os.Open(localPath)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	return UploadReader(ctx, cfg, filename, f, info.Size())
}

// UploadReader streams a seekable backup payload to the configured WebDAV or S3-compatible endpoint.
// If size < 0, the payload length is determined via Seek.
func UploadReader(ctx context.Context, cfg protocol.RemoteBackupConfig, filename string, body io.ReadSeeker, size int64) error {
	return uploadWithClient(ctx, netutil.NewSafeHTTPClient(45*time.Second), cfg, filename, body, size, time.Now().UTC())
}

func uploadWithClient(ctx context.Context, client *http.Client, cfg protocol.RemoteBackupConfig, filename string, body io.ReadSeeker, size int64, now time.Time) error {
	if body == nil {
		return fmt.Errorf("backup payload reader is required")
	}
	endpoint := strings.TrimSpace(cfg.Endpoint)
	if endpoint == "" {
		return fmt.Errorf("remote backup endpoint is required")
	}
	u, err := url.Parse(endpoint)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("invalid remote backup endpoint URL")
	}
	filename = path.Base(strings.TrimSpace(filename))
	if filename == "" || filename == "." || filename == "/" {
		return fmt.Errorf("invalid backup filename")
	}
	if size < 0 {
		endPos, err := body.Seek(0, io.SeekEnd)
		if err != nil {
			return fmt.Errorf("determine backup size: %w", err)
		}
		size = endPos
	}

	switch strings.ToLower(strings.TrimSpace(cfg.Provider)) {
	case "s3":
		return uploadS3(ctx, client, cfg, filename, body, size, now)
	default:
		return uploadWebDAV(ctx, client, cfg, filename, body, size)
	}
}

func requestBodyForStream(body io.ReadSeeker, size int64) io.Reader {
	if size == 0 {
		return http.NoBody
	}
	return io.NopCloser(io.LimitReader(body, size))
}

func uploadWebDAV(ctx context.Context, client *http.Client, cfg protocol.RemoteBackupConfig, filename string, body io.ReadSeeker, size int64) error {
	base := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	prefix := strings.Trim(strings.TrimSpace(cfg.Prefix), "/")
	targetURL := base + "/" + filename
	if prefix != "" {
		targetURL = base + "/" + prefix + "/" + filename
	}

	if _, err := body.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("seek backup body: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, targetURL, requestBodyForStream(body, size))
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", "application/octet-stream")
	if cfg.Username != "" || cfg.Secret != "" {
		req.SetBasicAuth(cfg.Username, cfg.Secret)
	}

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("webdav PUT failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

// uploadS3 implements pure-stdlib AWS Signature Version 4 PUT Object (path-style, compatible with R2/B2/MinIO/AWS S3).
func uploadS3(ctx context.Context, client *http.Client, cfg protocol.RemoteBackupConfig, filename string, body io.ReadSeeker, size int64, now time.Time) error {
	bucket := strings.Trim(strings.TrimSpace(cfg.Bucket), "/")
	if bucket == "" {
		return fmt.Errorf("s3 bucket is required")
	}
	accessKey := strings.TrimSpace(cfg.Username)
	secretKey := strings.TrimSpace(cfg.Secret)
	if accessKey == "" || secretKey == "" {
		return fmt.Errorf("s3 access key and secret key are required")
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "auto"
	}

	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/"))
	if err != nil {
		return err
	}
	prefix := strings.Trim(strings.TrimSpace(cfg.Prefix), "/")
	objectKey := filename
	if prefix != "" {
		objectKey = prefix + "/" + filename
	}
	basePath := strings.TrimRight(u.Path, "/")
	canonicalURI := basePath + "/" + encodeS3Path(bucket+"/"+objectKey)
	if !strings.HasPrefix(canonicalURI, "/") {
		canonicalURI = "/" + canonicalURI
	}

	if _, err := body.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("seek backup body for hashing: %w", err)
	}
	hasher := sha256.New()
	if _, err := io.CopyN(hasher, body, size); err != nil {
		return fmt.Errorf("hash backup body: %w", err)
	}
	payloadHash := hex.EncodeToString(hasher.Sum(nil))
	if _, err := body.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("rewind backup body: %w", err)
	}

	targetURL := u.Scheme + "://" + u.Host + canonicalURI
	amzDate := now.UTC().Format("20060102T150405Z")
	dateStamp := now.UTC().Format("20060102")

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, targetURL, requestBodyForStream(body, size))
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Host", u.Host)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	req.Header.Set("X-Amz-Date", amzDate)

	canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n", u.Host, payloadHash, amzDate)
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	canonicalRequest := strings.Join([]string{
		http.MethodPut,
		canonicalURI,
		"",
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	}, "\n")

	credentialScope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		sha256Hex([]byte(canonicalRequest)),
	}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+secretKey), dateStamp)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	authHeader := fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		accessKey, credentialScope, signedHeaders, signature,
	)
	req.Header.Set("Authorization", authHeader)

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("s3 PUT failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}

func encodeS3Path(p string) string {
	parts := strings.Split(p, "/")
	for i, seg := range parts {
		parts[i] = url.PathEscape(seg)
	}
	return strings.Join(parts, "/")
}

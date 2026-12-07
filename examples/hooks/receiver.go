package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

const maxBodyBytes = 1 << 20 // 1 MiB

type hookEnvelope struct {
	ID        string          `json:"id"`
	Event     string          `json:"event"`
	Timestamp int64           `json:"timestamp"`
	Data      json.RawMessage `json:"data"`
}

func verifySignature(secret string, body []byte, header string) bool {
	if secret == "" {
		return true
	}
	if !strings.HasPrefix(header, "sha256=") {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	expected := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(header))
}

func main() {
	addr := flag.String("addr", ":9090", "HTTP listen address")
	secret := flag.String("secret", os.Getenv("BEACON_HOOK_SECRET"), "HMAC-SHA256 shared secret (or set BEACON_HOOK_SECRET)")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("/hook", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes))
		if err != nil {
			http.Error(w, "failed to read body", http.StatusBadRequest)
			return
		}

		sig := r.Header.Get("X-Beacon-Signature")
		if !verifySignature(*secret, body, sig) {
			log.Printf("rejected delivery=%s event=%s: invalid signature",
				r.Header.Get("X-Beacon-Delivery"),
				r.Header.Get("X-Beacon-Event"),
			)
			http.Error(w, "invalid signature", http.StatusUnauthorized)
			return
		}

		var env hookEnvelope
		if err := json.Unmarshal(body, &env); err != nil {
			http.Error(w, "invalid json payload", http.StatusBadRequest)
			return
		}

		sigStatus := "unsigned"
		if *secret != "" {
			sigStatus = "signature verified"
		}
		log.Printf("[%s] delivery=%s event=%s ts=%s data=%s",
			sigStatus,
			env.ID,
			env.Event,
			time.Unix(env.Timestamp, 0).UTC().Format(time.RFC3339),
			string(env.Data),
		)

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintln(w, `{"ok":true}`)
	})

	srv := &http.Server{
		Addr:              *addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("Beacon hook receiver listening on %s (endpoint: POST /hook, secret configured: %v)", *addr, *secret != "")
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

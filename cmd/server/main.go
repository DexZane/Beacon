package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"beacon/internal/api"
	"beacon/internal/hub"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	webui "beacon/web"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	dataDir := flag.String("data", "./data", "SQLite data directory")
	webDir := flag.String("web", "", "Optional external SPA directory override (defaults to embedded web/dist)")
	flag.Parse()

	coreStore, err := core.Open(filepath.Join(*dataDir, "core.db"))
	if err != nil {
		log.Fatalf("open core.db: %v", err)
	}
	defer coreStore.Close()

	tsStore, err := ts.Open(filepath.Join(*dataDir, "ts.db"))
	if err != nil {
		log.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	h := hub.New(coreStore, tsStore)
	defer h.Close()

	srv := api.NewServer(coreStore, tsStore, h, *webDir, webui.DistFS())
	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		webSource := "embedded:web/dist"
		if *webDir != "" {
			webSource = *webDir
		}
		log.Printf("Beacon control plane listening on %s (data=%s, web=%s)", *addr, *dataDir, webSource)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	log.Println("Shutting down Beacon control plane...")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
}

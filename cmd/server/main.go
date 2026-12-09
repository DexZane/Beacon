package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"beacon/internal/api"
	"beacon/internal/hub"
	"beacon/internal/netutil"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
	"beacon/internal/version"
	webui "beacon/web"
)

func runBackup(args []string) error {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	dataDir := fs.String("data", "./data", "SQLite data directory")
	outPath := fs.String("out", "", "Destination SQLite backup file path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(*outPath) == "" {
		return fmt.Errorf("-out flag is required (e.g. beacon-server backup -out backup.db)")
	}
	coreStore, err := core.Open(filepath.Join(*dataDir, "core.db"))
	if err != nil {
		return fmt.Errorf("open core.db: %w", err)
	}
	defer coreStore.Close()
	if err := coreStore.Backup(*outPath); err != nil {
		return fmt.Errorf("backup core.db: %w", err)
	}
	fmt.Printf("Backed up core.db to %s\n", *outPath)
	return nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "backup" {
		if err := runBackup(os.Args[2:]); err != nil {
			log.Fatalf("backup failed: %v", err)
		}
		return
	}

	addr := flag.String("addr", ":8080", "HTTP listen address")
	dataDir := flag.String("data", "./data", "SQLite data directory")
	webDir := flag.String("web", "", "Optional external SPA directory override (defaults to embedded web/dist)")
	trustedProxies := flag.String("trusted-proxies", "", "Comma-separated trusted reverse proxy CIDRs or IPs (e.g. 127.0.0.1/32,10.0.0.0/8)")
	allowPrivateWebhooks := flag.Bool("allow-private-webhooks", false, "Allow outbound alert webhooks and event hooks to target private/loopback IPs")
	showVersion := flag.Bool("version", false, "Print version information and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(version.String("beacon-server"))
		return
	}
	if *allowPrivateWebhooks {
		netutil.SetAllowPrivateWebhooks(true)
	}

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
	defer srv.Close()

	restartCh := make(chan string, 1)
	srv.SetUpgradeRestartHandler(func(execPath string) {
		select {
		case restartCh <- execPath:
		default:
		}
	})

	if strings.TrimSpace(*trustedProxies) != "" {
		if err := srv.SetTrustedProxies(strings.Split(*trustedProxies, ",")); err != nil {
			log.Fatalf("invalid -trusted-proxies: %v", err)
		}
	}

	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		webSource := "embedded:web/dist"
		if *webDir != "" {
			webSource = *webDir
		}
		log.Printf("Beacon control plane %s listening on %s (data=%s, web=%s)", version.Version, *addr, *dataDir, webSource)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case <-sigCh:
		log.Println("Shutting down Beacon control plane...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	case execPath := <-restartCh:
		log.Printf("Restarting Beacon control plane with upgraded binary: %s", execPath)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = httpSrv.Shutdown(ctx)
		cancel()
		srv.Close()
		h.Close()
		_ = tsStore.Close()
		_ = coreStore.Close()
		if err := syscall.Exec(execPath, os.Args, os.Environ()); err != nil {
			log.Printf("in-place exec failed (%v), exiting for service manager restart", err)
			os.Exit(0)
		}
	}
}

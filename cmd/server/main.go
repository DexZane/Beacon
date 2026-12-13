package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	"beacon/internal/api"
	"beacon/internal/collector"
	"beacon/internal/demo"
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
	allowDevCORS := flag.Bool("allow-dev-cors", false, "Allow cross-port localhost/127.0.0.1 Origin/WebSocket requests for local Vite dev server")
	requireStepUp := flag.Bool("require-step-up", false, "Require Step-Up re-authentication (password/TOTP) before high-risk operations")
	geoipMMDB := flag.String("geoip-mmdb", "", "Optional path to local MaxMind GeoLite2-City.mmdb (or env BEACON_GEOIP_MMDB)")
	demoFlag := flag.Bool("demo", false, "Start in read-only Demo sandbox mode with simulated global fleet")
	lowMemory := flag.Bool("low-memory", false, "Enable low-memory SQLite cache/connection preset (or env BEACON_LOW_MEMORY=1)")
	memLimit := flag.String("mem-limit", "", "Optional soft Go memory limit e.g. 192MiB, 512MiB (or env BEACON_MEM_LIMIT)")
	logLevel := flag.String("log-level", "info", "Log level: debug, info, warn, error (or env BEACON_LOG_LEVEL)")
	logFormat := flag.String("log-format", "text", "Log format: text or json (or env BEACON_LOG_FORMAT)")
	showVersion := flag.Bool("version", false, "Print version information and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(version.String("beacon-server"))
		return
	}
	configureLogger(*logLevel, *logFormat)
	if *allowPrivateWebhooks {
		netutil.SetAllowPrivateWebhooks(true)
	}
	limitSpec := strings.TrimSpace(*memLimit)
	if limitSpec == "" {
		limitSpec = strings.TrimSpace(os.Getenv("BEACON_MEM_LIMIT"))
	}
	if limitSpec != "" {
		if bytesLimit, err := parseMemLimit(limitSpec); err != nil {
			slog.Warn("invalid mem-limit ignored", "value", limitSpec, "err", err)
		} else {
			debug.SetMemoryLimit(bytesLimit)
			slog.Info("configured Go soft memory limit", "limit", limitSpec, "bytes", bytesLimit)
		}
	}

	isDemo := *demoFlag || strings.TrimSpace(os.Getenv("BEACON_DEMO")) == "1"
	isLowMemory := *lowMemory || strings.TrimSpace(os.Getenv("BEACON_LOW_MEMORY")) == "1"
	effectiveDataDir := *dataDir
	if isDemo {
		tmpDir, err := os.MkdirTemp("", "beacon-demo-*")
		if err != nil {
			log.Fatalf("create demo temp dir: %v", err)
		}
		defer os.RemoveAll(tmpDir)
		effectiveDataDir = tmpDir
	}

	mmdbPath := strings.TrimSpace(*geoipMMDB)
	if mmdbPath == "" {
		mmdbPath = strings.TrimSpace(os.Getenv("BEACON_GEOIP_MMDB"))
	}
	if mmdbPath == "" && !isDemo {
		defaultPath := filepath.Join(effectiveDataDir, "GeoLite2-City.mmdb")
		if _, statErr := os.Stat(defaultPath); statErr == nil {
			mmdbPath = defaultPath
		}
	}
	if mmdbPath != "" {
		if err := collector.ConfigureGeoIPMMDB(mmdbPath); err != nil {
			log.Printf("warning: failed to load GeoIP MMDB %s: %v (falling back to IP.SB)", mmdbPath, err)
		} else {
			log.Printf("Loaded local MaxMind GeoIP MMDB: %s", mmdbPath)
		}
	}

	coreStore, err := core.OpenWithOptions(filepath.Join(effectiveDataDir, "core.db"), core.Options{LowMemory: isLowMemory})
	if err != nil {
		log.Fatalf("open core.db: %v", err)
	}
	defer coreStore.Close()

	tsStore, err := ts.OpenWithOptions(filepath.Join(effectiveDataDir, "ts.db"), ts.Options{LowMemory: isLowMemory})
	if err != nil {
		log.Fatalf("open ts.db: %v", err)
	}
	defer tsStore.Close()

	h := hub.New(coreStore, tsStore)
	defer h.Close()

	demoCtx, demoCancel := context.WithCancel(context.Background())
	defer demoCancel()
	if isDemo {
		demoIDs, err := demo.Seed(coreStore, tsStore, h)
		if err != nil {
			log.Fatalf("seed demo data: %v", err)
		}
		go demo.StartSimulator(demoCtx, h, demoIDs)
		log.Printf("Beacon Demo sandbox enabled with %d simulated global nodes (read-only)", len(demoIDs))
	}

	srv := api.NewServer(coreStore, tsStore, h, *webDir, webui.DistFS())
	defer srv.Close()
	if isDemo {
		srv.SetDemoMode(true)
	}
	if *allowDevCORS || strings.TrimSpace(os.Getenv("BEACON_ALLOW_DEV_CORS")) == "1" {
		srv.SetAllowDevCORS(true)
	}
	if *requireStepUp || strings.TrimSpace(os.Getenv("BEACON_REQUIRE_STEP_UP")) == "1" {
		srv.SetRequireStepUp(true)
	}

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

func configureLogger(levelFlag, formatFlag string) {
	lvlRaw := strings.TrimSpace(levelFlag)
	if env := strings.TrimSpace(os.Getenv("BEACON_LOG_LEVEL")); env != "" && lvlRaw == "info" {
		lvlRaw = env
	}
	var level slog.Level
	switch strings.ToLower(lvlRaw) {
	case "debug":
		level = slog.LevelDebug
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		level = slog.LevelInfo
	}
	fmtRaw := strings.TrimSpace(formatFlag)
	if env := strings.TrimSpace(os.Getenv("BEACON_LOG_FORMAT")); env != "" && fmtRaw == "text" {
		fmtRaw = env
	}
	opts := &slog.HandlerOptions{Level: level}
	var h slog.Handler
	if strings.EqualFold(fmtRaw, "json") {
		h = slog.NewJSONHandler(os.Stderr, opts)
	} else {
		h = slog.NewTextHandler(os.Stderr, opts)
	}
	slog.SetDefault(slog.New(h))
}

func parseMemLimit(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, fmt.Errorf("empty memory limit")
	}
	upper := strings.ToUpper(s)
	var mult int64 = 1
	switch {
	case strings.HasSuffix(upper, "GIB"):
		mult = 1 << 30
		s = s[:len(s)-3]
	case strings.HasSuffix(upper, "GB") || strings.HasSuffix(upper, "G"):
		mult = 1_000_000_000
		if strings.HasSuffix(upper, "GB") {
			s = s[:len(s)-2]
		} else {
			s = s[:len(s)-1]
		}
	case strings.HasSuffix(upper, "MIB"):
		mult = 1 << 20
		s = s[:len(s)-3]
	case strings.HasSuffix(upper, "MB") || strings.HasSuffix(upper, "M"):
		mult = 1_000_000
		if strings.HasSuffix(upper, "MB") {
			s = s[:len(s)-2]
		} else {
			s = s[:len(s)-1]
		}
	case strings.HasSuffix(upper, "KIB"):
		mult = 1 << 10
		s = s[:len(s)-3]
	case strings.HasSuffix(upper, "B"):
		s = s[:len(s)-1]
	}
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid memory limit %q", raw)
	}
	return n * mult, nil
}


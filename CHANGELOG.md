# Changelog

All notable changes to **Beacon** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.4.3] - 2026-12-12

### Desktop & Mobile Startup Performance Optimization
- **30% Smaller Initial JS Entry**: Moved `MotionConfig` into lazy-loaded `ConsoleLayout`, lazy-loaded `TransitionPanel`, and pinned `vite/preload-helper` to `vendor-react` in `web/vite.config.ts`, completely removing `vendor-motion` (`165.6 KB` / `57.8 KB` gzip) from the initial entry bundle (`558.4 KB → 392.7 KB` raw).
- **Parallelized First-Paint Waterfall**: Started `fetchBootstrap()`, `loadPublicData()`, and route-aware chunk prefetching (`MinimalPublicView` / `ConsoleLayout` + `OverviewView`) concurrently at startup, and moved admin auxiliary fetches (`loadAdminData()`) to non-blocking background execution.
- **Instant Repeat Opens (`beacon-shell-v6`)**: Upgraded `web/public/sw.js` to serve content-hashed Vite `/assets/*` (JS, CSS, `AlloVariable.woff2`) and static icons Cache-First while keeping HTML navigation Network-First with offline fallback.
- **Mobile Paint Acceleration**: Reduced rainbow card `backdrop-filter` blur radius on narrow mobile viewports (`<= 767px`) from `22px` to `10px` to improve scroll and paint smoothness on mobile Safari.

## [4.4.2] - 2026-12-12

### LiquidGlass Rounded Rainbow Border Fix
- **Eliminated Sharp Corners on LiquidGlass Containers**: Replaced `border-image` on `.apple-glass` (which ignored `border-radius` on floating pill navbars, rounded sidebars, mobile bottom docks, and chart tooltips) with a `mask-composite: exclude` pseudo-element rainbow ring that inherits `border-radius` cleanly without disrupting `sticky`/`fixed`/`absolute` positioning.
- **Unified Form Control Radii**: Smoothed `input`, `textarea`, and `select-trigger` corners to `12px` in LiquidGlass mode.

## [4.4.1] - 2026-12-12

### Neon Aurora Rainbow Release & Idempotent GoReleaser Publishing
- **High-Saturation Neon Aurora Rainbow Theme (`霓虹极光彩虹`)**: Ships the upgraded full-spectrum neon aurora backdrop, flowing rainbow card borders, rainbow header/modal/CTA/switch accents, and glowing metric progress bars across both Material 3 and LiquidGlass (Light & Dark).
- **Release Pipeline Hardening**: Enabled `mode: replace` and `replace_existing_artifacts: true` in `.goreleaser.yaml` so re-running or re-tagging a GitHub Release replaces existing binaries cleanly instead of failing on duplicate assets.

## [4.4.0] - 2026-12-12

### Rainbow Prism Theme Studio, LiquidGlass Rename, Rainbow Branding & Video Launch Splash
- **Neon Aurora Rainbow Palette & Streamlined 2-Palette System**: Added the high-saturation light/dark `rainbow` (霓虹极光彩虹) palette with 5-point aurora backdrop, flowing rainbow card border rings, rainbow header/modal highlights, neon rainbow CTA buttons/switches, and full-spectrum glowing metric progress bars across both Material 3 and LiquidGlass; removed the 3 legacy palettes (`jewel`, `cyber`, `aurora`) across frontend tokens and `PATCH /api/v1/settings` validation, and unified all user-facing display labels from `Apple 空间玻璃` / `Apple Liquid Glass` to `LiquidGlass` (while preserving internal `data-design="apple"` compatibility).
- **Split-View Theme Studio & Local Allo Variable Font**: Added a lazy-loaded `ThemeStudioModal` with live Plan-A node card preview, light/dark toggle, design-system & palette selectors, admin site-default palette saver (with legacy value normalization), and locally bundled `AlloVariable.woff2` (`allo-font`) featuring an interactive `ROND` (0–100) roundness slider alongside `Times New Roman`.
- **Borderless Rainbow Branding & Precision App Icons**: Upgraded `BeaconLogo.tsx`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, and `icon-512.png` to a 5-stop rainbow prism gradient (`#FF5E62 → #F59E0B → #10B981 → #0EA5E9 → #6366F1`) with exact miter-join geometry and zero corner seams.
- **PWA & Web Video Launch Splash with Concurrent Data Loading**: Added `PwaLaunchSplash.tsx`, borderless rainbow-logo `splash.mp4` / `splash-poster.jpg` (feathered 1:1 stage adapted for iPhone, iPad, and ultrawide desktop), zero-JS pre-mount splash shell in `index.html`, skip/keyboard controls, and automatic CSS fallback for iOS Low Power Mode & `prefers-reduced-motion`.
- **System Hardening & Service Worker Range Caching**: Implemented HTTP `206 Partial Content` byte-range slicing in `web/public/sw.js` (`beacon-shell-v5`) for reliable iOS Safari repeat video playback, set `Cache-Control: no-cache` for `sw.js` and `manifest.webmanifest` in `internal/api/server.go`, and removed external Google Fonts `<link>` tags from `index.html` to eliminate CSP violations.

## [4.3.0] - 2026-12-11

### 4-Palette Visual System, Public Dual-Density & Multi-Sort, Backhaul Fleet Matrix & Batch Ops
- **4 High-Contrast Multi-Hue Palettes & Visitor Default**: Rebuilt the semantic metric and accent palette tokens (`swiss`, `jewel`, `cyber`, `aurora`) across both Material 3 and Apple Liquid Glass themes with unified `text-metric-*` icons/bars, added `default_palette` to `SiteSettings` (`PATCH /api/v1/settings`) configurable in `BrandStyleCard`, and applied it automatically for visitors without a local override.
- **Public Dashboard Plan-A Dual-Column Cards, Dual-Density Toggle & Multi-Column Sort**: Redesigned public node cards into a symmetric two-column terminal layout (left: `CPU → RAM → Disk`, right: `Rate → Connections → Quota`, bottom: uptime bar), added a persisted `cards` / `compact` density switcher (`beacon_public_density`) with dense desktop tables and 2-line mobile rows, and upgraded public sorting to 6 modes (`default`, `cpu`, `ram`, `traffic`, `conns`, `uptime`) plus clickable compact table headers.
- **Three-Network Backhaul Redesign, Cache & Fleet Matrix**: Redesigned `NodeDiagPanel` three-network backhaul output into a stacked carrier-row layout with collapsible raw hop traces and cached summary/downgrade notices; enhanced `backhaulWatcher` with per-node latest result caching, manual `route` result recording, `GET /api/v1/nodes/backhaul` & `POST /api/v1/nodes/backhaul/refresh`, and added `BackhaulMatrixCard` (全机群三网回程总览矩阵) in `ProbesView`.
- **Fleet Batch Renewal, Reset Day & Exhaustion Sort**: Added batch `renew_cycle` renewal and `traffic_reset_day` updates (with live `hub.SyncTrafficResetDay` propagation) in `PATCH /api/v1/nodes/batch`, extracted `FleetBatchToolbar.tsx` from `FleetView.tsx`, and added「预计耗尽 (`exhaust`)」sorting powered by `computeTrafficForecast`.
- **Mobile Polish & Smoke Coverage**: Refined narrow-screen diagnostics and touch chart readouts in `NodeDiagPanel` and `AreaChart`, and extended `web/e2e/smoke.mjs` to assert all 4 palette tokens, `--metric-cpu`, and `Times New Roman`.

### v2.5.0 (Netns Active Connections, Netlink Collector, Conntrack Alerting & Typography)
- **Netns-Isolated Active TCP/UDP Monitoring**: Switched per-node connection counters to active connections (`TCP ESTABLISHED` & active `UDP` sessions) scoped strictly to the VPS/NAT container's own network namespace, exposed across public status cards, admin overview/fleet rows, node detail drawers, Prometheus metrics, and on-demand `conns` diagnostics.
- **Linux `NETLINK_SOCK_DIAG` & Adaptive Sampling Cache**: Added zero-dependency Linux `AF_NETLINK` (`NETLINK_SOCK_DIAG`) connection collector with automatic fallback to `/proc/self/net/{tcp,tcp6,udp,udp6}` and adaptive TTL throttling (`< 5000` sockets immediate, `5000-14999` 3s, `>= 15000` 5s) for high-concurrency NAT instances.
- **Conntrack & TIME_WAIT Alerting, Peak Rollup & Public Privacy**: Added `conntrack_pct` and `tcp_time_wait` alert metrics, Conntrack `>= 80%` warning badges on node cards/rows, `MAX` peak preservation for `tcp_conns`/`udp_conns` in 5m/1h TSDB rollups, `mask_conns_on_public` public privacy toggle across REST/WS/SSE, and sort-by-active-connections in public filter bars.
- **Typography**: Set Times New Roman (`"Times New Roman", Times`) as the primary font for English letters and numerals across both Material 3 and Apple themes while preserving CJK sans-serif fallbacks and `tabular-nums`.

### v2.4.0 (M12 — Passkey, Disaster Recovery, Digest, Backhaul Route, Batch Ops, World Map & Demo Sandbox)
- **Passkey (WebAuthn) Passwordless Login**: Added zero-dependency pure-Go WebAuthn ceremony & ES256/RS256 assertion verification (`internal/webauthn`), SQLite credential persistence, `/api/v1/auth/passkeys*` endpoints, `PasskeySecurityCard` in `SecurityView`, and one-click Passkey sign-in in `AdminLoginView`.
- **Backup Integrity Verification, Restore & Node Migration**: Added SQLite `PRAGMA integrity_check` validation, automatic pre-restore safety snapshot, one-click snapshot restore (`POST /api/v1/system/backups/{name}/restore`) and `.db` upload restore (`POST /api/v1/system/backup/restore`) with automatic restart polling, plus node hardware migration/merge (`POST /api/v1/nodes/{id}/migrate`) preserving metadata, billing, traffic ledger, and `ts.db` history.
- **Weekly / Monthly Digest Reports**: Added scheduled operational digest generator (`internal/alert/digest.go`) summarizing 7d/30d SLA, top traffic nodes, 30-day renewals, and monthly spend via configured alert channels, with `POST /api/v1/digest/send` manual test push and `DigestReportCard` in `SystemView`.
- **Three-Network Backhaul Route Detection**: Added `kind == "route"` diagnostic runner (`internal/diag/route.go`) targeting China Telecom / Unicom / Mobile with CN2 GIA, CN2 GT, 163, 9929, 4837, CMIN2, and CMI classification and visual grade badges in `NodeDiagPanel`.
- **Batch Controlled Ops**: Added concurrent allowlisted batch runner (`POST /api/v1/nodes/batch-ops`, max 8 concurrent workers) and `BatchOpsModal` in `FleetView`.
- **High-Precision Offline World Map**: Added lazy-loaded `WorldMapCard` in `OverviewView` built with `world-atlas` (Natural Earth 1:110m TopoJSON), `d3-geo` (Mercator projection), and `topojson-client`, featuring glowing beacon markers, city-level placement, hover status cards, and click-to-open node drawer.
- **Read-Only Demo Sandbox Mode**: Added `-demo` / `BEACON_DEMO=1` flag (`internal/demo/demo.go`) seeding 6 global simulated nodes with 3-second live telemetry, auto-authenticated read-only console access, `403` mutation guard, and frontend Demo sandbox banner.
- **E2E Build Smoke Test & CI**: Added `web/e2e/smoke.mjs` and wired frontend unit tests + smoke check into `.github/workflows/ci.yml`.

### v2.3.1 (Security Hardening)
- **SSRF Protection**: Added `internal/netutil/safeclient.go` blocking loopback, private, link-local/metadata, CGNAT, and multicast IPs on dial and redirects for alert webhooks and event hooks (opt-in override via `-allow-private-webhooks` / `BEACON_ALLOW_PRIVATE_WEBHOOKS=1`).
- **Encrypted Channel URLs**: Extended AES-256-GCM storage encryption (`internal/store/core/crypto.go`) to cover `WebhookURL` (protecting Bark/Feishu/DingTalk/WeCom/ServerChan embedded tokens).
- **Hardened Agent Upgrade & Remote Ops**: Enforced HTTPS + 64-char SHA-256 checksum on remote upgrades by default (`-allow-insecure-upgrade` opt-in), gated `service_restart` behind explicit `-allow-ops-restart`, and added `BEACON_ENROLL_TOKEN` environment variable support.
- **HTTP, WS & Public Surface Hardening**: Added global security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`), `Sec-Fetch-Site` CSRF guard, `X-Beacon-Request` header, `2 MiB` API body limit, WebSocket read limits, stricter `custom_css` filtering, anonymous alert message redaction, and `0700`/`0600` backup permissions with download auditing.

### v2.3.0 (M11 — Status Page SLA, Controlled Remote Ops, Auto-Backup & PWA)
- **Public Status Page SLA & Maintenance Announcements**: Added `GET /api/v1/nodes/uptime?days=30` aggregating 5-minute time-series buckets into 7d/30d uptime percentages and 30-day health bars (`PublicUptimeBar`), plus configurable maintenance/incident banners (`announcement`, `announcement_tone`) rendered on both Minimal and Spatial public views.
- **Controlled Remote Quick-Ops**: Added strict shell-free allowlisted operational runner (`internal/ops/ops.go`) supporting `uptime`, `df`, `free`, `top_procs`, `service_status`, `service_logs`, and `service_restart` over WebSocket (`ops.req`/`ops.res`), exposed via `POST /api/v1/nodes/{id}/ops` with full audit logging and `NodeOpsPanel` in `NodeDetailDrawer`.
- **Scheduled Local Auto-Backup & Snapshot Rotation**: Added background scheduled SQLite online backup with configurable interval and retention (`backup_enabled`, `backup_interval_hours`, `backup_retain_count`), snapshot listing/creation/download endpoints (`/api/v1/system/backups`), and UI controls in `BackupExportCard`.
- **Mobile & Installable PWA**: Added `manifest.webmanifest`, offline shell `sw.js`, and mobile viewport/web-app meta tags.

### v2.2.0 (M10 — Operational Closure & SSL Alerting)
- **One-Click Agent Upgrade UI**: Added `GET /api/v1/system/latest-release` (fetching latest GitHub Release assets and `checksums.txt` with 5-minute caching) and one-click/batch upgrade controls in `FleetView` and `NodeDetailDrawer` with automatic OS/Arch matching and SHA-256 verification.
- **Periodic SSL Certificate Monitoring & Alerting**: Attached cached TLS certificate expiry inspection to periodic HTTPS probes, exposed `cert_days_left` in probe series/matrix responses and `NodeDetailDrawer`, and added the built-in `cert_days` alert metric.
- **Installer & Enroll Generator Flags**: Extended `install.sh`, `POST /api/v1/nodes/install-script`, and `SystemView` to configure `--docker`, `--services`, and `--thermal` native collectors during agent enrollment.

### v2.1.0 (M9 — Billing Forecast, Diagnostics, CN Push & Native Services)
- **Traffic Exhaustion Forecast & Billing Overview**: Added cycle burn-rate and exhaustion prediction (`internal/traffic/forecast.go`, `web/src/utils/forecast.ts`), multi-currency monthly/yearly cost estimation, 30-day expiry reminders with one-click renewal (`BillingSummaryCard`), and per-node ledger forecast badges.
- **On-Demand Remote Diagnostics & SSL Check**: Added shell-free agent diagnostic runner (`internal/diag/diag.go`, `internal/probe/ssl.go`) for `dns`, `tcp`, `http`+SSL, and `traceroute` over WebSocket (`diag.req`/`diag.res`), `POST /api/v1/nodes/{id}/diag`, and `NodeDiagPanel`.
- **CN Push Templates, Auto Re-enroll & Backup/Export**: Added native templates for Bark, Feishu, DingTalk, WeCom, and ServerChan (`internal/alert/notifier_templates.go`), automatic `EnrollToken` fallback on stale `NodeToken`, `GET /api/v1/system/backup` online SQLite snapshot download, and `BackupExportCard` for JSON asset export/import.
- **Native Docker, System Services & Thermal Collector**: Added zero-dependency Docker Unix socket, `systemctl`/`rc-service`, and Linux thermal zone collectors (`internal/collector/native_services.go`) with `NodeServicesCard`.

### v2.0.0 (M7 — Extensible Ecosystem)
- **Brand & Style Customization (X1)**: Added `logo_url`, `primary_color`, and `custom_css` to `SiteSettings` (`PATCH /api/v1/settings`), scoped exclusively to public dashboard views without affecting `/admin`.
- **External Theme Packs (X2)**: Added static theme discovery under `<dataDir>/themes/<id>/theme.json` with path-traversal protection, `GET /api/v1/themes`, `/themes/{id}/*` asset serving, and `/` routing for active external themes while isolating `/admin*`, `/setup*`, `/api/*`, `/ws/*`, and `/install.sh`. Added `docs/THEMES.md` and the `examples/themes/terminal-green/` template.
- **Agent Custom Metrics (X3)**: Extended `LiveSnapshot` with `ext` (`map[string]ExtMetric`), added Agent `collectors.d/` scanning (`-collectors-dir`, `-collectors-interval`) for `*.json` textfiles and timeout-bounded executable scripts, enabled `ext:<key>` alert rules, and added `docs/COLLECTORS.md` with `examples/collectors/gpu_temp.sh` and `examples/collectors/sample_textfile.json`.
- **Event Hook Bus (X4)**: Added encrypted `event_hooks` and `hook_deliveries` persistence, async HMAC-SHA256 signed webhook delivery (`X-Beacon-Signature`, `X-Beacon-Event`, `X-Beacon-Delivery`) with up to 3 exponential-backoff attempts for `node.enroll`, `node.offline`, `alert.firing`, `alert.resolved`, `traffic.quota_exceeded`, and `hook.test`, management endpoints (`/api/v1/hooks`), `docs/HOOKS.md`, and `examples/hooks/receiver.go`.
- **Read-Only API Tokens (X5)**: Added scoped read-only Bearer tokens (`bcn_api_*`) supporting `nodes:read`, `metrics:read`, `probes:read`, and `events:read` with strict non-GET/HEAD rejection (`403`), one-time token issuance and revocation (`/api/v1/tokens`), audit logging, and `docs/API_TOKENS.md`.

### Planned for v1.2.0 (M6 — Feature Completeness & Observability)
- **Node & Rule Management**: Single-node asset editing (`PUT /api/v1/nodes/{id}`), probe task editing (`PUT /api/v1/probes/{id}`), alert rule editing with channel binding and optional `probe_task_id`, notification channel editing (preserving untouched secrets), multi-group/multi-tag selector with live preview, and `expire_days` expiry alerting.
- **Audit Logs**: Cursor pagination, actor/action/time filtering, and CSV export (`?format=csv`).
- **Observability**: Public dashboard group filter pills & search bar shared across Minimal and Spatial Glass views, multi-node comparison charts (2–6 nodes), per-NIC & per-mountpoint metrics breakdown, public IPv4/IPv6 reporting, and 5-minute rollup archiving for time-series data older than 7 days.
- **Agent Operations**: Agent version badge with outdated indicator and remote self-upgrade (`agent.upgrade`) with SHA256/Ed25519 verification.

### Planned for v1.1.0 (M5 — Engineering & Release Infrastructure)
- **CI/CD**: GitHub Actions CI workflow (`.github/workflows/ci.yml`) running frontend build, `go vet`, `go test -race -cover`, and cross-compile verification.
- **Release Pipeline**: GoReleaser (`.goreleaser.yaml`) + tag-triggered release workflow producing zero-CGO binaries for `linux`/`darwin`/`windows` × `amd64`/`arm64` with `internal/version` ldflags injection and SHA256 `checksums.txt`.
- **Deployment & Ops**: Multi-stage distroless `deploy/Dockerfile`, `deploy/docker-compose.yml`, systemd unit templates (`beacon-server.service`, `beacon-agent.service`), Nginx & Caddy HTTPS/WebSocket reverse proxy configs, `GET /install.sh` endpoint, and `beacon-server backup` SQLite online backup subcommand.
- **Governance & Frontend Structure**: MIT `LICENSE`, `CONTRIBUTING.md`, Issue/PR templates, `CHANGELOG.md`, and modularized `web/src/views/` frontend architecture.

### Planned for v1.0.1 (M4 — Correctness & Security Hardening)
- **Security**: `-trusted-proxies` CIDR allowlist for `clientIP()` and `isHTTPSRequest()`, AES-GCM encryption of notification channel secrets via `data/secret.key` (`0600`), 30-day sliding session TTL with hourly cleanup, bounded `loginRateLimiter` eviction, and session-bound `/ws/stream` disconnection on logout/password change.
- **Correctness**: SQL-level node timeline queries (`ListAlertEventsByNode`, `ListAuditLogsByTarget`), per-probe-task alert rules, accurate probe sync counts, and documented alert silence recovery semantics.
- **Performance & Tests**: 30-second batched traffic ledger & `last_seen_at` flushing with shutdown flush, in-memory node metadata and alert rule caches, single-request probe latency matrix (`GET /api/v1/probes/{id}/matrix`), and expanded unit test coverage for `internal/hub` and `internal/store/core`.

## [1.0.5] - 2026-12-07

### Added
- Inherit boot NIC cumulative traffic on initial node enrollment so existing host traffic is reflected immediately.

## [1.0.4] - 2026-12-07

### Fixed
- Override Tailwind v4 `--color-*` tokens in `.spatial-drawer` for consistent Spatial Glass drawer styling.

## [1.0.3] - 2026-12-07

### Added
- Per-node current billing period traffic usage calibration.

## [1.0.2] - 2026-12-07

### Changed
- Matched Spatial Glass theme in node detail drawer and added preset dropdowns for enroll CLI generation.

## [1.0.1] - 2026-12-07

### Added
- Per-VPS customization including billing price/currency/cycle, expiry date, auto-renew, traffic mode, and preset groups/tags.

## [1.0.0] - 2026-12-07

### Added
- **Initial Baseline**: Single-binary zero-CGO `beacon-server` (with embedded React SPA and pure-Go SQLite `core.db` + `ts.db`) and `beacon-agent`.
- **Public & Admin Dashboards**: Minimal and Spatial Glass public status views with automatic IP/billing redaction for unauthenticated visitors.
- **Monitoring & Probes**: Real-time WebSocket telemetry stream, monthly traffic quota ledger (5 billing modes), and declarative group/tag-matched ICMP/TCP/HTTP multi-point probes.
- **Alerting & Audit**: Threshold and offline alert rules with Webhook, Telegram, and SMTP email notifications, plus login rate limiting and audit logging.
- **POSIX Installer**: `install.sh` supporting Alpine Linux (OpenRC) and Debian/Ubuntu/CentOS (systemd).

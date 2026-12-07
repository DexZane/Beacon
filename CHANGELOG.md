# Changelog

All notable changes to **Beacon** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

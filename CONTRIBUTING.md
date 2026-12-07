# Contributing to Beacon

Thank you for your interest in contributing to **Beacon**! This document describes the development workflow, coding conventions, and pull request process.

## Architecture Overview

Beacon ships as two zero-CGO static binaries:

- `cmd/server` (`beacon-server`): Control plane HTTP/WebSocket server, SQLite (`core.db` + `ts.db`) storage, alert engine, and embedded React SPA (`web/dist`).
- `cmd/agent` (`beacon-agent`): Lightweight host metrics collector and multi-point probe runner (ICMP/TCP/HTTP).
- `web/`: React 19 + TypeScript + Vite + Tailwind CSS v4 frontend embedded via `web/embed.go`.

Design constraints to keep in mind:
- **Zero CGO**: All Go builds must succeed with `CGO_ENABLED=0` across `linux`, `darwin`, and `windows` (`amd64` / `arm64`).
- **Observability-only scope**: Beacon intentionally does not include a remote web terminal or arbitrary command execution on agents.

## Local Development Setup

### Prerequisites
- Go 1.26+ (matching `go.mod`)
- Node.js 20+ (22 LTS recommended) & npm

### Build & Run
```sh
# 1. Build frontend assets (required before Go embed)
cd web && npm ci && npm run build && cd ..

# 2. Run checks and tests
go vet ./...
go test -race -cover ./...

# 3. Build binaries
CGO_ENABLED=0 go build -o bin/beacon-server ./cmd/server
CGO_ENABLED=0 go build -o bin/beacon-agent ./cmd/agent
```

For frontend hot-reload during development:
```sh
# Terminal 1: run control plane
go run ./cmd/server -addr :8080 -data ./data

# Terminal 2: run Vite dev server
cd web && npm run dev
```

## Code Style & Conventions

- **Go**: Format with `gofmt`, pass `go vet ./...`, and keep unit tests race-free (`go test -race ./...`). Prefer standard library packages and pure-Go dependencies.
- **TypeScript / React**: Ensure `cd web && npm run build` (`tsc --noEmit && vite build`) passes cleanly with zero TypeScript errors.
- **Commits**: Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`).

## Submitting a Pull Request

1. Fork the repository and create a branch from `main`.
2. Keep changes focused on a single issue or feature.
3. Add or update unit tests for backend logic changes.
4. Verify locally:
   - `cd web && npm ci && npm run build`
   - `go vet ./...`
   - `go test -race -cover ./...`
5. Open a Pull Request using the PR template and link any related issues.

## Reporting Security Issues

Please do not open public issues for security vulnerabilities. Report them privately to the repository maintainer via GitHub Security Advisories.

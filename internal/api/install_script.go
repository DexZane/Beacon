package api

import (
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"beacon/internal/version"
)

const maxInstallIdentLen = 128

func posixShellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func sanitizeInstallHost(host string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return ""
	}
	for i := 0; i < len(host); i++ {
		c := host[i]
		ok := (c >= 'a' && c <= 'z') ||
			(c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') ||
			c == '.' || c == '-' || c == '_' || c == ':' || c == '[' || c == ']'
		if !ok {
			return ""
		}
	}
	return host
}

func validateInstallServerURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("server_url 不能为空")
	}
	if len(raw) > 512 {
		return "", fmt.Errorf("server_url 长度超出限制")
	}
	for _, r := range raw {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == '#' || r == '%' {
			return "", fmt.Errorf("server_url 包含非法字符")
		}
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("server_url 格式无效")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("server_url 仅支持 http 或 https 协议")
	}
	if u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" {
		return "", fmt.Errorf("server_url 不允许包含认证信息、查询参数或片段")
	}
	if u.Host == "" || sanitizeInstallHost(u.Host) != u.Host {
		return "", fmt.Errorf("server_url 主机名包含非法字符")
	}
	hostname := u.Hostname()
	if hostname == "" {
		return "", fmt.Errorf("server_url 缺少主机名")
	}
	if strings.HasPrefix(u.Host, "[") {
		if _, err := netip.ParseAddr(hostname); err != nil {
			return "", fmt.Errorf("server_url IPv6 地址格式无效")
		}
	}
	if port := u.Port(); port != "" {
		p, err := strconv.Atoi(port)
		if err != nil || p < 1 || p > 65535 {
			return "", fmt.Errorf("server_url 端口无效")
		}
	}
	cleanPath := strings.TrimRight(u.Path, "/")
	for i := 0; i < len(cleanPath); i++ {
		c := cleanPath[i]
		ok := (c >= 'a' && c <= 'z') ||
			(c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') ||
			c == '.' || c == '-' || c == '_' || c == '/'
		if !ok {
			return "", fmt.Errorf("server_url 路径包含非法字符")
		}
	}
	if strings.Contains(cleanPath, "..") {
		return "", fmt.Errorf("server_url 路径非法")
	}
	return u.Scheme + "://" + u.Host + cleanPath, nil
}

func isValidInstallIdent(val string) bool {
	if val == "" || len(val) > maxInstallIdentLen || !utf8.ValidString(val) {
		return false
	}
	for _, r := range val {
		ok := unicode.IsLetter(r) ||
			unicode.IsDigit(r) ||
			r == '.' || r == '_' || r == ':' || r == '@' || r == '-'
		if !ok {
			return false
		}
	}
	return true
}

func isValidInstallService(val string) bool {
	if val == "" || len(val) > maxInstallIdentLen {
		return false
	}
	for i := 0; i < len(val); i++ {
		c := val[i]
		ok := (c >= 'a' && c <= 'z') ||
			(c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') ||
			c == '.' || c == '_' || c == ':' || c == '@' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}

func (s *Server) handleServeInstallScript(w http.ResponseWriter, r *http.Request) {
	scheme := "http"
	if s.isHTTPSRequest(r) {
		scheme = "https"
	}
	defaultServer := ""
	if host := sanitizeInstallHost(r.Host); host != "" {
		defaultServer = fmt.Sprintf("%s://%s", scheme, host)
	}
	ver := sanitizeInstallHost(version.Version)
	if ver == "" || ver == "dev" {
		ver = "latest"
	}

	script := strings.ReplaceAll(installScriptTemplate, "__DEFAULT_SERVER__", defaultServer)
	script = strings.ReplaceAll(script, "__DEFAULT_VERSION__", ver)

	w.Header().Set("Content-Type", "text/x-shellscript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
}

const installScriptTemplate = `#!/bin/sh
set -eu

SERVER="__DEFAULT_SERVER__"
TOKEN=""
GROUP="default"
TAGS=""
NAME=""
REGION=""
VERSION="__DEFAULT_VERSION__"
REPO="DexZane/Beacon"
DOWNLOAD_URL=""
EXPECTED_SHA256=""
BIN_PATH="/usr/local/bin/beacon-agent"
DATA_DIR="/var/lib/beacon-agent"

usage() {
  cat <<EOF
Beacon Agent Installer
Usage:
  curl -fsSL <server>/install.sh | sh -s -- --server <url> --token <enroll_token> [options]

Options:
  --server <url>          Control plane URL (default: ${SERVER})
  --token <token>         Agent enrollment token (required)
  --group <name>          Node group (default: default)
  --tags <t1,t2>          Comma-separated node tags
  --name <name>           Node display name (defaults to hostname)
  --region <code >        Region code (e.g. JP, US, SG)
  --version <ver>         Release tag or "latest" (default: ${VERSION})
  --repo <owner/repo>     GitHub repo for releases (default: ${REPO})
  --download-url <url>    Direct binary download URL override
  --sha256 <hex>          Expected SHA256 checksum override
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    agent) shift ;;
    --server) SERVER="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --group) GROUP="$2"; shift 2 ;;
    --tags) TAGS="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --download-url) DOWNLOAD_URL="$2"; shift 2 ;;
    --sha256) EXPECTED_SHA256="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -z "$SERVER" ] || [ -z "$TOKEN" ]; then
  echo "Error: --server and --token are required." >&2
  usage
  exit 1
fi

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$OS" in
  linux|darwin) ;;
  *) echo "Unsupported OS: $OS" >&2; exit 1 ;;
esac

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH_RAW" >&2; exit 1 ;;
esac

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1"
  else
    echo "Error: curl or wget is required." >&2
    exit 1
  fi
}

calc_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo ""
  fi
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ASSET_NAME="beacon-agent-${OS}-${ARCH}"
if [ -z "$DOWNLOAD_URL" ]; then
  if [ "$VERSION" = "latest" ]; then
    BASE_URL="https://github.com/${REPO}/releases/latest/download"
  else
    BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  fi
  DOWNLOAD_URL="${BASE_URL}/${ASSET_NAME}"
  CHECKSUM_URL="${BASE_URL}/checksums.txt"
else
  CHECKSUM_URL=""
fi

echo "Downloading beacon-agent (${OS}/${ARCH})..."
fetch "$DOWNLOAD_URL" "${TMP_DIR}/beacon-agent"

if [ -z "$EXPECTED_SHA256" ] && [ -n "$CHECKSUM_URL" ]; then
  if fetch "$CHECKSUM_URL" "${TMP_DIR}/checksums.txt" 2>/dev/null; then
    EXPECTED_SHA256="$(awk -v f="$ASSET_NAME" '$2 == f || $2 == ("*" f) {print $1; exit}' "${TMP_DIR}/checksums.txt" || true)"
  fi
fi

if [ -n "$EXPECTED_SHA256" ]; then
  ACTUAL_SHA256="$(calc_sha256 "${TMP_DIR}/beacon-agent")"
  if [ -z "$ACTUAL_SHA256" ]; then
    echo "Warning: sha256sum/shasum not found; cannot verify checksum." >&2
  elif [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
    echo "Checksum mismatch: expected ${EXPECTED_SHA256}, got ${ACTUAL_SHA256}" >&2
    exit 1
  else
    echo "SHA256 checksum verified."
  fi
fi

mkdir -p "$(dirname "$BIN_PATH")" "$DATA_DIR"
chmod 0755 "${TMP_DIR}/beacon-agent"
mv -f "${TMP_DIR}/beacon-agent" "$BIN_PATH"

AGENT_ARGS="-server ${SERVER} -token ${TOKEN} -group ${GROUP} -state ${DATA_DIR}/agent.json"
[ -n "$TAGS" ] && AGENT_ARGS="${AGENT_ARGS} -tags ${TAGS}"
[ -n "$NAME" ] && AGENT_ARGS="${AGENT_ARGS} -name ${NAME}"
[ -n "$REGION" ] && AGENT_ARGS="${AGENT_ARGS} -region ${REGION}"

if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  cat >/etc/systemd/system/beacon-agent.service <<UNIT
[Unit]
Description=Beacon Observability Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${BIN_PATH} ${AGENT_ARGS}
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now beacon-agent.service
  echo "Beacon Agent installed and started via systemd."
elif command -v rc-service >/dev/null 2>&1 && [ -d /etc/init.d ]; then
  cat >/etc/init.d/beacon-agent <<RC
#!/sbin/openrc-run
name="beacon-agent"
command="${BIN_PATH}"
command_args="${AGENT_ARGS}"
command_background="yes"
pidfile="/run/beacon-agent.pid"
depend() {
  need net
}
RC
  chmod 0755 /etc/init.d/beacon-agent
  rc-update add beacon-agent default
  rc-service beacon-agent restart
  echo "Beacon Agent installed and started via OpenRC."
else
  echo "Binary installed at ${BIN_PATH}. Start manually with:"
  echo "  ${BIN_PATH} ${AGENT_ARGS}"
fi
`

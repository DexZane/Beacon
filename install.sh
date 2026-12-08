#!/bin/sh
# Beacon Installer (Pure POSIX sh — Alpine/OpenRC & Debian/Ubuntu/systemd)
# Usage:
#   sh install.sh server [--addr :8080] [--data /var/lib/beacon]
#   sh install.sh agent --server http://host:8080 --token <TOKEN> [--group prod] [--tags a,b] [--name host] [--region LOCAL]
#   sh install.sh uninstall [server|agent|all]
#
# Optional env vars:
#   BEACON_REPO=DexZane/Beacon      # GitHub owner/repo
#   BEACON_VERSION=latest           # Release tag (e.g. v0.1.0) or latest
#   GH_PROXY=https://gh-proxy.com/  # Optional GitHub download mirror prefix

set -eu

REPO="${BEACON_REPO:-DexZane/Beacon}"
VERSION="${BEACON_VERSION:-latest}"
PROXY="${GH_PROXY:-}"
BIN_DIR="/usr/local/bin"

log()  { printf '[beacon] %s\n' "$*"; }
warn() { printf '[beacon] WARN: %s\n' "$*" >&2; }
die()  { printf '[beacon] ERROR: %s\n' "$*" >&2; exit 1; }

need_root() {
  if [ "$(id -u)" -ne 0 ]; then
    die "请使用 root 权限运行安装脚本（例如在命令前加 sudo）"
  fi
}

detect_os() {
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$os" in
    linux) printf 'linux' ;;
    darwin) printf 'darwin' ;;
    *) die "暂不支持的操作系统: $os" ;;
  esac
}

detect_arch() {
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    armv7l|armv7) printf 'armv7' ;;
    *) die "暂不支持的 CPU 架构: $arch" ;;
  esac
}

detect_init() {
  if command -v rc-service >/dev/null 2>&1 && [ -d /etc/init.d ]; then
    printf 'openrc'
  elif command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    printf 'systemd'
  else
    printf 'none'
  fi
}

ensure_tls_certs() {
  # Alpine 极简镜像可能未预装 ca-certificates，会导致 wget/curl HTTPS 校验失败
  if [ -f /etc/alpine-release ] && [ ! -f /etc/ssl/certs/ca-certificates.crt ]; then
    if command -v apk >/dev/null 2>&1; then
      log "检测到 Alpine 缺少根证书，正在安装 ca-certificates..."
      apk add --no-cache ca-certificates >/dev/null 2>&1 || warn "安装 ca-certificates 失败，继续尝试下载"
    fi
  fi
}

download_file() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    die "未找到 curl 或 wget，请先安装其一（Alpine: apk add curl）"
  fi
}

release_base_url() {
  if [ "$VERSION" = "latest" ]; then
    raw="https://github.com/${REPO}/releases/latest/download"
  else
    raw="https://github.com/${REPO}/releases/download/${VERSION}"
  fi
  if [ -n "$PROXY" ]; then
    case "$PROXY" in
      */) printf '%s%s' "$PROXY" "$raw" ;;
      *)  printf '%s/%s' "$PROXY" "$raw" ;;
    esac
  else
    printf '%s' "$raw"
  fi
}

verify_sha256() {
  file_path="$1"
  asset_name="$2"
  checksums_file="$3"

  if ! command -v sha256sum >/dev/null 2>&1; then
    warn "系统缺少 sha256sum，跳过完整性校验"
    return 0
  fi

  expected="$(awk -v name="$asset_name" '$2 == name { print $1; exit }' "$checksums_file")"
  if [ -z "$expected" ]; then
    warn "checksums.txt 中未找到 ${asset_name}，跳过校验"
    return 0
  fi

  actual="$(sha256sum "$file_path" | awk '{ print $1 }')"
  if [ "$expected" != "$actual" ]; then
    die "SHA-256 校验失败: ${asset_name} (expected ${expected}, got ${actual})"
  fi
  log "SHA-256 校验通过: ${asset_name}"
}

download_binary() {
  component="$1" # server | agent
  os="$(detect_os)"
  arch="$(detect_arch)"

  if [ "$component" = "server" ] && [ "$arch" = "armv7" ]; then
    die "控制面服务端暂未提供 armv7 预编译包，请使用 amd64/arm64"
  fi

  asset="beacon-${component}-${os}-${arch}"
  base="$(release_base_url)"
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT INT TERM

  ensure_tls_certs
  log "正在下载 ${asset} (${VERSION})..."
  download_file "${base}/${asset}" "${tmp_dir}/${asset}" || die "下载失败，请确认仓库 ${REPO} 已发布 Release ${VERSION}（或设置 GH_PROXY 加速）"

  if download_file "${base}/checksums.txt" "${tmp_dir}/checksums.txt" 2>/dev/null; then
    verify_sha256 "${tmp_dir}/${asset}" "$asset" "${tmp_dir}/checksums.txt"
  else
    warn "未获取到 checksums.txt，跳过校验"
  fi

  mkdir -p "$BIN_DIR"
  install_path="${BIN_DIR}/beacon-${component}"
  mv "${tmp_dir}/${asset}" "$install_path"
  chmod 0755 "$install_path"
  rm -rf "$tmp_dir"
  trap - EXIT INT TERM
  log "二进制已安装至 ${install_path}"
}

install_openrc_service() {
  svc="$1"
  bin="$2"
  args="$3"

  cat > "/etc/init.d/${svc}" <<EOF
#!/sbin/openrc-run

name="${svc}"
description="Beacon ${svc}"
command="${bin}"
command_args="${args}"
command_background="yes"
pidfile="/run/\${RC_SVCNAME}.pid"
output_log="/var/log/\${RC_SVCNAME}.log"
error_log="/var/log/\${RC_SVCNAME}.log"

depend() {
  need net
  after firewall
}
EOF
  chmod 0755 "/etc/init.d/${svc}"
  rc-update add "${svc}" default >/dev/null 2>&1 || true
  rc-service "${svc}" restart
  log "OpenRC 服务 ${svc} 已启动并设为开机自启"
  log "查看日志: tail -f /var/log/${svc}.log"
}

install_systemd_service() {
  svc="$1"
  bin="$2"
  args="$3"

  cat > "/etc/systemd/system/${svc}.service" <<EOF
[Unit]
Description=Beacon ${svc}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${bin} ${args}
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "${svc}" >/dev/null 2>&1 || true
  systemctl restart "${svc}"
  log "systemd 服务 ${svc} 已启动并设为开机自启"
  log "查看日志: journalctl -u ${svc} -f"
}

setup_service() {
  svc="$1"
  bin="$2"
  args="$3"
  init_sys="$(detect_init)"
  case "$init_sys" in
    openrc)  install_openrc_service "$svc" "$bin" "$args" ;;
    systemd) install_systemd_service "$svc" "$bin" "$args" ;;
    *)
      warn "未检测到 OpenRC 或 systemd，跳过系统服务注册。请手动启动："
      printf '  %s %s\n' "$bin" "$args"
      ;;
  esac
}

remove_service() {
  svc="$1"
  init_sys="$(detect_init)"
  case "$init_sys" in
    openrc)
      if [ -f "/etc/init.d/${svc}" ]; then
        rc-service "${svc}" stop >/dev/null 2>&1 || true
        rc-update del "${svc}" default >/dev/null 2>&1 || true
        rm -f "/etc/init.d/${svc}"
        log "已移除 OpenRC 服务 ${svc}"
      fi
      ;;
    systemd)
      if [ -f "/etc/systemd/system/${svc}.service" ]; then
        systemctl disable --now "${svc}" >/dev/null 2>&1 || true
        rm -f "/etc/systemd/system/${svc}.service"
        systemctl daemon-reload >/dev/null 2>&1 || true
        log "已移除 systemd 服务 ${svc}"
      fi
      ;;
  esac
  rm -f "${BIN_DIR}/${svc}"
}

cmd_server() {
  addr=":8080"
  data_dir="/var/lib/beacon"

  while [ $# -gt 0 ]; do
    case "$1" in
      --addr|-addr) addr="$2"; shift 2 ;;
      --data|-data) data_dir="$2"; shift 2 ;;
      --version)    VERSION="$2"; shift 2 ;;
      *) die "未知 server 参数: $1" ;;
    esac
  done

  need_root
  download_binary "server"
  mkdir -p "$data_dir"
  setup_service "beacon-server" "${BIN_DIR}/beacon-server" "-addr ${addr} -data ${data_dir}"
  log "控制面已就绪，监听地址 ${addr}（数据目录 ${data_dir}）"
}

cmd_agent() {
  server=""
  token=""
  group="prod"
  tags=""
  name=""
  region="LOCAL"
  state_file="/etc/beacon/agent.json"
  enable_docker="0"
  docker_socket=""
  services=""
  enable_thermal="0"

  while [ $# -gt 0 ]; do
    case "$1" in
      --server|-server)               server="$2"; shift 2 ;;
      --token|-token)                 token="$2"; shift 2 ;;
      --group|-group)                 group="$2"; shift 2 ;;
      --tags|-tags)                   tags="$2"; shift 2 ;;
      --name|-name)                   name="$2"; shift 2 ;;
      --region|-region)               region="$2"; shift 2 ;;
      --state|-state)                 state_file="$2"; shift 2 ;;
      --docker|-docker)               enable_docker="1"; shift 1 ;;
      --docker-socket|-docker-socket) docker_socket="$2"; shift 2 ;;
      --services|-services)           services="$2"; shift 2 ;;
      --thermal|-thermal)             enable_thermal="1"; shift 1 ;;
      --version)                      VERSION="$2"; shift 2 ;;
      *) die "未知 agent 参数: $1" ;;
    esac
  done

  if [ -z "$server" ]; then
    die "必须指定 --server <控制面地址>"
  fi
  if [ -z "$token" ] && [ ! -f "$state_file" ]; then
    die "首次接入必须指定 --token <注册密钥>"
  fi

  need_root
  download_binary "agent"
  mkdir -p "$(dirname "$state_file")"

  args="-server ${server} -group ${group} -region ${region} -state ${state_file}"
  if [ -n "$token" ]; then
    args="${args} -token ${token}"
  fi
  if [ -n "$tags" ]; then
    args="${args} -tags ${tags}"
  fi
  if [ -n "$name" ]; then
    args="${args} -name ${name}"
  fi
  if [ "$enable_docker" = "1" ]; then
    args="${args} -docker"
  fi
  if [ -n "$docker_socket" ]; then
    args="${args} -docker-socket ${docker_socket}"
  fi
  if [ -n "$services" ]; then
    args="${args} -services ${services}"
  fi
  if [ "$enable_thermal" = "1" ]; then
    args="${args} -thermal"
  fi

  setup_service "beacon-agent" "${BIN_DIR}/beacon-agent" "$args"
  log "探针已启动并连接至 ${server}"
}

cmd_uninstall() {
  target="${1:-all}"
  need_root
  case "$target" in
    server)
      remove_service "beacon-server"
      ;;
    agent)
      remove_service "beacon-agent"
      ;;
    all)
      remove_service "beacon-agent"
      remove_service "beacon-server"
      ;;
    *)
      die "用法: install.sh uninstall [server|agent|all]"
      ;;
  esac
  log "卸载完成（数据目录 /var/lib/beacon 与凭证 /etc/beacon 默认保留，如需彻底清理请手动删除）"
}

usage() {
  cat <<'EOF'
Beacon 安装脚本（原生兼容 Alpine/OpenRC 与 Debian/Ubuntu/systemd）

用法:
  sh install.sh server [--addr :8080] [--data /var/lib/beacon]
  sh install.sh agent  --server <URL> --token <TOKEN> [--group prod] [--tags a,b] [--name host] [--region LOCAL] [--docker] [--services nginx,docker] [--thermal]
  sh install.sh uninstall [server|agent|all]

环境变量:
  BEACON_VERSION=latest          指定 Release 版本（如 v0.1.0）
  GH_PROXY=https://gh-proxy.com/ 可选 GitHub 下载镜像加速前缀
EOF
}

main() {
  if [ $# -lt 1 ]; then
    usage
    exit 1
  fi
  sub="$1"
  shift
  case "$sub" in
    server)    cmd_server "$@" ;;
    agent)     cmd_agent "$@" ;;
    uninstall) cmd_uninstall "$@" ;;
    -h|--help|help) usage ;;
    *) die "未知子命令: $sub（支持 server / agent / uninstall）" ;;
  esac
}

main "$@"

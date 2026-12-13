# Beacon 使用教程与参数参考

本教程面向首次部署与日常运维用户，涵盖服务端部署、探针接入、完整命令行参数、内网组网、控制台日常巡检技巧与常见问题排查。

## 1. 快速上手

1. **安装并启动控制面服务端**（默认监听 `:8080`，数据存放在 `/var/lib/beacon`）：
   按根目录 `README.md` 获取 `install.sh` 后，以管理员权限执行：
   ```sh
   sh install.sh server --addr :8080 --data /var/lib/beacon
   ```
   > 国内服务器可先设置环境变量 `GH_PROXY=https://gh-proxy.com/` 加速下载 Release 资产。

2. **浏览器初始化**：打开 `http://<服务器IP>:8080`，系统会自动跳转至 `/setup`。填写站点名称、默认公开视图风格、管理员账号与至少 8 位密码完成初始化。
   > 完成初始化前，除 `/api/v1/bootstrap` 与 `/api/v1/setup` 外的所有业务接口与探针握手都会被拒绝。

3. **接入第一台被控节点**：进入后台 **配置与安全 → 节点接入**，复制注册密钥（`Enroll Token`）或在页面直接生成安装命令，在被控机器上执行：
   ```sh
   sh install.sh agent \
     --server http://<控制面地址>:8080 \
     --token <ENROLL_TOKEN> \
     --group prod \
     --tags edge,hk
   ```

4. **确认上线**：数秒内节点会自动出现在 **全局大盘**、**基础设施** 与公开状态页 `/`（`/admin` 进入管理控制台）。

## 2. 部署方式详解

### 2.1 一键脚本（推荐，兼容 Alpine OpenRC 与 systemd）

`install.sh` 使用纯 POSIX `sh` 编写，自动识别架构（`amd64` / `arm64` / `armv7`）、校验 `checksums.txt` SHA-256 并注册开机自启服务。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `BEACON_REPO` | `DexZane/Beacon` | GitHub 仓库路径（Fork 自建 Release 时可覆盖） |
| `BEACON_VERSION` | `latest` | 指定版本标签（如 `v2.4.0`）或 `latest` |
| `GH_PROXY` | 空 | GitHub 下载加速前缀（如 `https://gh-proxy.com/`） |

常用脚本命令：
```sh
# 安装服务端
sh install.sh server [--addr :8080] [--data /var/lib/beacon] [--version v2.4.0]

# 安装探针
sh install.sh agent \
  --server http://host:8080 \
  --token <TOKEN> \
  [--group prod] [--tags a,b] [--name my-node] [--region HK] \
  [--docker] [--services nginx,docker] [--thermal] [--version v2.4.0]

# 卸载服务（保留数据目录与节点凭证）
sh install.sh uninstall [server|agent|all]
```

服务管理与日志查看：
- **Debian / Ubuntu / CentOS (systemd)**：`systemctl status beacon-server`、`journalctl -u beacon-agent -f`
- **Alpine Linux (OpenRC)**：`rc-service beacon-server status`、`tail -f /var/log/beacon-agent.log`

### 2.2 Docker Compose（含可选 Caddy 自动 HTTPS）

仓库 `deploy/` 目录提供开箱即用的容器与反代配置（`Dockerfile`、`docker-compose.yml`、`Caddyfile`、`nginx.conf`）：

```sh
cd deploy

# 仅启动控制面（默认绑定 127.0.0.1:8080，配合外部 Nginx/Caddy 反代）
docker compose up -d

# 或启用内置 Caddy 自动申请 HTTPS 证书
BEACON_DOMAIN=status.example.com docker compose --profile caddy up -d
```

### 2.3 手动运行单二进制与 Demo 沙盒

```sh
# 常规运行
./beacon-server -addr :8080 -data ./data

# 启动只读演示沙盒（6 台全球模拟节点，自动写入临时目录，退出即清理）
./beacon-server -demo -addr :8080
# 或使用环境变量
BEACON_DEMO=1 ./beacon-server -addr :8080
```

## 3. 服务端 (`beacon-server`) 参数与子命令

### 3.1 启动参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-addr` | `:8080` | HTTP 监听地址（如 `127.0.0.1:8080` 或 `:8080`） |
| `-data` | `./data` | SQLite 数据目录，存放 `core.db`、`ts.db`、`themes/` 与上传素材 |
| `-web` | 空（内置 `web/dist`） | 可选外部前端静态目录覆盖，适合前端本地开发调试 |
| `-trusted-proxies` | 空 | 逗号分隔的可信反向代理 CIDR 或 IP（如 `127.0.0.1/32,10.0.0.0/8`），配置后才信任 `X-Forwarded-For` / `X-Real-IP` |
| `-allow-private-webhooks` | `false` | 允许告警 Webhook 与事件 Hook 请求内网/回环地址（默认开启 SSRF 防护禁止访问私网） |
| `-require-step-up` | `false` | 高危操作要求二次验证（密码/TOTP 或 Passkey，等同环境变量 `BEACON_REQUIRE_STEP_UP=1`） |
| `-low-memory` | `false` | 启用低内存 SQLite 缓存与连接池预设，适合 256MB–512MB VPS（等同环境变量 `BEACON_LOW_MEMORY=1`） |
| `-mem-limit` | 空 | 设置 Go 运行时软内存上限，如 `192MiB`、`512MiB`（等同环境变量 `BEACON_MEM_LIMIT`） |
| `-log-level` | `info` | 结构化日志级别：`debug` / `info` / `warn` / `error`（等同环境变量 `BEACON_LOG_LEVEL`） |
| `-log-format` | `text` | 结构化日志输出格式：`text` 或 `json`（等同环境变量 `BEACON_LOG_FORMAT`） |
| `-demo` | `false` | 启动只读演示沙盒模式（等同环境变量 `BEACON_DEMO=1`） |
| `-version` | `false` | 打印构建版本信息并退出 |

> 服务端同时内置免鉴权健康探针端点 `GET /healthz`（进程存活）与 `GET /readyz`（探活 `core.db` 与 `ts.db`），以及 `/metrics` 中的控制面自监控指标（`beacon_server_agents_online`、`beacon_server_ws_streams`、`beacon_server_ts_buffer_len`、`beacon_server_db_bytes`）。

### 3.2 在线热备份子命令

无需停机即可使用 SQLite 在线备份 API 安全导出核心数据库 `core.db`：

```sh
beacon-server backup -data /var/lib/beacon -out /backup/beacon-core-$(date +%F).db
```

也可以在后台 **全局配置 → 备份与恢复** 配置定时轮转备份，或上传 `.db` 快照进行一键校验与恢复。

## 4. 探针 (`beacon-agent`) 参数与高级模式

支持兼容子命令：`enroll`、`run`、`start`、`version`、`relay`（不传子命令直接传参数即可正常启动并自动完成首次注册）。

### 4.1 基础注册与标识参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-server` | `http://localhost:8080` | 控制面地址（支持 `http://` 与 `https://`） |
| `-token` | 空 | 首次注册所需密钥（也可通过环境变量 `BEACON_ENROLL_TOKEN` 传入）；注册成功后会持久化到本地状态文件，后续重启无需再次提供 |
| `-name` | 主机名 | 节点在控制台中的显示名称 |
| `-group` | `prod` | 节点分组名称（如 `prod`、`staging`、`home`） |
| `-tags` | 空 | 逗号分隔的标签列表（如 `edge,hk,ipv6`），用于筛选与告警匹配 |
| `-region` | `LOCAL` | 地区代码（如 `HK`、`SG`、`US`）；保持 `LOCAL` 且未禁用公网 IP 检测时会自动识别国家代码 |
| `-state` | `~/.beacon-agent.json` | 本地状态文件路径（脚本安装默认位于 `/etc/beacon/agent.json`，仅属主可读写），保存 `node_id` 与凭证 |
| `-version` | `false` | 打印构建版本信息并退出 |

### 4.2 硬件采集与接口过滤

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-nic-include` | 空 | 逗号分隔的网卡白名单前缀或名称（如 `eth0,ens`），留空则自动过滤虚拟/回环接口 |
| `-nic-exclude` | 空 | 逗号分隔的网卡黑名单前缀（如 `docker,veth,wg`），避免容器虚拟网卡干扰实时带宽与月度流量统计 |
| `-disk-exclude` | 空 | 逗号分隔的磁盘挂载点或设备排除规则，过滤临时盘或只读挂载点 |
| `-gpu` | `auto` | GPU 采集开关：`auto`（检测到 `nvidia-smi` 自动启用）、`on`（强制开启）、`off`（关闭） |
| `-gpu-interval` | `5s` | GPU 指标（显存、利用率、温度、功耗）轮询间隔 |

### 4.3 原生扩展采集器与自定义采集

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-docker` | `false` | 开启本机 Docker 容器与状态采集 |
| `-docker-socket` | `/var/run/docker.sock` | Docker 守护进程 Unix Socket 路径 |
| `-services` | 空 | 逗号分隔的常驻服务名列表（支持 systemd 与 OpenRC，如 `nginx,postgresql,redis`） |
| `-thermal` | `false` | 开启 Linux 硬件温度传感器采集（`/sys/class/thermal` 与 `hwmon`） |
| `-collectors-dir` | `<state目录>/collectors.d` | 自定义可执行采集脚本目录（默认也会检查 `/etc/beacon/collectors.d`，规范见 [`COLLECTORS.md`](./COLLECTORS.md)） |
| `-collectors-interval` | `10s` | 自定义采集脚本执行间隔 |

### 4.4 内网组网、代理与中继 (`relay`)

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-detect-ip` | `true` | 是否自动探测出口公网 IPv4 / IPv6 |
| `-lan-ip` | `true` | 是否上报本机内网 IP 地址 |
| `-no-geo` | `false` | 禁用公网 IP 地理位置解析，纯内网或离线环境建议开启 |
| `-proxy` | 空 | 探针出站代理地址（支持 HTTP、HTTPS 与 SOCKS5 协议） |
| `-relay-listen` | 空 | 中继代理监听地址（如 `:8090`），配合 `relay` 子命令将本机作为内网集群统一出口 |

纯内网节点通过中继接入示例：
```sh
# 1. 在可连通公网控制面的跳板机启动中继
beacon-agent relay -relay-listen :8090 -server https://<控制面域名>

# 2. 在无公网的内网节点将 -server 指向跳板机中继
beacon-agent -server http://<跳板机内网IP>:8090 -token <ENROLL_TOKEN> -no-geo -detect-ip=false
```

### 4.5 远程运维与安全开关（默认全部关闭）

所有主动运维能力均采用 **显式 Opt-in** 设计，未在探针启动参数中显式开启时，控制面下发的对应指令会被探针直接拒绝：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-allow-ops-restart` | `false` | 允许从控制台触发探针远程重启 |
| `-allow-pty` | `false` | 允许从控制台打开交互式 WebSSH 终端（需管理员会话与 MFA 鉴权） |
| `-upgrade-pubkey` | 内置官方 Ed25519 公钥 | 校验 OTA 远程升级包签名的公钥（自建私有 Release 时可替换为自定义公钥） |
| `-allow-insecure-upgrade` | `false` | 跳过升级包 Ed25519 签名校验（仅限受信任的内部测试环境） |

## 5. 控制台日常使用指南

访问 `/admin` 进入管理控制台（访客访问 `/` 可查看可定制的公开状态页）：

### 5.1 快捷交互与巡检技巧

- **全局命令面板（`⌘K` / `Ctrl+K`）**：支持一键跳转所有视图、搜索节点名称/IP/标签，并内置 **离线节点** 与 **高 CPU（≥80%）** 快捷筛选项，定位异常节点只需 1 秒。
- **节点详情抽屉快捷切换**：点击任意节点行打开右侧详情抽屉后，可使用顶部按钮或键盘左右方向键 `←` / `→` 连续巡检上下台节点；趋势图自动显示时间窗口内的峰值（`Peak`）与均值（`Avg`）徽章。
- **实时多维对比**：在 **基础设施** 列表勾选多台节点，点击「对比」打开多节点对比弹窗，并排观察 CPU、内存、磁盘、网络与负载走势。
- **双视觉风格与浅/深色切换**：顶部栏支持随时在 **Material 3** 与 **Apple Liquid Glass** 之间切换，同时独立控制浅色/深色/跟随系统；两套风格在字族、圆角、阴影层次、导航动效与图表质感上均有完整区分。

### 5.2 核心模块说明

- **全局大盘**：汇总在线率、集群 CPU/内存/磁盘均值、实时上下行吞吐与最近事件流（大盘事件流、告警中心与操作日志区域均配备独立滚动区，避免长列表撑坏页面布局）。
- **基础设施**：按分组/标签/状态过滤节点，展示实时 CPU/内存/磁盘/带宽与月度流量配额；支持为单个节点配置计费周期、重置日、双向/单向流量统计规则及续费提醒。
- **链路探针**：配置周期性 ICMP、TCP、HTTP(S) 拨测任务，由指定节点定时执行，输出延迟曲线、抖动与丢包统计。
- **告警与事件**：自定义多条件指标阈值与离线告警规则，配置静默窗口、升级间隔与通知渠道（Webhook、Bark、Telegram、企业微信、钉钉、飞书、邮件等）；支持在事件中心记录故障时间线并在公开状态页发布公告。
- **配置与安全**：管理 `Enroll Token`（支持随时轮换）、个人 API Token（范围见 [`API_TOKENS.md`](./API_TOKENS.md)）、TOTP 两步验证（MFA）、自动备份策略、自定义主题（见 [`THEMES.md`](./THEMES.md)）与事件 Hook（见 [`HOOKS.md`](./HOOKS.md)）。

## 6. 常见问题排查 (FAQ)

- **探针启动后提示未认证或无法注册**：
  1. 确认控制面已完成首次浏览器初始化（`/setup`）。
  2. 检查 `-token` 是否与后台 **配置与安全 → 节点接入** 中当前的 `Enroll Token` 一致；若节点曾注册过其他控制面，请先备份并清理旧状态文件（如 `/etc/beacon/agent.json` 或 `~/.beacon-agent.json`）后重启探针。
- **流量统计翻倍或包含容器内部流量**：
  Docker/WireGuard 等虚拟网卡默认可能被纳入统计。可在探针启动参数中通过 `-nic-exclude docker,veth,wg` 排除虚拟接口，或使用 `-nic-include eth0` 仅统计主网卡。
- **反向代理后所有登录日志与访客 IP 都显示 `127.0.0.1`**：
  在 `beacon-server` 启动参数中显式添加 `-trusted-proxies 127.0.0.1/32,::1/128`（Docker 网络需额外加入容器网段如 `172.16.0.0/12`），并确保反代正确传递 `X-Forwarded-For` 或 `X-Real-IP`。
- **告警 Webhook 请求内网服务失败**：
  控制面默认启用 SSRF 防护以阻止访问私网与回环地址。若确需通知内网自建服务，请在启动服务端时追加 `-allow-private-webhooks`。
- **如何在不重启服务的情况下迁移或备份数据**：
  使用 `beacon-server backup -data <数据目录> -out backup.db` 在线导出热备文件，或直接在后台 **全局配置 → 备份与恢复** 下载并恢复快照。

## 7. 延伸文档

- [自定义采集器规范 (`COLLECTORS.md`)](./COLLECTORS.md) — 编写 `collectors.d` 扩展脚本，接入自定义业务与硬件指标
- [事件 Hook 集成 (`HOOKS.md`)](./HOOKS.md) — 节点上下线、告警触发与恢复的异步事件回调与 HMAC 签名校验
- [API Token 与自动化 (`API_TOKENS.md`)](./API_TOKENS.md) — 细粒度只读/读写 Token 权限与 REST API 调用说明
- [公开状态页主题 (`THEMES.md`)](./THEMES.md) — 编写与导入自定义公开状态页主题包


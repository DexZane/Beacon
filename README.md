<div align="center">
  <img src="./web/public/favicon.svg" alt="Beacon Logo" width="72" height="72" />
  <h1>Beacon</h1>
<p>一个受 <a href="https://github.com/komari-monitor/komari">Komari</a> 启发的轻量级服务器监控与声明式观测平台</p>
</div>

---

Beacon 是一个轻量级服务器监控与多点拨测平台，**项目灵感来源于开源项目 [Komari](https://github.com/komari-monitor/komari)**。前后端打包为单二进制文件，内置 SQLite 数据库，开箱即用，原生兼容 **Alpine Linux (OpenRC)** 与 **Debian / Ubuntu / CentOS (systemd)**。

## 核心功能

- **零依赖部署**：单文件直接运行，无需安装 MySQL、Redis 或额外运行环境。
- **双风格公开看板**：内置「极简风」与「空间玻璃风」两种状态页，未登录访客自动脱敏真实 IP 与账单。
- **流量账本与多点拨测**：支持按月重置与 5 种流量配额口径；支持按分组、标签自动下发 ICMP / TCP / HTTP 拨测。
- **告警通知**：支持CPU、内存、磁盘、离线、到期、流量配额、拨测延迟/丢包及自定义扩展指标（`ext:<key>`）告警，支持Webhook、Telegram与邮件。
- **可扩展生态（v2.0.0）**：在保持单二进制与零CGO的前提下，支持公开页品牌定制、外部静态主题包、Agent自定义指标采集、HMAC签名事件Hook总线与只读API Token。
- **纯观测定位**：专注监控与告警，不内置远程终端或命令执行，降低被控节点风险。

## 与Komari的对比（致敬与取舍）

- **优势**：纯只读观测边界更安全；拨测与告警规则通过`group`/`tags`自动匹配继承；原生双风格公开看板并支持外部静态主题包；支持Agent自定义指标、事件Hook总线与只读API Token；内置操作审计与登录限流。
- **不足**：暂不支持OAuth登录及哪吒协议兼容；不提供浏览器Web终端。

## 可扩展生态（M7 / v2.0.0）

Beacon v2.0.0在不引入Go原生`plugin`的前提下提供五项扩展能力，配套开发文档与可运行示例位于`docs/`与`examples/`：

| 能力 | 说明 | 文档与示例 |
|---|---|---|
| 品牌与样式定制 | 后台配置`logo_url`、`primary_color`与`custom_css`，仅作用于公开看板，不影响`/admin`后台。 | [docs/THEMES.md](./docs/THEMES.md) |
| 外部主题包 | 扫描`<dataDir>/themes/<id>/theme.json`并挂载`/themes/{id}/*`，切换后由`/`直接渲染，后台与API路径严格隔离。 | [docs/THEMES.md](./docs/THEMES.md)、[examples/themes/terminal-green/](./examples/themes/terminal-green/) |
| Agent自定义指标 | Agent定时读取`collectors.d/`中的`*.json`文本文件或执行脚本，将指标写入`live.ext`，支持配置`ext:<key>`告警规则。 | [docs/COLLECTORS.md](./docs/COLLECTORS.md)、[examples/collectors/](./examples/collectors/) |
| 事件Hook总线 | 订阅`node.enroll`、`node.offline`、`alert.firing`、`alert.resolved`、`traffic.quota_exceeded`，附带`X-Beacon-Signature`（HMAC-SHA256）签名、最多3次指数退避重试与投递日志。 | [docs/HOOKS.md](./docs/HOOKS.md)、[examples/hooks/receiver.go](./examples/hooks/receiver.go) |
| 只读API Token | 签发带作用域（`nodes:read`、`metrics:read`、`probes:read`、`events:read`）的Bearer Token，严格拒绝写操作，支持吊销与审计追踪。 | [docs/API_TOKENS.md](./docs/API_TOKENS.md) |



## 部署与接入

### 方式一：预编译 Release + 脚本安装（推荐，专为低配 Alpine / Linux 小鸡优化）

项目已配置 `.github/workflows/release.yml` 自动构建工作流。推送版本标签（例如 `git tag v0.1.0 && git push origin v0.1.0`）或在 GitHub Actions 手动触发后，会自动编译并发布全平台静态二进制（`CGO_ENABLED=0`，无 glibc 依赖，原生兼容 **Alpine Linux musl** 与 Debian/Ubuntu/CentOS）及 `checksums.txt`。

仓库根目录的 `install.sh` 采用纯 POSIX `sh` 编写（无需 `bash`），自动识别 `OpenRC`（Alpine）与 `systemd`（Debian/Ubuntu/CentOS），自动完成架构识别、SHA-256 校验及系统常驻服务注册：

1. 将仓库中的 `install.sh` 获取到目标服务器（国内服务器可先设置 `export GH_PROXY=https://gh-proxy.com/` 加速拉取 Release 资产）。
2. **安装控制面服务端（Server）**：
   ```sh
   sh install.sh server --addr :8080 --data /var/lib/beacon
   ```
   打开 `http://<你的服务器IP>:8080` 完成 `/setup` 首次初始化并获取注册密钥。
3. **接入被控节点探针（Agent）**：
   ```sh
   sh install.sh agent --server http://<控制面地址>:8080 --token <ENROLL_TOKEN> --group prod --tags alpine,edge
   ```
4. **常用服务管理与卸载**：
   - Alpine (OpenRC)：`rc-service beacon-agent status` / `tail -f /var/log/beacon-agent.log`
   - Debian/Ubuntu (systemd)：`systemctl status beacon-agent` / `journalctl -u beacon-agent -f`
   - 卸载服务：`sh install.sh uninstall agent`（或 `server` / `all`）

### 方式二：手动运行单二进制

> 限制条件：系统完成首次初始化前，除`GET /api/v1/bootstrap`与`POST /api/v1/setup`外的全部业务接口均返回`503 NOT_INITIALIZED`，探针连接也会被拒绝。

1. 启动控制面服务端：
   ```bash
   ./bin/beacon-server -addr :8080 -data ./data
   ```
2. 在浏览器访问`http://localhost:8080`。页面自动跳转至`/setup`首次初始化向导。
3. 输入站点名称、默认公开视图风格、管理员账号及不少于8位的管理员密码，提交表单完成初始化。初始化完成后，系统自动登录后台并锁定`/api/v1/setup`接口。
4. 在后台「系统与审计」获取注册密钥并手动启动探针：
   ```bash
   ./bin/beacon-agent -server http://localhost:8080 -token <ENROLL_TOKEN> -group prod -tags asia,edge
   ```
   探针首次握手成功后，会将服务端签发的节点专属持久密钥保存至`~/.beacon-agent.json`（使用脚本安装时保存于`/etc/beacon/agent.json`，权限`0600`）。后续重启探针将直接使用该持久密钥重连；即使在后台轮换注册密钥，已接入节点也不会断开。

## 源码编译（可选）

需要自行编译时需准备 Go 1.26+ 与 Node.js 20+：

```bash
cd web && npm install && npm run build && cd ..
CGO_ENABLED=0 go build -o bin/beacon-server ./cmd/server
CGO_ENABLED=0 go build -o bin/beacon-agent ./cmd/agent
```

<div align="center">
  <img src="./web/public/favicon.svg" alt="Beacon Logo" width="72" height="72" />
  <h1>Beacon</h1>
<p>一个受 <a href="https://github.com/komari-monitor/komari">Komari</a> 启发的轻量级服务器监控与声明式观测平台</p>
</div>

---

Beacon 是一套服务器实时遥测、多点网络拨测与告警管理平台，**项目灵感直接来源于开源服务器监控项目 [Komari](https://github.com/komari-monitor/komari)**。服务端将单页应用（Single-Page Application，SPA）前端资源内嵌至单个 Go 可执行文件，使用纯 Go 驱动的 SQLite 双数据库存储资产配置与时序指标，不依赖 CGO 或外部数据库服务。

## 功能概览

- **单一契约与双视图看板**：全站统一使用`/api/v1/*`接口与两条WebSocket通道（`/ws/agent`、`/ws/stream`）。前端提供5个后台管理域（全局大盘、基础设施、网络探测、告警中心、系统与审计）以及2种公开看板视图（极简列表视图、空间玻璃视图）。
- **双SQLite分离存储**：业务配置存储于`core.db`，高频遥测与拨测数据存储于`ts.db`。两个数据库均启用预写式日志（Write-Ahead Logging，WAL）并发读模式。`ts.db`按5秒周期批量写入，自动清理超过30天的负载点位与超过14天的拨测点位。
- **跨平台宿主机指标采集**：探针基于`gopsutil/v4`采集CPU时间片占用率、系统负载、物理内存、根分区磁盘、非回环网卡实时吞吐率及操作系统运行时长，支持Linux、macOS与Windows。
- **持久化月度流量账本**：服务端按节点配置的每月重置日（1日至28日）维护流量周期基线，支持双向合计、单向取大、单向取小、仅上行、仅下行5种配额口径。当宿主机重启或网卡计数器归零时，账本自动执行单调累加补偿。
- **声明式多点网络拨测**：支持互联网控制消息协议（Internet Control Message Protocol，ICMP）、传输控制协议（Transmission Control Protocol，TCP）与超文本传输协议（Hypertext Transfer Protocol，HTTP）3类拨测任务。探针按非特权UDP-ICMP套接字、特权Raw ICMP套接字、系统`ping`命令三级顺序执行ICMP测速，任务通过分组（`group`）与标签（`tags`）选择器自动匹配并下发至在线节点。
- **防抖告警与多渠道通知**：告警引擎按持续时长执行`Pending -> Firing -> Resolved`状态评估，覆盖离线、CPU、内存、磁盘、流量配额百分比、拨测丢包率与拨测延迟7类指标。支持Webhook（可选基于哈希的消息认证码，Hash-based Message Authentication Code，HMAC-SHA256签名）、Telegram Bot与简单邮件传输协议（Simple Mail Transfer Protocol，SMTP，兼容465隐式TLS与587 STARTTLS）通知。
- **控制面安全基线**：首次启动强制进入`/setup`初始化向导创建管理员账号并签发随机注册密钥。管理端采用`HttpOnly`同源Cookie鉴权，所有写接口校验同源`Origin`请求头，登录接口内置单IP连续5次失败锁定60秒限流，`/ws/stream`审计事件流仅向已认证管理员连接推送。

## 与 Komari 的对比（致敬与取舍）

Beacon 的产品形态与交互体验深受 Komari 启发，在架构上做了一些不同取舍。以下对比基于当前版本（M1）客观列出：

### 相对 Komari 的优势

- **更克制的安全边界（纯观测，无远程执行面）**：Komari 默认提供交互式 Web Terminal（PTY）与远程命令执行能力；Beacon 刻意只做声明式只读观测与网络拨测，不内置任意 Shell 执行或反向终端通道，控制面与探针的攻击面更小，更适合对安全边界敏感的生产或长期托管环境。
- **声明式标签选择器自动继承**：拨测任务（ICMP/TCP/HTTP）与防抖告警规则均通过 `group` 和 `tags` 选择器自动匹配节点，新机器接入或修改标签后策略自动同步生效，无需逐台手动绑定。
- **双 SQLite 物理隔离与写入缓冲**：将配置/账本/审计（`core.db`）与高频时序指标（`ts.db`）拆分为独立 WAL 数据库，配合 5 秒批量缓冲、失败回退与自动 TTL 清理，避免高频写入阻塞后台配置查询或单库锁表。
- **原生的双风格公开看板与内置审计**：公开页无需安装第三方主题即可一键切换「极简专业风」与「空间玻璃风」，并默认做 IP 与账单脱敏；后台内置操作审计流、登录限流、同源校验及 `/setup` 强制初始化锁。

### 相对 Komari 的不足之处

- **生态与扩展性差距明显**：Komari 拥有成熟的插件市场、主题市场、TypeScript 插件 SDK、OAuth 登录、多语言国际化以及哪吒探针协议兼容层；Beacon 目前仅支持内置 UI 视图与账号密码登录，暂不具备插件或第三方主题扩展机制。
- **缺少 Web 终端与远程运维能力**：出于安全取舍，Beacon 不提供浏览器内 Web SSH 或批量命令下发，无法在需要时直接通过面板登录故障节点排障。
- **开箱安装脚本与硬件指标覆盖较弱**：Komari 提供完善的一键安装脚本（`install.sh` / `install.ps1`）、Docker 镜像及 GPU 温度等扩展采集；Beacon 当前以手动运行单二进制为主，系统服务（systemd/Windows Service）自动托管脚本、Docker 打包与 GPU 等细粒度指标尚未覆盖。
- **成熟度与社区验证**：Komari 经过了大量社区节点与多版本迭代打磨；Beacon 仍处于首个可用版本（M1），部分后台管理表单（如网页端新建告警规则/通知渠道、单节点删除与精细编辑）与边缘环境兼容性仍待持续完善。

## 目录结构

```text
beacon/
├── cmd/
│   ├── server/          # 控制面服务端入口
│   └── agent/           # 节点探针入口
├── internal/
│   ├── alert/           # 防抖告警引擎与Webhook/Telegram/SMTP通知器
│   ├── api/             # REST路由、同源校验、限流中间件与WebSocket处理
│   ├── collector/       # 基于gopsutil/v4的跨平台硬件与网卡遥测采集
│   ├── hub/             # 在线连接池、四态心跳状态机、流量账本推进与实时广播
│   ├── matcher/         # 基于分组与标签的声明式策略匹配器
│   ├── probe/           # ICMP/TCP/HTTP拨测执行器
│   ├── protocol/        # 前后端与探针共享的数据传输结构与错误码
│   ├── store/
│   │   ├── core/        # core.db（管理员、会话、资产、流量账本、规则、渠道、审计）
│   │   └── ts/          # ts.db（时序批量缓冲、失败回退、降采样查询与定期裁剪）
│   └── traffic/         # 月度账单周期计算与五种流量配额口径核算
└── web/                 # React19 + Vite + TailwindCSSv4前端工程及go:embed资源入口
```

## 前置条件

从源码构建项目前，请准备以下环境：

- Go1.26或更高版本
- Node.js20或更高版本（含`npm`）

## 构建步骤

> 注意：服务端通过`//go:embed all:dist`内嵌前端静态产物。编译`beacon-server`前，必须先执行前端构建生成`web/dist`目录。

1. 安装前端依赖并构建前端静态资源：
   ```bash
   cd web
   npm install
   npm run build
   cd ..
   ```
2. 编译当前平台的控制面服务端二进制文件：
   ```bash
   CGO_ENABLED=0 go build -o bin/beacon-server ./cmd/server
   ```
3. 编译当前平台的探针二进制文件：
   ```bash
   CGO_ENABLED=0 go build -o bin/beacon-agent ./cmd/agent
   ```
4. （可选）交叉编译其他操作系统与架构的探针二进制文件：
   ```bash
   GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o bin/beacon-agent-linux-amd64 ./cmd/agent
   GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -o bin/beacon-agent-linux-arm64 ./cmd/agent
   GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -o bin/beacon-agent-windows-amd64.exe ./cmd/agent
   ```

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

## 命令行参数

### 服务端（`beacon-server`）

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-addr` | `:8080` | HTTP与WebSocket监听地址 |
| `-data` | `./data` | SQLite数据库目录（自动生成`core.db`与`ts.db`） |
| `-web` | 空（使用内嵌`web/dist`） | 外部前端静态目录路径；指定且包含`index.html`时覆盖内嵌资源 |

### 探针（`beacon-agent`）

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-server` | `http://localhost:8080` | 控制面服务端HTTP/HTTPS地址 |
| `-token` | 空 | 首次接入使用的注册密钥（已保存节点持久密钥后可省略） |
| `-name` | 系统主机名 | 节点显示名称 |
| `-group` | `prod` | 首次注册归属的节点分组 |
| `-tags` | 空 | 首次注册绑定的节点标签，多个标签用英文逗号分隔 |
| `-region` | `LOCAL` | 节点区域代码（例如`JP`、`SG`、`DE`、`US`） |
| `-state` | `~/.beacon-agent.json` | 节点持久凭证本地存储路径 |

## 核心接口说明

| 路径 | 方法 / 协议 | 鉴权要求 | 用途 |
|---|---|---|---|
| `/api/v1/bootstrap` | `GET` | 公开 | 获取系统初始化状态、当前会话状态、站点公开配置与版本号 |
| `/api/v1/setup` | `POST` | 仅未初始化可用 | 创建初始管理员、站点配置并生成首个注册密钥 |
| `/api/v1/auth/login` | `POST` | 公开（含IP限流） | 验证管理员密码并签发`HttpOnly`会话Cookie |
| `/api/v1/auth/password` | `POST` | 管理员Cookie | 修改管理员密码并注销其他历史会话 |
| `/api/v1/nodes` | `GET` | 公开（未登录自动脱敏） | 获取全部节点实时快照、四态状态与月度流量配额进度 |
| `/api/v1/nodes/{id}/metrics` | `GET` | 公开 | 按时间范围与步长查询降采样后的历史负载序列 |
| `/api/v1/nodes/{id}/probes` | `GET` | 公开 | 查询节点各命中拨测任务的延迟序列、均值与丢包率 |
| `/api/v1/nodes/batch` | `PATCH` | 管理员Cookie | 批量修改节点分组、标签、维护静默截止时间或月度流量限额 |
| `/api/v1/nodes/enroll-token/rotate` | `POST` | 管理员Cookie | 吊销当前注册密钥并生成新注册密钥 |
| `/api/v1/probes` | `GET` / `POST` | 读公开，写需Cookie | 查询或创建声明式网络拨测任务并向在线探针热下发 |
| `/api/v1/alerts/rules` | `GET` / `POST` | 管理员Cookie | 查询或创建防抖告警规则 |
| `/api/v1/alerts/channels` | `GET` / `POST` | 管理员Cookie | 查询或创建Webhook、Telegram、SMTP通知渠道 |
| `/ws/agent` | `WebSocket` | 注册密钥或节点密钥 | 探针握手注册、配置同步下发与周期遥测上报通道 |
| `/ws/stream` | `WebSocket` | 同源公开 / 管理员分级 | 每2秒推送节点增量快照与告警事件；审计日志仅推送至已认证连接 |

## 本地开发与测试

1. 运行全部Go静态检查与竞态单元测试：
   ```bash
   go vet ./...
   go test -race ./...
   ```
2. 启动前端开发服务器（默认监听`http://127.0.0.1:5175`，自动将`/api`与`/ws`代理至`localhost:8080`）：
   ```bash
   cd web
   npm run dev
   ```

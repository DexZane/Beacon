<div align="center">
  <img src="./web/public/favicon.svg" alt="Beacon Logo" width="72" height="72" />
  <h1>Beacon</h1>
  <p>一个类Komari的监控系统</p>
</div>

---

Beacon是一套服务器实时遥测、多点网络拨测与告警管理平台。服务端将单页应用（Single-Page Application，SPA）前端资源内嵌至单个Go可执行文件，使用纯Go驱动的SQLite双数据库存储资产配置与时序指标，不依赖CGO或外部数据库服务。

## 功能概览

- **单一契约与双视图看板**：全站统一使用`/api/v1/*`接口与两条WebSocket通道（`/ws/agent`、`/ws/stream`）。前端提供5个后台管理域（全局大盘、基础设施、网络探测、告警中心、系统与审计）以及2种公开看板视图（极简列表视图、空间玻璃视图）。
- **双SQLite分离存储**：业务配置存储于`core.db`，高频遥测与拨测数据存储于`ts.db`。两个数据库均启用预写式日志（Write-Ahead Logging，WAL）并发读模式。`ts.db`按5秒周期批量写入，自动清理超过30天的负载点位与超过14天的拨测点位。
- **跨平台宿主机指标采集**：探针基于`gopsutil/v4`采集CPU时间片占用率、系统负载、物理内存、根分区磁盘、非回环网卡实时吞吐率及操作系统运行时长，支持Linux、macOS与Windows。
- **持久化月度流量账本**：服务端按节点配置的每月重置日（1日至28日）维护流量周期基线，支持双向合计、单向取大、单向取小、仅上行、仅下行5种配额口径。当宿主机重启或网卡计数器归零时，账本自动执行单调累加补偿。
- **声明式多点网络拨测**：支持互联网控制消息协议（Internet Control Message Protocol，ICMP）、传输控制协议（Transmission Control Protocol，TCP）与超文本传输协议（Hypertext Transfer Protocol，HTTP）3类拨测任务。探针按非特权UDP-ICMP套接字、特权Raw ICMP套接字、系统`ping`命令三级顺序执行ICMP测速，任务通过分组（`group`）与标签（`tags`）选择器自动匹配并下发至在线节点。
- **防抖告警与多渠道通知**：告警引擎按持续时长执行`Pending -> Firing -> Resolved`状态评估，覆盖离线、CPU、内存、磁盘、流量配额百分比、拨测丢包率与拨测延迟7类指标。支持Webhook（可选基于哈希的消息认证码，Hash-based Message Authentication Code，HMAC-SHA256签名）、Telegram Bot与简单邮件传输协议（Simple Mail Transfer Protocol，SMTP，兼容465隐式TLS与587 STARTTLS）通知。
- **控制面安全基线**：首次启动强制进入`/setup`初始化向导创建管理员账号并签发随机注册密钥。管理端采用`HttpOnly`同源Cookie鉴权，所有写接口校验同源`Origin`请求头，登录接口内置单IP连续5次失败锁定60秒限流，`/ws/stream`审计事件流仅向已认证管理员连接推送。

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

### 1.启动服务端并完成首次初始化

> 限制条件：系统完成首次初始化前，除`GET /api/v1/bootstrap`与`POST /api/v1/setup`外的全部业务接口均返回`503 NOT_INITIALIZED`，探针连接也会被拒绝。

1. 启动控制面服务端：
   ```bash
   ./bin/beacon-server -addr :8080 -data ./data
   ```
2. 在浏览器访问`http://localhost:8080`。页面自动跳转至`/setup`首次初始化向导。
3. 输入站点名称、默认公开视图风格、管理员账号及不少于8位的管理员密码，提交表单完成初始化。初始化完成后，系统自动登录后台并锁定`/api/v1/setup`接口。

### 2.接入服务器探针

1. 在管理后台左侧导航栏打开**系统与审计**。
2. 在**一键Agent安装命令生成器**卡片中输入目标分组（例如`prod`）与标签（例如`asia,edge`），复制生成的启动命令。
3. 在目标服务器上运行复制的命令完成首次自注册：
   ```bash
   ./bin/beacon-agent -server http://localhost:8080 -token <ENROLL_TOKEN> -group prod -tags asia,edge
   ```
   探针首次握手成功后，会将服务端签发的节点专属持久密钥保存至`~/.beacon-agent.json`（权限`0600`）。后续重启探针将直接使用该持久密钥重连；即使在后台轮换注册密钥，已接入节点也不会断开。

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

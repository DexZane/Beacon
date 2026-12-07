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
- **告警通知**：支持 CPU、内存、磁盘、离线、流量配额及拨测延迟/丢包告警，支持 Webhook、Telegram 与邮件。
- **纯观测定位**：专注监控与告警，不内置远程终端或命令执行，降低被控节点风险。

## 与 Komari 的对比（致敬与取舍）

- **优势**：纯只读观测边界更安全；拨测与告警规则通过 `group` / `tags` 自动匹配继承；原生双风格公开看板；内置操作审计与登录限流。
- **不足**：暂不支持第三方插件市场、主题市场、OAuth 登录及哪吒协议兼容；不提供浏览器 Web 终端；暂未覆盖 GPU 采集与 Docker 镜像，仍在持续迭代中。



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

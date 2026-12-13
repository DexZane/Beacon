<div align="center">
  <img src="./web/public/favicon.svg" alt="Beacon Logo" width="72" height="72" />
  <h1>Beacon</h1>
  <p>一个受 <a href="https://github.com/komari-monitor/komari">Komari</a> 启发的轻量级服务器监控与声明式观测平台</p>
</div>

---

Beacon 是一个轻量级服务器监控与多点拨测平台，**项目灵感来源于开源项目 [Komari](https://github.com/komari-monitor/komari)**。前后端打包为单二进制文件，内置 SQLite 数据库，开箱即用，原生兼容 **Alpine Linux (OpenRC)** 与 **Debian / Ubuntu / CentOS (systemd)**。

> 详细部署步骤、全部服务端/探针命令行参数、内网中继组网与常见问题排查请参阅 **[完整使用教程与参数参考（docs/GUIDE.md）](./docs/GUIDE.md)**。

## 核心功能

- **零依赖单文件部署、视频开屏与按需加载**：单二进制直接运行，无需 MySQL / Redis，支持 iPhone 主屏幕 PWA 与桌面/移动网页端**无白边彩虹标志视频开屏动画**（与首屏数据并行加载，Service Worker 支持 `206 Range` 缓存秒播、iOS 低电量模式自动降级与跳过）；前端按控制台视图懒加载拆包，首屏轻量流畅。
- **双设计语言、彩虹光谱主题工作台与公开状态页**：
  - 控制台支持 **Material 3** 与 **LiquidGlass** 双风格切换，内置 **瑞士金融终端（Swiss）** 与 **通透柔光棱镜（Rainbow 彩虹光谱）** 两套明暗双模配色，并升级为彩虹渐变品牌标志；提供分屏实时预览的**主题工作台（Theme Studio）**，支持本地内嵌 **Allo Variable** 可变字体（`ROND` `0–100` 圆润度轴）与 **Times New Roman** 切换，站长可在工作台或「品牌定制」中指定全站访客默认配色。
  - 内置 `⌘K` 全局命令面板（支持节点搜索、打开主题工作台、风格/配色切换、离线与高负载节点快捷过滤）以及详情抽屉 `←` / `→` 键盘连续巡检。
  - 公开看板采用对称双栏终端风卡片（左栏 `CPU → 内存 → 磁盘`、右栏 `速率 → 连接 → 配额`），支持**卡片 / 紧凑表格双密度切换**、6 维排序（默认 / CPU / 内存 / 流量 / 连接数 / 可用率）、7d / 30d SLA 可用率状态条、分组/关键词筛选与维护公告横幅；未登录访客自动脱敏真实 IP、连接数、账单与敏感告警详情。
- **个性化背景与品牌虚拟角色（Beca）**：
  - 公开看板支持**图片 / 循环视频背景**（默认内置京都红叶视频，另内置极光薄荷视频），可调节背景模糊半径（`0–24px`）与可读性遮罩浓度（`0–90%`），在开启减少动画或省流模式时自动降级为封面图。
  - 内置原创品牌虚拟形象 **Beca**，与集群健康状态及明暗主题实时联动，支持状态播报气泡、自定义迎宾语及移动端折叠收起；后台支持上传自定义背景与角色素材（最大 `25 MiB`），且严格隔离于公开状态页。
- **基础设施总览与节点全生命周期管理**：
  - 支持 `Live`、`15m`、`1h`、`6h`、`24h` 多时间窗口遥测均值、**Natural Earth 高精度离线矢量世界地图**（`world-atlas` + `d3-geo`，发光信标与城市级定位、按需异步加载）、多节点历史曲线对比（2–6 台）与带区间均值/峰值统计的节点详情抽屉。
  - 支持按分组、标签、状态与指标排序筛选（含按「预计耗尽天数」排序，偏好持久化），表格全列无框防抖动对齐；支持批量静默、批量改配额/重置日/标签、**批量按周期一键续期**、**并发批量受控运维巡检**、**换机迁移（继承资产/账本/历史数据）**与 Web 端一键/批量升级探针。
- **精细化流量账本、巡检周月报与资产到期管理**：支持 `1–31` 日月度重置（小月自动对齐月末）、5 种配额口径（含 `取大`）、`Uptime` 判重启、`Offset` 独立偏移、**入站/出站分向校准**、流量耗尽预测、多币种成本账单、30 天内到期提醒/一键续期，以及**定时周报/月报汇总推送**（SLA、流量 Top、到期与月度费用）。
- **声明式拨测、三网回程矩阵与 SSL 证书观测**：按分组 / 标签自动匹配下发 ICMP / TCP / HTTP / TLS / DNS / WS 拨测与多节点延迟/丢包热力矩阵，支持 HTTPS SSL 证书剩余天数采集与到期告警，内置**全机群中国电信 / 联通 / 移动三网回程总览矩阵**与单节点即时检测（自动识别 CN2 GIA / CN2 GT / 163 / 9929 / 4837 / CMIN2 / CMI 并支持降级缓存提示）。
- **多通道告警通知**：支持 Webhook、Telegram、Email 及 **Bark、飞书、钉钉、企业微信、Server酱** 等国内推送模板，敏感凭据 AES-256-GCM 加密存储。
- **原生观测、内网中继、受控运维与 Demo 沙盒**：原生支持 NVIDIA GPU、`--docker`、`--services`、`--thermal` 采集，支持内网代理/轻量中继（`beacon-agent relay`）、在线网络诊断、默认关闭按需开启的受控运维（`-allow-ops-restart`）与受控 WebSSH（`-allow-pty`）、定时 SQLite 在线备份轮转与**一键校验/上传恢复**，以及 `-demo` / `BEACON_DEMO=1` 只读演示沙盒模式。
- **可扩展生态与安全加固**：支持 **Passkey (WebAuthn) 无密登录**、TOTP 两步验证、品牌定制、外部静态主题包、Agent 自定义指标脚本、HMAC 事件 Hook、只读 API Token，以及 SSRF 防护、同源防 CSRF、操作审计（支持 CSV 导出）与登录限流。

## 个性化视觉与虚拟形象（Beca）

公开看板内置品牌虚拟角色 **Beca**，默认随节点健康度与明暗模式按优先级自动切换形态（`离线` > `告警/波动` > `夜间` > `常规`），点击角色可展开状态播报气泡：

<div align="center">
  <table>
    <tr>
      <td align="center"><img src="./web/public/branding/beca-normal.webp" alt="Beca 常规巡检" width="128" /><br /><sub><b>常规巡检 (Normal)</b><br />全网节点在线运行</sub></td>
      <td align="center"><img src="./web/public/branding/beca-warning.webp" alt="Beca 状态关注" width="128" /><br /><sub><b>状态关注 (Warning)</b><br />存在告警或心跳波动</sub></td>
      <td align="center"><img src="./web/public/branding/beca-offline.webp" alt="Beca 节点离线" width="128" /><br /><sub><b>节点离线 (Offline)</b><br />检测到节点离线</sub></td>
      <td align="center"><img src="./web/public/branding/beca-night.webp" alt="Beca 夜间值守" width="128" /><br /><sub><b>夜间值守 (Night)</b><br />暗色模式平稳运行</sub></td>
    </tr>
  </table>
</div>

- **自定义背景与预设**：默认启用京都红叶循环视频（`/branding/kyoto-bg.mp4` + 封面 `/branding/kyoto-bg-poster.jpg`），后台「全局配置 -> 品牌定制、背景与虚拟角色」提供极光薄荷视频、无背景等一键预设，并支持直接上传 `.png` / `.jpg` / `.webp` / `.gif` / `.mp4` / `.webm`（单文件最大 `25 MiB`）。
- **无障碍与移动端友好**：检测到 `prefers-reduced-motion: reduce` 或浏览器省流模式时，视频自动降级为封面图、角色自动切换为 `-static.png` 静态立绘；支持一键折叠为右下角迷你胶囊（状态记忆至 `localStorage`），避免遮挡节点卡片。
- **作用域隔离**：背景层、虚拟形象与自定义 CSS 仅挂载于公开状态页（`.beacon-public-root`），进入 `/admin` 控制台或 `/setup` 向导时自动隔离。

## 控制台模块结构

- **观测与总览**：`基础设施总览`、`基础设施`（节点列表与批量操作）、`网络探测`、`告警中心`
- **配置与安全**：`节点接入`、`安全与密钥`、`审计日志`、`全局配置`

## 与 Komari 的对比（致敬与取舍）

- **优势**：Web 终端（`-allow-pty`）与服务重启（`-allow-ops-restart`）默认关闭、需被控机显式授权，安全边界更清晰；拨测与告警规则通过 `group`/`tags` 自动匹配继承；原生双设计风格与公开看板，内置个性化视频背景与状态联动虚拟角色并支持外部静态主题包；支持内网 Relay 中继、Agent 自定义指标、HMAC 事件 Hook 总线与只读 API Token；内置完整操作审计与登录限流。
- **不足**：暂不支持 OAuth 第三方登录及哪吒协议兼容。

## 文档与可扩展生态

完整部署指南、服务端/探针全部命令行参数与 FAQ 见 **[docs/GUIDE.md](./docs/GUIDE.md)**；扩展能力配套文档与可运行示例位于 `docs/` 与 `examples/`：

| 能力 | 说明 | 文档与示例 |
|---|---|---|
| 完整使用教程与参数参考 | 部署方式、Server/Agent 全部 CLI 参数、内网中继组网、日常运维技巧与 FAQ。 | [docs/GUIDE.md](./docs/GUIDE.md) |
| 品牌、背景与虚拟角色 | 后台配置 `logo_url`、`primary_color`、`custom_css`、公开页图片/视频背景（含模糊与遮罩）及状态联动角色 **Beca**，支持上传自定义视觉素材（`POST /api/v1/branding/assets`），仅作用于公开看板，不影响 `/admin` 后台。 | [docs/THEMES.md](./docs/THEMES.md) |
| 外部主题包 | 扫描 `<dataDir>/themes/<id>/theme.json` 并挂载 `/themes/{id}/*`，切换后由 `/` 直接渲染，后台与 API 路径严格隔离。 | [docs/THEMES.md](./docs/THEMES.md)、[examples/themes/terminal-green/](./examples/themes/terminal-green/) |
| Agent 自定义指标 | Agent 定时读取 `collectors.d/` 中的 `*.json` 文本文件或执行脚本，将指标写入 `live.ext`，支持配置 `ext:<key>` 告警规则。 | [docs/COLLECTORS.md](./docs/COLLECTORS.md)、[examples/collectors/](./examples/collectors/) |
| 事件 Hook 总线 | 订阅 `node.enroll`、`node.offline`、`alert.firing`、`alert.resolved`、`traffic.quota_exceeded`，附带 `X-Beacon-Signature`（HMAC-SHA256）签名、最多 3 次指数退避重试与投递日志。 | [docs/HOOKS.md](./docs/HOOKS.md)、[examples/hooks/receiver.go](./examples/hooks/receiver.go) |
| 只读 API Token | 签发带作用域（`nodes:read`、`metrics:read`、`probes:read`、`events:read`）的 Bearer Token，严格拒绝写操作，支持吊销与审计追踪。 | [docs/API_TOKENS.md](./docs/API_TOKENS.md) |

## 部署与接入

### 方式一：预编译 Release + 脚本安装（推荐，专为低配 Alpine / Linux 小鸡优化）

项目已配置 `.github/workflows/release.yml` 自动构建工作流。推送版本标签（例如 `git tag v2.4.0 && git push origin v2.4.0`）或在 GitHub Actions 手动触发后，会自动编译并发布全平台静态二进制（`CGO_ENABLED=0`，无 glibc 依赖，原生兼容 **Alpine Linux musl** 与 Debian/Ubuntu/CentOS）及 `checksums.txt`（另在 `deploy/` 目录提供 Docker 与反向代理参考配置）。

仓库根目录的 `install.sh` 采用纯 POSIX `sh` 编写（无需 `bash`），自动识别 `OpenRC`（Alpine）与 `systemd`（Debian/Ubuntu/CentOS），自动完成架构识别、SHA-256 校验及系统常驻服务注册：

1. **下载 `install.sh` 到目标服务器**（国内服务器可先设置 `export GH_PROXY=https://gh-proxy.com/` 加速拉取脚本与 Release 资产）：
   ```sh
   # 海外服务器（GitHub 直连）
   curl -fsSL https://raw.githubusercontent.com/DexZane/Beacon/main/install.sh -o install.sh
   # 或使用 wget：
   # wget -qO install.sh https://raw.githubusercontent.com/DexZane/Beacon/main/install.sh

   # 国内服务器（通过镜像加速）
   export GH_PROXY=https://gh-proxy.com/
   curl -fsSL ${GH_PROXY}https://raw.githubusercontent.com/DexZane/Beacon/main/install.sh -o install.sh
   ```

2. **安装控制面服务端（Server）**：
   ```sh
   sh install.sh server --addr :8080 --data /var/lib/beacon
   ```
   打开 `http://<你的服务器IP>:8080` 完成 `/setup` 首次初始化并获取注册密钥（若使用 NAT 端口映射，请使用映射后的外部端口访问）。
3. **接入被控节点探针（Agent）**（也可直接在面板「配置与安全 -> 节点接入」一键生成并复制）：
   ```sh
   sh install.sh agent --server http://<控制面地址>:8080 --token <ENROLL_TOKEN> --group prod --tags alpine,edge
   ```
   按需附加原生采集参数：`--docker`、`--services nginx,docker`、`--thermal`。
4. **常用服务管理与卸载**：
   - Alpine (OpenRC)：`rc-service beacon-agent status` / `tail -f /var/log/beacon-agent.log`
   - Debian/Ubuntu (systemd)：`systemctl status beacon-agent` / `journalctl -u beacon-agent -f`
   - 卸载服务：`sh install.sh uninstall agent`（或 `server` / `all`）

### 方式二：手动运行单二进制

> 限制条件：系统完成首次初始化前，除 `GET /api/v1/bootstrap` 与 `POST /api/v1/setup` 外的全部业务接口均返回 `503 NOT_INITIALIZED`，探针连接也会被拒绝。

1. 启动控制面服务端（如需快速体验，可附加 `-demo` 或设置 `BEACON_DEMO=1` 进入只读演示沙盒模式）：
   ```sh
   ./bin/beacon-server -addr :8080 -data ./data
   ```
2. 在浏览器访问 `http://localhost:8080`。页面自动跳转至 `/setup` 首次初始化向导。
3. 输入站点名称、默认公开视图风格、管理员账号及不少于 8 位的管理员密码，提交表单完成初始化。初始化完成后，系统自动登录后台并锁定 `/api/v1/setup` 接口。
4. 在后台「节点接入」或「安全与密钥」获取注册密钥并手动启动探针：
   ```sh
   ./bin/beacon-agent -server http://localhost:8080 -token <ENROLL_TOKEN> -group prod -tags asia,edge
   ```
   探针首次握手成功后，会将服务端签发的节点专属持久密钥保存至 `~/.beacon-agent.json`（使用脚本安装时保存于 `/etc/beacon/agent.json`，权限 `0600`）。后续重启探针将直接使用该持久密钥重连；即使在后台轮换注册密钥，已接入节点也不会断开。

## 源码编译（可选）

需要自行编译时需准备 Go 1.26+ 与 Node.js 20+：

```sh
cd web && npm install && npm run build && cd ..
CGO_ENABLED=0 go build -o bin/beacon-server ./cmd/server
CGO_ENABLED=0 go build -o bin/beacon-agent ./cmd/agent
```

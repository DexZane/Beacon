# 外部主题包开发指南

本文档说明Beacon外部主题包的目录规范、清单格式、公开API契约与安全边界。

## 概述

Beacon通过静态文件目录加载外部主题包，不依赖Go原生插件，保持单二进制与零CGO部署。管理员可在后台「系统与审计」中将`public_view_mode`切换为内置主题（`minimal`、`spatial`）或已发现的外部主题ID。

此外，站点品牌设置（`logo_url`、`primary_color`、`custom_css`）可通过`GET /api/v1/bootstrap`读取，供主题在公开看板中复用。

## 目录结构

服务端在启动时扫描`<dataDir>/themes/`目录（默认`./data/themes/`）。每个外部主题占用一个独立子目录，目录名必须与清单中的`id`一致：

```text
data/
  themes/
    terminal-green/
      theme.json
      index.html
      assets/          # 可选，任意静态资源
        style.css
        app.js
```

## 清单文件（`theme.json`）

每个主题根目录必须包含`theme.json`。如果缺少该文件或JSON解析失败，服务端将跳过该目录。

### 字段规范

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | `string` | 是 | 主题唯一标识。仅允许匹配`^[a-zA-Z0-9_-]{1,64}$`，且不能与内置ID（`minimal`、`spatial`）重名。 |
| `name` | `string` | 是 | 后台与选择器中显示的主题名称。 |
| `version` | `string` | 是 | 主题语义化版本号，例如`1.0.0`。 |
| `author` | `string` | 否 | 作者名称或组织标识。 |
| `description` | `string` | 否 | 主题功能简述。 |
| `entry` | `string` | 否 | 入口HTML相对路径，默认为`index.html`。禁止包含`..`或绝对路径。 |

### 示例

```json
{
  "id": "terminal-green",
  "name": "Terminal Green",
  "version": "1.0.0",
  "author": "Beacon",
  "description": "单色终端风格公开状态看板示例主题。",
  "entry": "index.html"
}
```

## 路由与资源加载

1. **主题发现**：后台与客户端通过`GET /api/v1/themes`获取可用主题列表。返回结构为`ApiResponse[ThemeInfo[]]`，每项包含`id`、`name`、`version`、`author`、`description`、`entry`、`builtin`（内置主题为`true`，外部主题为`false`）。
2. **入口路由**：当`SiteSettings.public_view_mode`设置为某个外部主题ID时，访问`GET /`直接返回该主题的`entry`文件。
3. **静态资源**：主题目录下的静态资源挂载在`/themes/{id}/*`。主题HTML引用本地脚本、样式或图片时，请使用`/themes/<id>/...`前缀或相对路径。
4. **路径遍历防护**：服务端校验所有资源路径位于`<dataDir>/themes/<id>/`目录内部。包含`..`或符号链接越界的请求将被拒绝。

## 公开API与实时流契约

外部主题仅消费Beacon公开接口与实时WebSocket流。所有HTTP接口返回统一封包：

```json
{
  "ok": true,
  "data": {},
  "error": null
}
```

### 1.站点引导信息：`GET /api/v1/bootstrap`

返回站点元数据与当前会话状态：

```json
{
  "ok": true,
  "data": {
    "initialized": true,
    "authenticated": false,
    "site": {
      "site_name": "Beacon",
      "description": "",
      "public_view_mode": "terminal-green",
      "mask_ip_on_public": true,
      "mask_billing_on_public": true,
      "report_interval_ms": 2000,
      "logo_url": "",
      "primary_color": "#10b981",
      "custom_css": "",
      "bg_type": "video",
      "bg_url": "/branding/kyoto-bg.mp4",
      "bg_poster_url": "/branding/kyoto-bg-poster.jpg",
      "bg_blur": 4,
      "bg_overlay_opacity": 35,
      "mascot_enabled": true,
      "mascot_name": "Beca",
      "mascot_normal_url": "/branding/beca-normal.webp",
      "mascot_warning_url": "/branding/beca-warning.webp",
      "mascot_offline_url": "/branding/beca-offline.webp",
      "mascot_night_url": "/branding/beca-night.webp",
      "mascot_greeting": ""
    },
    "version": "v2.0.0"
  },
  "error": null
}
```

### 2.节点列表：`GET /api/v1/nodes`

返回全部节点状态与实时快照。未登录访客访问时，服务端根据`mask_ip_on_public`与`mask_billing_on_public`自动脱敏IP与账单字段。

节点对象常用字段：

- 基本信息：`id`、`name`、`group`、`tags`、`region`、`os`、`arch`、`status`（`online`、`grace`、`offline`、`muted`）
- 硬件规格：`cpu_cores`、`mem_total`、`disk_total`
- 流量配额：`traffic_limit`、`quota_used`、`quota_pct`、`period_in`、`period_out`
- 实时快照（`live`）：`ts`、`cpu`、`ram_used`、`disk_used`、`net_in_bps`、`net_out_bps`、`load1`、`uptime`、`ext`（自定义扩展指标映射表）

### 3.历史指标与拨测（按需调用）

- 节点历史指标：`GET /api/v1/nodes/{id}/metrics?range=1h`（支持`1h`、`6h`、`24h`、`7d`）
- 节点拨测序列：`GET /api/v1/nodes/{id}/probes?range=1h`

### 4.实时流：`GET /ws/stream`

建立同源WebSocket连接后，服务端按采集周期推送`snapshot`消息：

```json
{
  "type": "snapshot",
  "ts": 1765113600,
  "nodes": [
    {
      "id": "node-1",
      "status": "online",
      "quota_used": 1073741824,
      "quota_pct": 10.5,
      "period_in": 536870912,
      "period_out": 536870912,
      "synced_version": 3,
      "last_seen_at": 1765113600,
      "live": {
        "ts": 1765113600,
        "cpu": 12.4,
        "ram_used": 1048576000,
        "disk_used": 8589934592,
        "net_in_bps": 102400,
        "net_out_bps": 204800,
        "load1": 0.42,
        "uptime": 86400,
        "ext": {
          "gpu_temp": {
            "value": 54.0,
            "unit": "C",
            "label": "GPU Temperature",
            "group": "hardware"
          }
        }
      }
    }
  ]
}
```

客户端应在连接断开后执行指数退避重连，并在收到`snapshot`帧时按`id`增量合并本地节点列表。

## 安装与启用步骤

前置条件：已部署Beacon服务端，且明确数据目录路径（下例为`./data`）。

1. 将示例主题复制到数据目录的`themes`子目录：
   ```sh
   mkdir -p ./data/themes
   cp -r examples/themes/terminal-green ./data/themes/terminal-green
   ```
2. 确认`./data/themes/terminal-green/theme.json`与`index.html`存在且服务端进程具备只读权限。
3. 登录管理后台`/admin`，进入「系统与审计」。
4. 在公开看板视图选择器中选择`Terminal Green`并保存设置。
5. 访问根路径`/`验证外部主题渲染与实时数据更新。

## 安全须知

> **警告**：外部主题会在公开页面`/`的同源上下文中执行自定义HTML与JavaScript。如果安装了不可信主题，攻击者可能利用跨站脚本（XSS）读取同源信息或发起恶意请求。

遵守以下安全规则：

1. 仅安装来源可信且经过代码审计的主题包。
2. 在主题代码中渲染节点名称、分组、标签和扩展指标时，始终使用`textContent`或HTML转义，禁止直接拼接`innerHTML`。
3. 服务端将`/admin*`、`/setup*`、`/api/*`、`/ws/*`与`/install.sh`路径严格隔离至内置控制面，外部主题无法接管后台路由。
4. 站点`custom_css`仅作用于公开视图，不影响`/admin`后台界面。

# 只读API Token使用指南

本文档说明Beacon只读API Token的权限作用域、认证头格式、调用示例与吊销方式。

## 概述

只读API Token供外部脚本、第三方主题、CI流水线或监控聚合器读取Beacon数据，无需共享管理员密码或浏览器会话Cookie。

安全边界：

- 所有Token均为严格只读权限。使用API Token发起任何非`GET`或非`HEAD`请求（例如`POST`、`PUT`、`PATCH`、`DELETE`）时，服务端一律返回`403 Forbidden`。
- 服务端仅存储Token的哈希值与前缀（`prefix`）。完整明文Token（`bcn_api_<hex>`）仅在创建响应中返回一次，后续无法再次查看。
- Token的创建与吊销操作均自动写入系统审计日志。

## 认证方式

在HTTP请求中通过`Authorization`请求头传递Bearer Token：

```http
Authorization: Bearer bcn_api_<hex>
```

## 作用域（Scopes）

创建Token时必须至少选择一个作用域。调用接口时，如果Token缺少对应作用域、已过期或已吊销，服务端将拒绝请求。

| 作用域 | 允许访问的只读接口 |
|---|---|
| `nodes:read` | `GET /api/v1/nodes`、`GET /api/v1/nodes/{id}` |
| `metrics:read` | `GET /api/v1/nodes/{id}/metrics` |
| `probes:read` | `GET /api/v1/probes`、`GET /api/v1/nodes/{id}/probes`、`GET /api/v1/probes/{id}/matrix` |
| `events:read` | `GET /api/v1/alerts/events`、`GET /api/v1/nodes/{id}/timeline` |

## 管理接口

以下接口仅允许通过管理员会话（Cookie）调用，不支持使用只读API Token调用。

### 1.列出Token：`GET /api/v1/tokens`

返回全部Token的元数据数组（不含明文Token）：

```json
{
  "ok": true,
  "data": [
    {
      "id": "tok_1",
      "name": "grafana-poller",
      "prefix": "bcn_api_9f4a2c1b",
      "scopes": ["nodes:read", "metrics:read"],
      "expires_at": 1772889600,
      "last_used_at": 1765113600,
      "revoked": false,
      "created_at": 1765110000
    }
  ],
  "error": null
}
```

### 2.创建Token：`POST /api/v1/tokens`

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | `string` | 是 | Token标识名称，用于审计与列表区分。 |
| `scopes` | `string[]` | 是 | 作用域列表，取自`nodes:read`、`metrics:read`、`probes:read`、`events:read`。 |
| `expires_in_days` | `int` | 否 | 有效天数。省略或为`0`时表示永不过期。 |

创建成功返回HTTP`201 Created`：

```json
{
  "ok": true,
  "data": {
    "token": {
      "id": "tok_1",
      "name": "grafana-poller",
      "prefix": "bcn_api_9f4a2c1b",
      "scopes": ["nodes:read", "metrics:read"],
      "expires_at": 1772889600,
      "last_used_at": 0,
      "revoked": false,
      "created_at": 1765110000
    },
    "raw_token": "bcn_api_9f4a2c1b..."
  },
  "error": null
}
```

### 3.吊销Token：`DELETE /api/v1/tokens/{id}`

立即吊销指定Token。返回示例：

```json
{
  "ok": true,
  "data": {
    "revoked": "tok_1"
  },
  "error": null
}
```

## curl调用示例

前置条件：已在管理后台「系统与审计」中创建只读API Token并保存`raw_token`值。

### 查询节点列表（需`nodes:read`）

```sh
curl -sS \
  -H "Authorization: Bearer bcn_api_your_token_here" \
  "https://beacon.example.com/api/v1/nodes"
```

### 查询单节点历史指标（需`metrics:read`）

```sh
curl -sS \
  -H "Authorization: Bearer bcn_api_your_token_here" \
  "https://beacon.example.com/api/v1/nodes/node_1/metrics?range=1h"
```

### 查询拨测延迟矩阵（需`probes:read`）

```sh
curl -sS \
  -H "Authorization: Bearer bcn_api_your_token_here" \
  "https://beacon.example.com/api/v1/probes/probe_1/matrix?range=1h"
```

### 查询告警事件（需`events:read`）

```sh
curl -sS \
  -H "Authorization: Bearer bcn_api_your_token_here" \
  "https://beacon.example.com/api/v1/alerts/events"
```

### 写操作拒绝验证

使用只读Token尝试调用写接口将收到`403 Forbidden`：

```sh
curl -i -X PATCH \
  -H "Authorization: Bearer bcn_api_your_token_here" \
  -H "Content-Type: application/json" \
  -d '{"site_name":"test"}' \
  "https://beacon.example.com/api/v1/settings"
```

## 吊销与轮换建议

1. 按最小权限原则为每个外部集成创建独立Token，仅授予必需的`scopes`。
2. 为非长期服务设置`expires_in_days`过期时间。
3. 发现Token泄漏时，立即在后台「系统与审计」或通过`DELETE /api/v1/tokens/{id}`吊销该Token，并核查审计日志中的使用记录。

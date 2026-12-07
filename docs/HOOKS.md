# 事件Hook总线开发指南

本文档说明Beacon事件Hook总线的事件类型、HTTP投递格式、HMAC-SHA256签名校验方法、重试策略与管理接口。

## 概述

Beacon提供异步事件Hook总线，用于将节点生命周期、告警状态变化与流量配额事件以HTTP POST请求推送至外部系统（例如工单系统、自动化编排器或内部通知网关）。

Hook密钥在服务端数据库中采用AES-GCM加密存储（复用`data/secret.key`），接口响应仅返回`has_secret`布尔标志，不回显明文密钥。

## 支持的事件类型

| 事件名 | 触发时机 |
|---|---|
| `node.enroll` | 新节点首次完成自注册握手时触发。 |
| `node.offline` | 在线节点进入`offline`状态时触发。 |
| `alert.firing` | 告警规则条件满足并产生新告警时触发。 |
| `alert.resolved` | 活跃告警恢复时触发。 |
| `traffic.quota_exceeded` | 节点当期流量使用达到或超过配额上限时触发。 |
| `hook.test` | 管理员调用测试接口`POST /api/v1/hooks/{id}/test`时发送。 |

## 请求头与JSON封包

### HTTP请求头

| 请求头 | 说明 |
|---|---|
| `Content-Type` | 固定为`application/json`。 |
| `X-Beacon-Event` | 本次投递的事件类型，例如`alert.firing`。 |
| `X-Beacon-Delivery` | 本次投递的唯一ID，与JSON封包中的`id`一致，可用于接收端幂等去重。 |
| `X-Beacon-Signature` | 当Hook配置了`secret`时附带，格式为`sha256=<hex_hmac_sha256>`。未配置密钥时不发送该头。 |

### JSON封包格式

```json
{
  "id": "dlv_01j9x...",
  "event": "alert.firing",
  "timestamp": 1765113600,
  "data": {
    "rule_id": "rule_1",
    "rule_name": "GPU高温告警",
    "node_id": "node_1",
    "node_name": "gpu-sh-01",
    "status": "firing",
    "value": 85.0,
    "message": "ext:gpu_temp > 80"
  }
}
```

字段说明：

- `id`（`string`）：投递唯一标识。
- `event`（`string`）：事件类型名称。
- `timestamp`（`int64`）：事件产生时的Unix秒级时间戳。
- `data`（`object`）：随事件类型变化的结构化负载。

## HMAC-SHA256签名校验

> **警告**：在验证签名之前，必须读取原始HTTP请求体字节流，禁止对JSON重新序列化后再计算摘要。

接收端按以下步骤校验请求真实性：

1. 读取原始HTTP请求体字节数组`rawBody`。
2. 读取请求头`X-Beacon-Signature`，检查其前缀是否为`sha256=`。如果缺少该头或前缀不匹配，返回`401 Unauthorized`。
3. 使用共享密钥`secret`对`rawBody`计算HMAC-SHA256摘要，并编码为小写十六进制字符串，拼接为`sha256=<hex>`。
4. 使用恒定时间比较函数（例如Go的`hmac.Equal`或Python的`hmac.compare_digest`）比对计算值与请求头值。
5. 校验通过后再解析JSON并执行业务逻辑。

完整可运行的Go接收端示例见[receiver.go](../examples/hooks/receiver.go)。

## 重试策略与投递日志

- **成功判定**：接收端返回HTTP`2xx`状态码视为投递成功。
- **重试次数**：当网络失败或接收端返回非`2xx`状态码时，服务端执行指数退避重试，最多尝试3次。
- **异步隔离**：Hook投递在后台异步执行，不阻塞遥测采集与告警引擎主循环。
- **投递记录**：每次投递完成后写入`hook_deliveries`表，记录`status_code`、`success`、`attempts`、`error`与`duration_ms`。

## 管理API

以下接口均需要管理员会话认证（Cookie）。

| 方法与路径 | 说明 | 请求体/查询参数 |
|---|---|---|
| `GET /api/v1/hooks` | 列出全部事件Hook | 无 |
| `POST /api/v1/hooks` | 创建事件Hook | `{"name":"ops","url":"https://...","events":["alert.firing"],"secret":"...","enabled":true}` |
| `PUT /api/v1/hooks/{id}` | 更新事件Hook（`secret`留空保留原密钥） | `{"name":"...","url":"...","events":[...],"secret":"","enabled":true}` |
| `DELETE /api/v1/hooks/{id}` | 删除事件Hook及其投递日志 | 无 |
| `POST /api/v1/hooks/{id}/test` | 发送`hook.test`测试事件并返回投递结果 | 无 |
| `GET /api/v1/hooks/{id}/deliveries` | 查询近期投递日志 | `?limit=50` |

### `EventHook`对象示例

```json
{
  "id": "hook_1",
  "name": "Ops Webhook",
  "url": "https://hooks.example.com/beacon",
  "events": ["node.offline", "alert.firing", "alert.resolved"],
  "has_secret": true,
  "enabled": true,
  "created_at": 1765110000,
  "updated_at": 1765110000
}
```

### `HookDelivery`对象示例

```json
{
  "id": "dlv_1",
  "hook_id": "hook_1",
  "event": "hook.test",
  "status_code": 200,
  "success": true,
  "attempts": 1,
  "duration_ms": 28,
  "created_at": 1765113600
}
```

## 运行示例接收端

1. 启动示例Go接收端并指定签名密钥：
   ```sh
   go run ./examples/hooks/receiver.go -addr :9090 -secret my-shared-secret
   ```
2. 在Beacon后台创建事件Hook，将URL设为`http://127.0.0.1:9090/hook`，将Secret设为`my-shared-secret`。
3. 点击「测试」按钮或调用`POST /api/v1/hooks/{id}/test`。
4. 观察接收端终端输出，确认显示`signature verified`与`hook.test`事件负载。

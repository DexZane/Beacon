# Agent自定义指标采集规范

本文档说明Beacon Agent如何通过文本文件与可执行脚本采集自定义指标，并将其接入实时快照与告警规则。

## 概述

Beacon Agent支持扫描本地扩展采集目录，将自定义指标合并到心跳快照的`live.ext`字段。该机制无需重新编译Agent，适用于GPU温度、NVMe健康度、UPS负载、业务队列长度等扩展监控场景。

## 启动参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-collectors-dir` | `<state文件所在目录>/collectors.d`（未配置`-state`时为`/etc/beacon/collectors.d`） | 自定义指标文件与脚本目录。目录不存在时自动忽略，不影响主采集循环。 |
| `-collectors-interval` | `10s` | 扫描与执行外部脚本的最小时间间隔。间隔内复用上次采集缓存，避免每2秒重复执行脚本。 |

## 数据结构

服务端与Agent使用统一的`ExtMetric`结构：

```json
{
  "gpu_temp": {
    "value": 62.5,
    "unit": "C",
    "label": "GPU温度",
    "group": "hardware"
  }
}
```

### 字段说明

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `value` | `float64` | 是 | 指标数值。支持用于告警阈值比较。 |
| `unit` | `string` | 否 | 展示单位，例如`C`、`%`、`W`、`ms`。 |
| `label` | `string` | 否 | 界面展示名称。为空时默认显示指标键名。 |
| `group` | `string` | 否 | 指标分组标签，例如`hardware`、`storage`、`app`。 |

### 简写格式

文本文件与脚本输出也支持扁平键值格式`map[string]float64`：

```json
{
  "gpu_temp": 62.5,
  "ups_load_pct": 38.0
}
```

Agent读取时自动将其转换为`{"value": 62.5}`。

## 采集方式

Agent在每个扩展采集周期扫描`-collectors-dir`顶层文件（不递归子目录），按以下两类规则处理：

### 1.文本文件（`*.json`）

适用于由cron任务、系统守护进程或外部监控程序异步写入指标的场景。

- 文件扩展名必须为`.json`。
- 单个文件体积上限为64KB；超出上限时跳过该文件。
- 写入方应先写入临时文件再使用`mv`原子替换目标`.json`文件，避免Agent读取到半写入内容。

示例见[sample_textfile.json](../examples/collectors/sample_textfile.json)。

### 2.可执行脚本

适用于按采集周期即时查询硬件或服务状态的场景。

- 文件必须具备可执行权限（`chmod +x`）。
- 自动跳过以下文件：
  - 以`.`开头的隐藏文件
  - 扩展名为`.json`、`.md`、`.txt`、`.disabled`的文件
- 每个脚本的单次执行超时上限为5秒；超时后强制终止并忽略本次输出。
- 每个脚本的标准输出（`stdout`）读取上限为64KB。
- 脚本必须将合法JSON输出到`stdout`且以退出码`0`结束；日志或错误信息应输出到`stderr`。

示例见[gpu_temp.sh](../examples/collectors/gpu_temp.sh)。

## 指标键名规则与限制

- 指标键名（`key`）仅允许字母、数字、下划线、点号与连字符，匹配`^[a-zA-Z0-9_.-]{1,64}$`。
- 非法字符将被清洗或跳过；空键名与无效数值将被忽略。
- 如果多个文件输出相同键名，后处理的文件会覆盖先处理的值。建议为不同采集器添加明确前缀（例如`gpu_`、`ups_`、`redis_`）。
- 单个脚本失败、超时或输出畸形JSON时，Agent仅跳过该脚本，不影响其他脚本与基础系统指标上报。

## 配置告警规则

扩展指标随`LiveSnapshot.ext`上报后，可在后台节点详情抽屉的「扩展指标」区域查看，并在告警规则中使用`ext:<key>`作为指标名。

示例规则参数：

- `metric`: `ext:gpu_temp`
- `operator`: `gt`
- `threshold`: `80`
- `duration_sec`: `30`

当目标节点的`live.ext["gpu_temp"].value`连续30秒大于`80`时，告警引擎触发`alert.firing`事件；回落至阈值以内后触发`alert.resolved`事件。

## 部署示例

前置条件：节点已运行`beacon-agent`，且确认其`-collectors-dir`路径（下例为`/etc/beacon/collectors.d`）。

1. 创建扩展采集目录：
   ```sh
   mkdir -p /etc/beacon/collectors.d
   ```
2. 部署示例脚本并赋予可执行权限：
   ```sh
   cp examples/collectors/gpu_temp.sh /etc/beacon/collectors.d/gpu_temp.sh
   chmod 0755 /etc/beacon/collectors.d/gpu_temp.sh
   ```
3. 手动运行一次脚本，验证其标准输出为合法JSON：
   ```sh
   /etc/beacon/collectors.d/gpu_temp.sh
   ```
4. 等待一个`-collectors-interval`周期后，在管理后台打开该节点的详情抽屉，确认「扩展指标」已显示`GPU温度`。

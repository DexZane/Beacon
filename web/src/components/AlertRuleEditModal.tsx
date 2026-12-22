import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type {
  AlertMetric,
  AlertOperator,
  AlertRule,
  BuiltinAlertMetric,
  NodeItem,
  NotificationChannel,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
import { SelectorEditor } from "./SelectorEditor";

const EXT_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

interface AlertRuleEditModalProps {
  rule: AlertRule | null;
  nodes: NodeItem[];
  probes: ProbeTask[];
  channels: NotificationChannel[];
  onClose: () => void;
  onSave: (
    id: string,
    payload: {
      name: string;
      metric: AlertMetric;
      operator: AlertOperator;
      threshold: number;
      duration_sec: number;
      selector: SelectorRule;
      channel_ids: string[];
      probe_task_id?: string;
      notify_recovery: boolean;
      enabled: boolean;
    },
  ) => Promise<void>;
}

export function AlertRuleEditModal({
  rule,
  nodes,
  probes,
  channels,
  onClose,
  onSave,
}: AlertRuleEditModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [metricMode, setMetricMode] = useState<BuiltinAlertMetric | "ext">("cpu");
  const [extKey, setExtKey] = useState("");
  const [operator, setOperator] = useState<AlertOperator>("gte");
  const [threshold, setThreshold] = useState("85");
  const [durationSec, setDurationSec] = useState("30");
  const [probeTaskId, setProbeTaskId] = useState<string>("__all__");
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [notifyRecovery, setNotifyRecovery] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [selector, setSelector] = useState<SelectorRule>({ groups: [], tags: [] });

  const discoveredExtKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const n of nodes) {
      if (n.live?.ext) {
        for (const k of Object.keys(n.live.ext)) keys.add(k);
      }
    }
    return Array.from(keys).sort();
  }, [nodes]);

  useEffect(() => {
    if (!rule) return;
    setName(rule.name);
    if (rule.metric.startsWith("ext:")) {
      setMetricMode("ext");
      setExtKey(rule.metric.slice(4));
    } else {
      setMetricMode(rule.metric as BuiltinAlertMetric);
      setExtKey("");
    }
    setOperator(rule.operator);
    setThreshold(String(rule.threshold));
    setDurationSec(String(rule.duration_sec));
    setProbeTaskId(rule.probe_task_id || "__all__");
    setChannelIds([...(rule.channel_ids ?? [])]);
    setNotifyRecovery(rule.notify_recovery);
    setEnabled(rule.enabled);
    setSelector({
      groups: [...(rule.selector?.groups ?? [])],
      tags: [...(rule.selector?.tags ?? [])],
    });
  }, [rule]);

  const isProbeMetric =
    metricMode === "ping_loss" || metricMode === "ping_ms" || metricMode === "cert_days";
  const resolvedMetric: AlertMetric | null =
    metricMode === "ext"
      ? EXT_KEY_RE.test(extKey.trim())
        ? (`ext:${extKey.trim()}` as AlertMetric)
        : null
      : metricMode;

  const toggleChannel = (id: string) => {
    setChannelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rule || !name.trim() || !resolvedMetric) return;
    const threshNum = Number(threshold);
    if (Number.isNaN(threshNum)) return;
    setSaving(true);
    try {
      await onSave(rule.id, {
        name: name.trim(),
        metric: resolvedMetric,
        operator,
        threshold: threshNum,
        duration_sec: Math.max(0, Math.round(Number(durationSec) || 0)),
        selector,
        channel_ids: channelIds,
        probe_task_id: isProbeMetric && probeTaskId !== "__all__" ? probeTaskId : "",
        notify_recovery: notifyRecovery,
        enabled,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(rule)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>编辑告警规则 · {rule?.name}</DialogTitle>
          <DialogDescription>
            支持 9 类观测指标（含到期天数与扩展指标）、指定拨测任务与通知渠道路由
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs sm:px-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-muted-foreground">规则名称</span>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8 bg-surface/60 text-xs"
                  required
                />
              </label>
              <div className="space-y-1">
                <label htmlFor="alert-rule-metric" className="block text-muted-foreground">监控指标</label>
                <Select
                  value={metricMode}
                  onValueChange={(v) => setMetricMode(v as BuiltinAlertMetric | "ext")}
                >
                  <SelectTrigger id="alert-rule-metric" size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cpu">cpu (%)</SelectItem>
                    <SelectItem value="ram">ram (%)</SelectItem>
                    <SelectItem value="disk">disk (%)</SelectItem>
                    <SelectItem value="traffic_pct">traffic_pct (%)</SelectItem>
                    <SelectItem value="bandwidth_pct">bandwidth_pct (%)</SelectItem>
                    <SelectItem value="tcp_conns">tcp_conns (TCP 活跃连接)</SelectItem>
                    <SelectItem value="udp_conns">udp_conns (UDP 活跃会话)</SelectItem>
                    <SelectItem value="conntrack_pct">conntrack_pct (Conntrack 使用率 %)</SelectItem>
                    <SelectItem value="tcp_time_wait">tcp_time_wait (TIME_WAIT 连接数)</SelectItem>
                    <SelectItem value="ping_loss">ping_loss (%)</SelectItem>
                    <SelectItem value="ping_ms">ping_ms (ms)</SelectItem>
                    <SelectItem value="offline">offline (1)</SelectItem>
                    <SelectItem value="expire_days">expire_days (到期前天)</SelectItem>
                    <SelectItem value="cert_days">cert_days (SSL 剩余天)</SelectItem>
                    <SelectItem value="ext">ext:&lt;key&gt; (自定义指标)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {metricMode === "ext" && (
              <div className="space-y-1.5">
                <label className="block space-y-1">
                  <span className="text-muted-foreground">
                    自定义指标键名（提交为 ext:&lt;key&gt;，仅限字母/数字/._-）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded border border-border bg-surface px-2 py-1.5 font-mono-num text-xs text-muted-foreground">
                      ext:
                    </span>
                    <Input
                      value={extKey}
                      onChange={(e) => setExtKey(e.target.value)}
                      placeholder="例如 gpu_temp"
                      className="h-8 flex-1 bg-surface/60 font-mono-num text-xs"
                      required
                    />
                  </div>
                </label>
                {discoveredExtKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-xs text-muted-foreground">已发现指标:</span>
                    {discoveredExtKeys.map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setExtKey(k)}
                        className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-num text-xs text-muted-foreground hover:border-primary hover:text-primary"
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 min-[380px]:grid-cols-3 sm:gap-3">
              <div className="space-y-1">
                <label htmlFor="alert-rule-operator" className="block text-muted-foreground">比较符</label>
                <Select value={operator} onValueChange={(v) => setOperator(v as AlertOperator)}>
                  <SelectTrigger id="alert-rule-operator" size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gte">≥ (gte)</SelectItem>
                    <SelectItem value="gt">&gt; (gt)</SelectItem>
                    <SelectItem value="lte">≤ (lte)</SelectItem>
                    <SelectItem value="lt">&lt; (lt)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <label className="space-y-1">
                <span className="text-muted-foreground">
                  {metricMode === "expire_days" || metricMode === "cert_days"
                    ? "提前预警天数"
                    : "阈值"}
                </span>
                <Input
                  type="number"
                  step="any"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  className="h-8 bg-surface/60 font-mono-num text-xs"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">防抖持续 (秒)</span>
                <Input
                  type="number"
                  min="0"
                  value={durationSec}
                  onChange={(e) => setDurationSec(e.target.value)}
                  className="h-8 bg-surface/60 font-mono-num text-xs"
                />
              </label>
            </div>

            {isProbeMetric && (
              <div className="block space-y-1">
                <label htmlFor="alert-rule-probe-task" className="block text-muted-foreground">关联探测任务（可选，留空按节点全部任务聚合）</label>
                <Select value={probeTaskId} onValueChange={setProbeTaskId}>
                  <SelectTrigger id="alert-rule-probe-task" size="sm" className="w-full bg-surface/60 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">全部探测任务聚合</SelectItem>
                    {probes.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} ({p.kind.toUpperCase()} · {p.target})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2 border-t border-border-subtle pt-4">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">绑定通知渠道（不选则默认发往全部已启用渠道）</span>
                {channelIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setChannelIds([])}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    重置为全部
                  </button>
                )}
              </div>
              {channels.length === 0 ? (
                <div className="rounded border border-border-subtle bg-surface/50 px-3 py-2 text-xs text-muted-foreground">
                  暂无通知渠道，规则触发后将仅记录在告警事件流中
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {channels.map((ch) => (
                    <label
                      key={ch.id}
                      className="flex cursor-pointer items-center gap-2 rounded border border-border bg-surface/50 px-3 py-2 hover:border-primary/40"
                    >
                      <Checkbox
                        aria-label={`绑定通知渠道 ${ch.name}`}
                        checked={channelIds.includes(ch.id)}
                        onCheckedChange={() => toggleChannel(ch.id)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{ch.name}</div>
                        <div className="truncate font-mono-num text-xs text-muted-foreground">
                          {ch.kind.toUpperCase()} · {ch.target_hint}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t border-border-subtle pt-4">
              <SelectorEditor value={selector} onChange={setSelector} nodes={nodes} />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-md border border-border bg-surface/50 px-3.5 py-2.5">
                <div>
                  <div className="font-medium">恢复通知</div>
                  <div className="text-xs text-muted-foreground">告警恢复时推送通知</div>
                </div>
                <Switch
                  aria-label="告警恢复时推送通知"
                  checked={notifyRecovery}
                  onCheckedChange={setNotifyRecovery}
                />
              </div>
              <div className="flex items-center justify-between rounded-md border border-border bg-surface/50 px-3.5 py-2.5">
                <div>
                  <div className="font-medium">启用规则</div>
                  <div className="text-xs text-muted-foreground">参与实时阈值评估</div>
                </div>
                <Switch
                  aria-label="启用告警规则"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={saving}
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              {saving ? "保存中..." : "保存规则"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

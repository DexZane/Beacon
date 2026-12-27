import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import {
  FormField,
  FormInputField,
  FormSelectField,
} from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SelectItem } from "@/components/ui/select";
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
import { useDiscoveredExtKeys } from "../stores/telemetryStore";
import { SelectorEditor } from "./SelectorEditor";

const EXT_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

interface AlertRuleEditModalProps {
  rule: AlertRule | null;
  nodes?: NodeItem[];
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
  const [nameError, setNameError] = useState<string | null>(null);
  const [extKeyError, setExtKeyError] = useState<string | null>(null);
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const extKeyRef = useRef<HTMLInputElement>(null);
  const thresholdRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "alert-rule-edit-server-error";

  const storeDiscoveredExtKeys = useDiscoveredExtKeys();
  const discoveredExtKeys = useMemo(() => {
    if (!nodes) return storeDiscoveredExtKeys;
    const keys = new Set<string>();
    for (const n of nodes) {
      if (n.live?.ext) {
        for (const k of Object.keys(n.live.ext)) keys.add(k);
      }
    }
    return Array.from(keys).sort();
  }, [nodes, storeDiscoveredExtKeys]);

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
    setNameError(null);
    setExtKeyError(null);
    setThresholdError(null);
    setSubmitError(null);
  }, [rule]);

  const isProbeMetric =
    metricMode === "ping_loss" || metricMode === "ping_ms" || metricMode === "cert_days";

  const toggleChannel = (id: string) => {
    setChannelIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rule) return;
    setSubmitError(null);

    const nextNameErr = !name.trim() ? "请输入告警规则名称" : null;
    const cleanExtKey = extKey.trim();
    const nextExtKeyErr =
      metricMode === "ext" && !EXT_KEY_RE.test(cleanExtKey)
        ? "请输入有效的自定义指标键名（仅限字母、数字、._-）"
        : null;
    const thresholdTrimmed = threshold.trim();
    const threshNum = thresholdTrimmed === "" ? Number.NaN : Number(thresholdTrimmed);
    const nextThresholdErr = Number.isNaN(threshNum) ? "请输入有效的阈值数字" : null;

    setNameError(nextNameErr);
    setExtKeyError(nextExtKeyErr);
    setThresholdError(nextThresholdErr);

    if (nextNameErr || nextExtKeyErr || nextThresholdErr) {
      if (nextNameErr) {
        nameRef.current?.focus();
      } else if (nextExtKeyErr) {
        extKeyRef.current?.focus();
      } else {
        thresholdRef.current?.focus();
      }
      return;
    }

    const resolvedMetric: AlertMetric =
      metricMode === "ext" ? (`ext:${cleanExtKey}` as AlertMetric) : metricMode;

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
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "更新告警规则失败");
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

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs sm:px-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormInputField
                id="alert-rule-edit-name"
                ref={nameRef}
                containerClassName="space-y-1"
                label="规则名称"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                  if (submitError) setSubmitError(null);
                }}
                error={nameError}
                aria-describedby={submitError ? submitErrorId : undefined}
                className="h-8 bg-surface/60 text-xs"
                required
              />
              <FormSelectField
                id="alert-rule-metric"
                containerClassName="space-y-1"
                label="监控指标"
                value={metricMode}
                onValueChange={(v) => {
                  const next = v as BuiltinAlertMetric | "ext";
                  setMetricMode(next);
                  if (next !== "ext" && extKeyError) setExtKeyError(null);
                }}
                triggerSize="sm"
                triggerClassName="bg-surface/60 font-mono-num text-xs"
              >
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
              </FormSelectField>
            </div>

            {metricMode === "ext" && (
              <div className="space-y-1.5">
                <FormField
                  id="alert-rule-edit-ext-key"
                  label="自定义指标键名（提交为 ext:<key>，仅限字母/数字/._-）"
                  error={extKeyError}
                  className="space-y-1"
                >
                  {(field) => (
                    <div className="flex items-center gap-1.5">
                      <span className="rounded border border-border bg-surface px-2 py-1.5 font-mono-num text-xs text-muted-foreground">
                        ext:
                      </span>
                      <Input
                        id={field.id}
                        ref={extKeyRef}
                        value={extKey}
                        onChange={(e) => {
                          setExtKey(e.target.value);
                          if (extKeyError) setExtKeyError(null);
                          if (submitError) setSubmitError(null);
                        }}
                        placeholder="例如 gpu_temp"
                        aria-invalid={field.ariaInvalid}
                        aria-describedby={
                          [field.ariaDescribedBy, submitError ? submitErrorId : undefined]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                        className="h-8 flex-1 bg-surface/60 font-mono-num text-xs"
                        required
                      />
                    </div>
                  )}
                </FormField>
                {discoveredExtKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">已发现指标:</span>
                    {discoveredExtKeys.map((k) => (
                      <Button
                        key={k}
                        type="button"
                        variant="chip"
                        size="xs"
                        onClick={() => {
                          setExtKey(k);
                          if (extKeyError) setExtKeyError(null);
                        }}
                        className="rounded px-2 font-mono-num"
                      >
                        {k}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 min-[380px]:grid-cols-3 sm:gap-3">
              <FormSelectField
                id="alert-rule-operator"
                containerClassName="space-y-1"
                label="比较符"
                value={operator}
                onValueChange={(v) => setOperator(v as AlertOperator)}
                triggerSize="sm"
                triggerClassName="bg-surface/60 font-mono-num text-xs"
              >
                <SelectItem value="gte">≥ (gte)</SelectItem>
                <SelectItem value="gt">&gt; (gt)</SelectItem>
                <SelectItem value="lte">≤ (lte)</SelectItem>
                <SelectItem value="lt">&lt; (lt)</SelectItem>
              </FormSelectField>
              <FormInputField
                id="alert-rule-edit-threshold"
                ref={thresholdRef}
                containerClassName="space-y-1"
                label={
                  metricMode === "expire_days" || metricMode === "cert_days"
                    ? "提前预警天数"
                    : "阈值"
                }
                type="number"
                step="any"
                value={threshold}
                onChange={(e) => {
                  setThreshold(e.target.value);
                  if (thresholdError) setThresholdError(null);
                  if (submitError) setSubmitError(null);
                }}
                error={thresholdError}
                aria-describedby={submitError ? submitErrorId : undefined}
                required
                className="h-8 bg-surface/60 font-mono-num text-xs"
              />
              <FormInputField
                id="alert-rule-edit-duration"
                containerClassName="space-y-1"
                label="防抖持续 (秒)"
                type="number"
                min="0"
                value={durationSec}
                onChange={(e) => setDurationSec(e.target.value)}
                className="h-8 bg-surface/60 font-mono-num text-xs"
              />
            </div>

            {isProbeMetric && (
              <FormSelectField
                id="alert-rule-probe-task"
                containerClassName="space-y-1"
                label="关联探测任务（可选，留空按节点全部任务聚合）"
                value={probeTaskId}
                onValueChange={setProbeTaskId}
                triggerSize="sm"
                triggerClassName="bg-surface/60 text-xs"
              >
                <SelectItem value="__all__">全部探测任务聚合</SelectItem>
                {probes.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} ({p.kind.toUpperCase()} · {p.target})
                  </SelectItem>
                ))}
              </FormSelectField>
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

            {submitError && (
              <Alert
                id={submitErrorId}
                variant="destructive"
                role="alert"
                className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
              >
                <AlertDescription className="text-xs text-error">
                  {submitError}
                </AlertDescription>
              </Alert>
            )}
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

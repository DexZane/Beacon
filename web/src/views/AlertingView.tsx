import { useMemo, useState } from "react";
import { Pencil, ShieldAlert, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AnimatedGroup } from "@/components/ui/animated-group";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NumberTicker } from "@/components/ui/number-ticker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  createAlertRule,
  deleteAlertRule,
  resolveAlertEvent,
  toggleAlertRule,
  updateAlertRule,
} from "../api/client";
import { AlertRuleEditModal } from "../components/AlertRuleEditModal";
import { NotificationChannelsCard } from "../components/NotificationChannelsCard";
import { SelectorEditor } from "../components/SelectorEditor";
import type {
  AlertEvent,
  AlertMetric,
  AlertOperator,
  AlertRule,
  NodeItem,
  NotificationChannel,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
import { formatDateTime } from "../utils/format";

interface AlertingViewProps {
  nodes: NodeItem[];
  probes: ProbeTask[];
  rules: AlertRule[];
  channels: NotificationChannel[];
  events: AlertEvent[];
  onRulesChange: (updater: (prev: AlertRule[]) => AlertRule[]) => void;
  onChannelsChange: (
    updater: (prev: NotificationChannel[]) => NotificationChannel[],
  ) => void;
  onEventsChange: (updater: (prev: AlertEvent[]) => AlertEvent[]) => void;
  onSelectNode: (id: string) => void;
  onToggleMute: (nodeId: string) => void;
}

export function AlertingView({
  nodes,
  probes,
  rules,
  channels,
  events,
  onRulesChange,
  onChannelsChange,
  onEventsChange,
  onSelectNode,
  onToggleMute,
}: AlertingViewProps) {
  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleMetric, setNewRuleMetric] = useState<AlertMetric>("cpu");
  const [newRuleOp, setNewRuleOp] = useState<AlertOperator>("gte");
  const [newRuleThreshold, setNewRuleThreshold] = useState("85");
  const [newRuleDuration, setNewRuleDuration] = useState("30");
  const [newRuleProbeId, setNewRuleProbeId] = useState<string>("__all__");
  const [newRuleChannelIds, setNewRuleChannelIds] = useState<string[]>([]);
  const [newRuleSelector, setNewRuleSelector] = useState<SelectorRule>({
    groups: [],
    tags: [],
  });
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null);

  const nowUnix = Math.floor(Date.now() / 1000);
  const firingEvents = useMemo(
    () => events.filter((e) => e.status === "firing"),
    [events],
  );
  const mutedCount = nodes.filter((n) => n.muted_until > nowUnix).length;
  const channelMap = useMemo(
    () => new Map(channels.map((c) => [c.id, c.name])),
    [channels],
  );
  const probeMap = useMemo(
    () => new Map(probes.map((p) => [p.id, p.name])),
    [probes],
  );

  const isProbeMetric = newRuleMetric === "ping_loss" || newRuleMetric === "ping_ms";

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRuleName.trim()) {
      toast.warning("请输入告警规则名称");
      return;
    }
    const threshold = Number(newRuleThreshold);
    const durationSec = Math.max(0, Number(newRuleDuration) || 0);
    if (Number.isNaN(threshold)) {
      toast.warning("请输入有效的阈值数字");
      return;
    }
    try {
      const rule = await createAlertRule({
        name: newRuleName.trim(),
        metric: newRuleMetric,
        operator: newRuleOp,
        threshold,
        duration_sec: durationSec,
        selector: newRuleSelector,
        channel_ids: newRuleChannelIds,
        probe_task_id:
          isProbeMetric && newRuleProbeId !== "__all__" ? newRuleProbeId : undefined,
        notify_recovery: true,
      });
      onRulesChange((prev) => [...prev, rule]);
      setNewRuleName("");
      setNewRuleChannelIds([]);
      setNewRuleProbeId("__all__");
      setNewRuleSelector({ groups: [], tags: [] });
      toast.success(`已创建告警规则「${rule.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建规则失败");
    }
  };

  const handleSaveRule = async (
    id: string,
    payload: Parameters<typeof updateAlertRule>[1],
  ) => {
    try {
      const updated = await updateAlertRule(id, payload);
      onRulesChange((prev) => prev.map((r) => (r.id === id ? updated : r)));
      toast.success(`已更新告警规则「${updated.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新规则失败");
      throw err;
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    try {
      await deleteAlertRule(ruleId);
      onRulesChange((prev) => prev.filter((r) => r.id !== ruleId));
      toast.success("告警规则已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除规则失败");
    }
  };

  const handleResolveEvent = async (eventId: string) => {
    try {
      await resolveAlertEvent(eventId);
      const now = Math.floor(Date.now() / 1000);
      onEventsChange((prev) =>
        prev.map((ev) =>
          ev.id === eventId ? { ...ev, status: "resolved", resolved_at: now } : ev,
        ),
      );
      toast.success("告警事件已标记为恢复");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-[26px] leading-tight font-bold tracking-tight">告警中心</h1>
          <p className="mt-1 text-[13px] text-text-secondary">
            实时告警事件流、声明式阈值规则（含到期预警）与多渠道通知分发
          </p>
        </div>
        <Badge variant="outline" className="h-8 self-start rounded bg-surface px-3 text-text-secondary">
          <span className="mr-1.5 size-1.5 rounded-full bg-success" />
          实时事件流同步中
        </Badge>
      </div>

      <AnimatedGroup
        preset="blur-slide"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Card className="py-4 shadow-none">
          <CardContent className="px-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-text-secondary">活跃告警</span>
              <Badge variant="secondary" className="rounded-full bg-error/10 font-mono-num text-error">
                firing
              </Badge>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <NumberTicker
                value={firingEvents.length}
                className="font-mono-num text-[26px] leading-none font-bold text-error"
              />
              <span className="text-[13px] text-text-secondary">条</span>
            </div>
          </CardContent>
        </Card>

        <Card className="py-4 shadow-none">
          <CardContent className="px-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-text-secondary">静默中节点</span>
              <Badge variant="secondary" className="rounded-full bg-warning/10 font-mono-num text-warning">
                silenced
              </Badge>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <NumberTicker
                value={mutedCount}
                className="font-mono-num text-[26px] leading-none font-bold text-foreground"
              />
              <span className="text-[13px] text-text-secondary">台</span>
            </div>
          </CardContent>
        </Card>

        <Card className="py-4 shadow-none">
          <CardContent className="px-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-text-secondary">生效规则数</span>
              <ShieldAlert className="size-4 text-text-muted" />
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <NumberTicker
                value={rules.filter((r) => r.enabled).length}
                className="font-mono-num text-[26px] leading-none font-bold text-foreground"
              />
              <span className="text-[13px] text-text-secondary">条</span>
            </div>
          </CardContent>
        </Card>

        <Card className="py-4 shadow-none">
          <CardContent className="px-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-text-secondary">通知渠道状态</span>
              <Badge variant="secondary" className="rounded-full bg-success/10 text-success">
                健康
              </Badge>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-mono-num text-[26px] leading-none font-bold text-success">
                <NumberTicker
                  value={channels.filter((c) => c.enabled).length}
                  className="text-[26px] leading-none font-bold text-success"
                />
                /{channels.length}
              </span>
              <span className="text-[13px] text-text-secondary">正常</span>
            </div>
          </CardContent>
        </Card>
      </AnimatedGroup>

      <Card className="gap-0 overflow-hidden py-0 shadow-none">
        <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <CardTitle className="text-base font-bold">活跃告警与事件流</CardTitle>
            <Badge variant="outline" className="bg-surface font-mono-num text-text-secondary">
              {events.length} 条记录
            </Badge>
          </div>
          <span className="text-xs text-text-muted">按触发时间倒序排列</span>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow className="bg-surface hover:bg-surface">
              <TableHead className="pl-4 text-xs text-text-secondary">状态</TableHead>
              <TableHead className="text-xs text-text-secondary">触发规则名</TableHead>
              <TableHead className="text-xs text-text-secondary">目标节点</TableHead>
              <TableHead className="text-xs text-text-secondary">告警详情</TableHead>
              <TableHead className="text-right text-xs text-text-secondary">触发时间</TableHead>
              <TableHead className="pr-4 text-right text-xs text-text-secondary">快捷操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="text-[13px]">
            {events.map((ev) => (
              <TableRow key={ev.id} className="hover:bg-surface/70">
                <TableCell className="pl-4">
                  <Badge
                    variant="secondary"
                    className={`rounded-full font-mono-num ${
                      ev.status === "firing"
                        ? "bg-error/10 text-error"
                        : "bg-accent/10 text-accent"
                    }`}
                  >
                    <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                    {ev.status}
                  </Badge>
                </TableCell>
                <TableCell className="font-semibold">{ev.rule_name}</TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => onSelectNode(ev.node_id)}
                    className="px-0 text-[13px]"
                  >
                    {ev.node_name}
                  </Button>
                </TableCell>
                <TableCell className="text-text-secondary">{ev.message}</TableCell>
                <TableCell className="text-right font-mono-num text-xs text-text-muted">
                  {formatDateTime(ev.started_at)}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  {ev.status === "firing" ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onToggleMute(ev.node_id)}
                      >
                        静默 2h
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleResolveEvent(ev.id)}
                        className="text-primary"
                      >
                        标记恢复
                      </Button>
                    </div>
                  ) : (
                    <span className="text-xs text-text-muted">已恢复</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="gap-0 overflow-hidden py-0 shadow-none lg:col-span-7">
          <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
            <CardTitle className="text-base font-bold">声明式告警规则</CardTitle>
            <span className="text-xs text-text-muted">支持 8 类指标（含到期预警）与渠道路由</span>
          </CardHeader>
          <div className="border-b border-border bg-surface/60 p-3">
            <form onSubmit={handleCreateRule} className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                <Input
                  value={newRuleName}
                  onChange={(e) => setNewRuleName(e.target.value)}
                  placeholder="规则名称"
                  className="h-8 bg-card text-xs shadow-none"
                />
                <Select
                  value={newRuleMetric}
                  onValueChange={(v) => {
                    const m = v as AlertMetric;
                    setNewRuleMetric(m);
                    if (m === "expire_days") {
                      setNewRuleOp("lte");
                      setNewRuleThreshold("7");
                    }
                  }}
                >
                  <SelectTrigger size="sm" className="w-full bg-card font-mono-num text-xs shadow-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cpu">cpu (%)</SelectItem>
                    <SelectItem value="ram">ram (%)</SelectItem>
                    <SelectItem value="disk">disk (%)</SelectItem>
                    <SelectItem value="traffic_pct">traffic_pct (%)</SelectItem>
                    <SelectItem value="ping_loss">ping_loss (%)</SelectItem>
                    <SelectItem value="ping_ms">ping_ms (ms)</SelectItem>
                    <SelectItem value="offline">offline (1)</SelectItem>
                    <SelectItem value="expire_days">expire_days (天)</SelectItem>
                  </SelectContent>
                </Select>
                <div className="flex gap-1">
                  <Select
                    value={newRuleOp}
                    onValueChange={(v) => setNewRuleOp(v as AlertOperator)}
                  >
                    <SelectTrigger size="sm" className="w-16 bg-card font-mono-num text-xs shadow-none">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gte">≥</SelectItem>
                      <SelectItem value="gt">&gt;</SelectItem>
                      <SelectItem value="lte">≤</SelectItem>
                      <SelectItem value="lt">&lt;</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    value={newRuleThreshold}
                    onChange={(e) => setNewRuleThreshold(e.target.value)}
                    placeholder="阈值"
                    className="h-8 bg-card font-mono-num text-xs shadow-none"
                  />
                </div>
                <Input
                  value={newRuleDuration}
                  onChange={(e) => setNewRuleDuration(e.target.value)}
                  placeholder="防抖秒数"
                  className="h-8 bg-card font-mono-num text-xs shadow-none"
                />
                <Button type="submit" size="sm" className="h-8 text-xs">
                  新增规则
                </Button>
              </div>

              {isProbeMetric && (
                <Select value={newRuleProbeId} onValueChange={setNewRuleProbeId}>
                  <SelectTrigger size="sm" className="w-full bg-card text-xs shadow-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">探测任务: 节点全部任务聚合</SelectItem>
                    {probes.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        仅监控任务: {p.name} ({p.kind.toUpperCase()})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {channels.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded border border-border-subtle bg-card/70 px-2.5 py-1.5 text-xs">
                  <span className="text-[11px] text-text-secondary">
                    绑定渠道(空=全部):
                  </span>
                  {channels.map((ch) => (
                    <label key={ch.id} className="inline-flex cursor-pointer items-center gap-1.5">
                      <Checkbox
                        checked={newRuleChannelIds.includes(ch.id)}
                        onCheckedChange={(checked) =>
                          setNewRuleChannelIds((prev) =>
                            checked
                              ? [...prev, ch.id]
                              : prev.filter((id) => id !== ch.id),
                          )
                        }
                      />
                      <span>{ch.name}</span>
                    </label>
                  ))}
                </div>
              )}

              <SelectorEditor
                value={newRuleSelector}
                onChange={setNewRuleSelector}
                nodes={nodes}
                compact
              />
            </form>
          </div>
          <Table>
            <TableHeader>
              <TableRow className="bg-surface hover:bg-surface">
                <TableHead className="pl-4 text-xs text-text-secondary">规则名称</TableHead>
                <TableHead className="text-xs text-text-secondary">指标</TableHead>
                <TableHead className="text-xs text-text-secondary">渠道</TableHead>
                <TableHead className="text-xs text-text-secondary">范围</TableHead>
                <TableHead className="pr-4 text-right text-xs text-text-secondary">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="text-[13px]">
              {rules.map((r) => (
                <TableRow key={r.id} className="hover:bg-surface/70">
                  <TableCell className="pl-4">
                    <div className="font-semibold">{r.name}</div>
                    <div className="font-mono-num text-[11px] text-text-muted">
                      防抖 {r.duration_sec}s
                      {r.probe_task_id
                        ? ` · 任务: ${probeMap.get(r.probe_task_id) ?? r.probe_task_id}`
                        : ""}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="bg-surface font-mono-num text-[11px] text-primary">
                      {r.metric}{" "}
                      {r.operator === "gt"
                        ? ">"
                        : r.operator === "lt"
                          ? "<"
                          : r.operator === "lte"
                            ? "≤"
                            : "≥"}{" "}
                      {r.threshold}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs">
                    {!r.channel_ids || r.channel_ids.length === 0 ? (
                      <span className="text-text-muted">全部渠道</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {r.channel_ids.map((cid) => (
                          <Badge
                            key={cid}
                            variant="secondary"
                            className="rounded-sm bg-surface px-1.5 py-0 text-[10px]"
                          >
                            {channelMap.get(cid) ?? cid}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono-num text-xs text-text-secondary">
                    {[
                      r.selector.groups.length
                        ? `g:${r.selector.groups.join(",")}`
                        : "",
                      r.selector.tags.length ? `t:${r.selector.tags.join(",")}` : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || "全部节点"}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <Switch
                        checked={r.enabled}
                        onCheckedChange={async (checked) => {
                          try {
                            await toggleAlertRule(r.id, checked);
                            onRulesChange((prev) =>
                              prev.map((x) =>
                                x.id === r.id ? { ...x, enabled: checked } : x,
                              ),
                            );
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : "切换失败");
                          }
                        }}
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="编辑告警规则"
                        onClick={() => setEditingRule(r)}
                        className="text-text-muted hover:text-primary"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="删除告警规则"
                        onClick={() => void handleDeleteRule(r.id)}
                        className="text-text-muted hover:text-error"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <NotificationChannelsCard
          channels={channels}
          onChannelsChange={onChannelsChange}
        />
      </section>

      <AlertRuleEditModal
        rule={editingRule}
        nodes={nodes}
        probes={probes}
        channels={channels}
        onClose={() => setEditingRule(null)}
        onSave={handleSaveRule}
      />
    </div>
  );
}

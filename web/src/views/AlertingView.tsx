import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { CheckCircle2, Pencil, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  createAlertRule,
  deleteAlertRule,
  patchSettings,
  resolveAlertEvent,
  toggleAlertRule,
  updateAlertRule,
} from "../api/client";
import { AlertEventsTable } from "../components/AlertEventsTable";
import { SelectorEditor } from "../components/SelectorEditor";
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import {
  useDiscoveredExtKeys,
  useMutedNodeCount,
} from "../stores/telemetryStore";

const AlertRuleEditModal = lazy(() =>
  import("../components/AlertRuleEditModal").then((m) => ({ default: m.AlertRuleEditModal })),
);
const EventHooksCard = lazy(() =>
  import("../components/EventHooksCard").then((m) => ({ default: m.EventHooksCard })),
);
const IncidentsCard = lazy(() =>
  import("../components/IncidentsCard").then((m) => ({ default: m.IncidentsCard })),
);
const NotificationChannelsCard = lazy(() =>
  import("../components/NotificationChannelsCard").then((m) => ({
    default: m.NotificationChannelsCard,
  })),
);
import type {
  AlertEvent,
  AlertMetric,
  AlertOperator,
  AlertRule,
  BuiltinAlertMetric,
  NodeItem,
  NotificationChannel,
  ProbeTask,
  SelectorRule,
  SiteSettings,
} from "../types/contract";

const EXT_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

interface AlertingViewProps {
  site?: SiteSettings;
  onSiteChange?: (site: SiteSettings) => void;
  nodes?: NodeItem[];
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
  site,
  onSiteChange,
  nodes: nodesProp,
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
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);
  const [activeTab, setActiveTab] = useState("events");
  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleMetricMode, setNewRuleMetricMode] = useState<BuiltinAlertMetric | "ext">("cpu");
  const [newRuleExtKey, setNewRuleExtKey] = useState("");
  const [newRuleOp, setNewRuleOp] = useState<AlertOperator>("gte");
  const [newRuleThreshold, setNewRuleThreshold] = useState("85");
  const [newRuleDuration, setNewRuleDuration] = useState("30");
  const [newRuleProbeId, setNewRuleProbeId] = useState<string>("__all__");
  const [newRuleChannelIds, setNewRuleChannelIds] = useState<string[]>([]);
  const [newRuleSelector, setNewRuleSelector] = useState<SelectorRule>({
    groups: [],
    tags: [],
  });
  const [createRuleOpen, setCreateRuleOpen] = useState(false);
  const [creatingRule, setCreatingRule] = useState(false);
  const [newRuleNameError, setNewRuleNameError] = useState<string | null>(null);
  const [newRuleExtKeyError, setNewRuleExtKeyError] = useState<string | null>(null);
  const [newRuleThresholdError, setNewRuleThresholdError] = useState<string | null>(null);
  const [createRuleError, setCreateRuleError] = useState<string | null>(null);
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null);

  const newRuleNameRef = useRef<HTMLInputElement>(null);
  const newRuleThresholdRef = useRef<HTMLInputElement>(null);
  const newRuleExtKeyRef = useRef<HTMLInputElement>(null);
  const createRuleErrorId = "create-alert-rule-server-error";
  const [deletingRule, setDeletingRule] = useState<AlertRule | null>(null);
  const [quietHours, setQuietHours] = useState(site?.alert_quiet_hours ?? "");
  const [repeatSec, setRepeatSec] = useState(String(site?.alert_repeat_interval_sec ?? 0));
  const [savingNoise, setSavingNoise] = useState(false);

  const handleSaveNoiseControl = async () => {
    setSavingNoise(true);
    try {
      const updated = await patchSettings({
        alert_quiet_hours: quietHours.trim(),
        alert_repeat_interval_sec: Math.max(0, Number(repeatSec) || 0),
      });
      onSiteChange?.(updated);
      toast.success("告警降噪策略已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存降噪策略失败");
    } finally {
      setSavingNoise(false);
    }
  };

  const storeMutedCount = useMutedNodeCount();
  const storeDiscoveredExtKeys = useDiscoveredExtKeys();
  const firingEvents = useMemo(
    () => events.filter((e) => e.status === "firing"),
    [events],
  );
  const mutedCount = useMemo(() => {
    if (!nodesProp) return storeMutedCount;
    const now = Math.floor(Date.now() / 1000);
    return nodesProp.filter((n) => n.muted_until > now).length;
  }, [nodesProp, storeMutedCount]);
  const enabledRulesCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);
  const enabledChannelsCount = useMemo(
    () => channels.filter((c) => c.enabled).length,
    [channels],
  );
  const channelMap = useMemo(
    () => new Map(channels.map((c) => [c.id, c.name])),
    [channels],
  );
  const probeMap = useMemo(
    () => new Map(probes.map((p) => [p.id, p.name])),
    [probes],
  );
  const discoveredExtKeys = useMemo(() => {
    if (!nodesProp) return storeDiscoveredExtKeys;
    const keys = new Set<string>();
    for (const n of nodesProp) {
      if (n.live?.ext) {
        for (const k of Object.keys(n.live.ext)) keys.add(k);
      }
    }
    return Array.from(keys).sort();
  }, [nodesProp, storeDiscoveredExtKeys]);

  const isProbeMetric =
    newRuleMetricMode === "ping_loss" ||
    newRuleMetricMode === "ping_ms" ||
    newRuleMetricMode === "cert_days";

  const resetCreateRuleErrors = () => {
    setNewRuleNameError(null);
    setNewRuleExtKeyError(null);
    setNewRuleThresholdError(null);
    setCreateRuleError(null);
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateRuleError(null);

    const nextNameErr = !newRuleName.trim() ? "请输入告警规则名称" : null;
    const cleanKey = newRuleExtKey.trim();
    const nextExtKeyErr =
      newRuleMetricMode === "ext" && !EXT_KEY_RE.test(cleanKey)
        ? "请输入有效的自定义指标键名（仅限字母、数字、._-）"
        : null;
    const thresholdTrimmed = newRuleThreshold.trim();
    const threshold = thresholdTrimmed === "" ? Number.NaN : Number(thresholdTrimmed);
    const nextThresholdErr = Number.isNaN(threshold) ? "请输入有效的阈值数字" : null;

    setNewRuleNameError(nextNameErr);
    setNewRuleExtKeyError(nextExtKeyErr);
    setNewRuleThresholdError(nextThresholdErr);

    if (nextNameErr || nextThresholdErr || nextExtKeyErr) {
      if (nextNameErr) {
        newRuleNameRef.current?.focus();
      } else if (nextThresholdErr) {
        newRuleThresholdRef.current?.focus();
      } else {
        newRuleExtKeyRef.current?.focus();
      }
      return;
    }

    const resolvedMetric: AlertMetric =
      newRuleMetricMode === "ext" ? (`ext:${cleanKey}` as AlertMetric) : newRuleMetricMode;
    const durationSec = Math.max(0, Number(newRuleDuration) || 0);

    setCreatingRule(true);
    try {
      const rule = await createAlertRule({
        name: newRuleName.trim(),
        metric: resolvedMetric,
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
      setNewRuleExtKey("");
      setNewRuleChannelIds([]);
      setNewRuleProbeId("__all__");
      setNewRuleSelector({ groups: [], tags: [] });
      resetCreateRuleErrors();
      setCreateRuleOpen(false);
      setActiveTab("rules");
      toast.success(`已创建告警规则「${rule.name}」`);
    } catch (err) {
      setCreateRuleError(err instanceof Error ? err.message : "创建规则失败");
    } finally {
      setCreatingRule(false);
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

  const handleConfirmDeleteRule = async () => {
    if (!deletingRule) return;
    const ruleId = deletingRule.id;
    try {
      await deleteAlertRule(ruleId);
      onRulesChange((prev) => prev.filter((r) => r.id !== ruleId));
      setDeletingRule(null);
      toast.success("告警规则已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除规则失败");
    }
  };

  const handleCreateTieredTrafficRules = async () => {
    try {
      const created: AlertRule[] = [];
      if (!rules.some((r) => r.metric === "traffic_pct" && r.threshold === 80)) {
        created.push(
          await createAlertRule({
            name: "月度流量 80% 预警",
            metric: "traffic_pct",
            operator: "gte",
            threshold: 80,
            duration_sec: 60,
            selector: { groups: [], tags: [] },
            channel_ids: [],
            notify_recovery: true,
          }),
        );
      }
      if (!rules.some((r) => r.metric === "traffic_pct" && r.threshold === 95)) {
        created.push(
          await createAlertRule({
            name: "月度流量 95% 严重告警",
            metric: "traffic_pct",
            operator: "gte",
            threshold: 95,
            duration_sec: 30,
            selector: { groups: [], tags: [] },
            channel_ids: [],
            notify_recovery: true,
          }),
        );
      }
      if (created.length === 0) {
        toast.info("已存在 80% / 95% 阶梯流量配额规则");
        return;
      }
      onRulesChange((prev) => [...prev, ...created]);
      setActiveTab("rules");
      toast.success(`已一键创建 ${created.length} 条阶梯流量配额告警规则`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建阶梯流量规则失败");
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
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">告警中心</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          实时告警事件流、声明式阈值规则（含到期预警与扩展指标）与多渠道分发
        </p>
      </div>

      {/* 4 Compact Summary Strip Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="m3-outlined-card py-4">
          <CardContent className="px-4">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs text-muted-foreground">活跃告警</span>
              {firingEvents.length === 0 ? (
                <Badge variant="secondary" className="whitespace-nowrap rounded-full bg-success/10 text-xs text-success">
                  一切正常
                </Badge>
              ) : (
                <Badge variant="secondary" className="whitespace-nowrap rounded-full bg-error/10 text-xs text-error">
                  告警中
                </Badge>
              )}
            </div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span
                className={`font-mono-num text-2xl font-semibold ${
                  firingEvents.length === 0 ? "text-foreground" : "text-error"
                }`}
              >
                {firingEvents.length}
              </span>
              <span className="whitespace-nowrap text-xs text-muted-foreground">条触发中</span>
            </div>
          </CardContent>
        </Card>

        <Card className="m3-outlined-card py-4">
          <CardContent className="px-4">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs text-muted-foreground">静默中节点</span>
              <Badge
                variant="secondary"
                className={`whitespace-nowrap rounded-full text-xs ${
                  mutedCount > 0 ? "bg-warning/10 text-warning" : "bg-surface text-muted-foreground"
                }`}
              >
                {mutedCount > 0 ? "已静默" : "无静默"}
              </Badge>
            </div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-foreground">
                {mutedCount}
              </span>
              <span className="whitespace-nowrap text-xs text-muted-foreground">台</span>
            </div>
          </CardContent>
        </Card>

        <Card className="m3-outlined-card py-4">
          <CardContent className="px-4">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs text-muted-foreground">生效规则数</span>
              <ShieldAlert className="size-4 shrink-0 text-muted-foreground" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-foreground">
                {enabledRulesCount}
              </span>
              <span className="whitespace-nowrap text-xs text-muted-foreground">/ {rules.length} 条</span>
            </div>
          </CardContent>
        </Card>

        <Card className="m3-outlined-card py-4">
          <CardContent className="px-4">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs text-muted-foreground">通知渠道</span>
              <CheckCircle2 className="size-4 shrink-0 text-success" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-success">
                {enabledChannelsCount}
              </span>
              <span className="whitespace-nowrap font-mono-num text-xs text-muted-foreground">
                / {channels.length} 启用
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 4-Tab Workspace */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <div className="flex flex-col gap-3 border-b border-border lg:flex-row lg:items-center lg:justify-between">
          <div className="w-full min-w-0 lg:w-auto">
            <TabsList
              wrap
              className="underline-tabs justify-start gap-x-3 gap-y-1 rounded-none border-0 bg-transparent p-0 sm:gap-x-5"
            >
              <TabsTrigger
                value="events"
                className="shrink-0 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
              >
                <span className="sm:hidden">{`事件(${events.length})`}</span>
                <span className="hidden sm:inline">{`告警事件 (${events.length})`}</span>
              </TabsTrigger>
              <TabsTrigger
                value="rules"
                className="shrink-0 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
              >
                <span className="sm:hidden">{`规则(${rules.length})`}</span>
                <span className="hidden sm:inline">{`告警规则 (${rules.length})`}</span>
              </TabsTrigger>
              <TabsTrigger
                value="channels"
                className="shrink-0 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
              >
                <span className="sm:hidden">{`渠道(${channels.length})`}</span>
                <span className="hidden sm:inline">{`通知渠道 (${channels.length})`}</span>
              </TabsTrigger>
              <TabsTrigger
                value="hooks"
                className="shrink-0 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
              >
                <span className="sm:hidden">Hook</span>
                <span className="hidden sm:inline">Event Hook</span>
              </TabsTrigger>
              <TabsTrigger
                value="incidents"
                className="shrink-0 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
              >
                <span className="sm:hidden">事件板</span>
                <span className="hidden sm:inline">状态事件板</span>
              </TabsTrigger>
            </TabsList>
          </div>
          <div className="flex flex-wrap items-center gap-2 pb-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleCreateTieredTrafficRules()}
              className="h-auto min-h-8 max-w-full whitespace-normal rounded-full px-3 py-1.5 text-left text-xs sm:h-8 sm:whitespace-nowrap sm:py-0"
            >
              一键阶梯流量预警 (80%/95%)
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setCreateRuleOpen(true)}
              className="h-8 gap-1.5 whitespace-nowrap rounded-full bg-primary px-3.5 text-xs text-on-primary hover:bg-primary-hover"
            >
              <Plus className="size-3.5" />
              <span>新建规则</span>
            </Button>
          </div>
        </div>

        <TabsContent value="events" className="mt-0">
          <AlertEventsTable
            events={events}
            onSelectNode={onSelectNode}
            onToggleMute={onToggleMute}
            onResolveEvent={(id) => void handleResolveEvent(id)}
          />
        </TabsContent>

        <TabsContent value="rules" className="mt-0 space-y-4">
          <Card className="m3-outlined-card py-0">
            <CardContent className="flex flex-wrap items-end justify-between gap-3 p-4 text-xs">
              <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-medium text-foreground">免打扰静默时段（本地时钟，如 23:00-07:00）</span>
                  <Input
                    value={quietHours}
                    onChange={(e) => setQuietHours(e.target.value)}
                    placeholder="留空表示全天推送"
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-foreground">持续告警重复提醒间隔（秒，0=仅发一次，≥60 生效）</span>
                  <Input
                    type="number"
                    min={0}
                    max={86400}
                    value={repeatSec}
                    onChange={(e) => setRepeatSec(e.target.value)}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingNoise}
                onClick={() => void handleSaveNoiseControl()}
                className="h-8 rounded-full px-3.5 text-xs"
              >
                {savingNoise ? "保存中..." : "保存降噪策略"}
              </Button>
            </CardContent>
          </Card>
          <Card className="m3-outlined-card gap-0 overflow-hidden py-0">
            <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
              <CardTitle className="text-sm font-semibold">声明式告警规则</CardTitle>
              <span className="hidden text-xs text-muted-foreground sm:inline">
                支持 9 类指标（含到期预警与扩展指标 ext:*）与渠道路由
              </span>
            </CardHeader>

            {!isDesktop ? (
              /* Mobile Card List */
              <div className="max-h-[480px] divide-y divide-border overflow-y-auto beacon-scroll">
              {rules.length === 0 && (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  暂无告警规则，请在上方创建阈值规则
                </div>
              )}
              {rules.map((r) => (
                <div key={r.id} className="space-y-2 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{r.name}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Switch
                        aria-label={`启用告警规则 ${r.name}`}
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
                        aria-label={`编辑告警规则 ${r.name}`}
                        onClick={() => setEditingRule(r)}
                        className="text-muted-foreground hover:text-primary"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="删除告警规则"
                        aria-label={`删除告警规则 ${r.name}`}
                        onClick={() => setDeletingRule(r)}
                        className="text-muted-foreground hover:text-error"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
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
                    <span className="font-mono-num text-muted-foreground">
                      防抖 {r.duration_sec}s
                      {r.probe_task_id
                        ? ` · ${probeMap.get(r.probe_task_id) ?? r.probe_task_id}`
                        : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-mono-num">
                      {[
                        r.selector.groups.length ? `分组:${r.selector.groups.join(",")}` : "",
                        r.selector.tags.length ? `标签:${r.selector.tags.join(",")}` : "",
                      ]
                        .filter(Boolean)
                        .join(" ") || "全部节点"}
                    </span>
                    <span>
                      {!r.channel_ids || r.channel_ids.length === 0
                        ? "全部渠道"
                        : r.channel_ids.map((cid) => channelMap.get(cid) ?? cid).join(", ")}
                    </span>
                  </div>
                </div>
              ))}
              </div>
            ) : (
              /* Desktop Table */
              <div>
              <Table containerClassName="max-h-[500px] overflow-auto beacon-scroll">
                <TableCaption className="sr-only">告警规则列表</TableCaption>
                <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                  <TableRow className="bg-surface/80 hover:bg-surface/80">
                    <TableHead className="pl-4 text-xs font-medium text-muted-foreground">规则名称</TableHead>
                    <TableHead className="text-xs font-medium text-muted-foreground">触发条件</TableHead>
                    <TableHead className="text-xs font-medium text-muted-foreground">通知渠道</TableHead>
                    <TableHead className="text-xs font-medium text-muted-foreground">适用范围</TableHead>
                    <TableHead className="pr-4 text-right text-xs font-medium text-muted-foreground">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="text-sm">
                  {rules.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="py-10 text-center text-xs text-muted-foreground">
                        暂无告警规则，请在上方创建阈值规则
                      </TableCell>
                    </TableRow>
                  )}
                  {rules.map((r) => (
                    <TableRow key={r.id} className="hover:bg-surface/70">
                      <TableCell className="pl-4">
                        <div className="font-semibold">{r.name}</div>
                        <div className="font-mono-num text-xs text-muted-foreground">
                          防抖 {r.duration_sec}s
                          {r.probe_task_id
                            ? ` · 任务: ${probeMap.get(r.probe_task_id) ?? r.probe_task_id}`
                            : ""}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="bg-surface font-mono-num text-xs text-primary">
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
                          <span className="text-muted-foreground">全部渠道</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {r.channel_ids.map((cid) => (
                              <Badge
                                key={cid}
                                variant="secondary"
                                className="rounded-sm bg-surface px-1.5 py-0 text-xs"
                              >
                                {channelMap.get(cid) ?? cid}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="font-mono-num text-xs text-muted-foreground">
                        {[
                          r.selector.groups.length
                            ? `分组:${r.selector.groups.join(",")}`
                            : "",
                          r.selector.tags.length ? `标签:${r.selector.tags.join(",")}` : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || "全部节点"}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Switch
                            aria-label={`启用告警规则 ${r.name}`}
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
                            aria-label={`编辑告警规则 ${r.name}`}
                            onClick={() => setEditingRule(r)}
                            className="text-muted-foreground hover:text-primary"
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            title="删除告警规则"
                            aria-label={`删除告警规则 ${r.name}`}
                            onClick={() => setDeletingRule(r)}
                            className="text-muted-foreground hover:text-error"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="channels" className="mt-0">
          {activeTab === "channels" && (
            <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
              <NotificationChannelsCard
                channels={channels}
                onChannelsChange={onChannelsChange}
              />
            </Suspense>
          )}
        </TabsContent>

        <TabsContent value="hooks" className="mt-0">
          {activeTab === "hooks" && (
            <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
              <EventHooksCard />
            </Suspense>
          )}
        </TabsContent>

        <TabsContent value="incidents" className="mt-0">
          {activeTab === "incidents" && (
            <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
              <IncidentsCard />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>

      {/* Create Rule Dialog */}
      <Dialog
        open={createRuleOpen}
        onOpenChange={(open) => {
          setCreateRuleOpen(open);
          if (!open) resetCreateRuleErrors();
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>新建声明式告警规则</DialogTitle>
            <DialogDescription>
              支持 9 类指标（含到期预警与扩展指标 ext:*）、渠道路由与声明式节点选择器。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateRule} noValidate className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormInputField
                id="new-alert-rule-name"
                ref={newRuleNameRef}
                containerClassName="space-y-1"
                label="规则名称"
                value={newRuleName}
                onChange={(e) => {
                  setNewRuleName(e.target.value);
                  if (newRuleNameError) setNewRuleNameError(null);
                  if (createRuleError) setCreateRuleError(null);
                }}
                placeholder="例如：CPU 持续高负载"
                error={newRuleNameError}
                aria-describedby={createRuleError ? createRuleErrorId : undefined}
                required
                className="bg-surface/60 text-xs"
              />
              <FormSelectField
                id="new-alert-rule-metric"
                containerClassName="space-y-1"
                label="监控指标"
                value={newRuleMetricMode}
                onValueChange={(v) => {
                  const m = v as BuiltinAlertMetric | "ext";
                  setNewRuleMetricMode(m);
                  if (m !== "ext" && newRuleExtKeyError) setNewRuleExtKeyError(null);
                  if (m === "expire_days") {
                    setNewRuleOp("lte");
                    setNewRuleThreshold("7");
                    if (newRuleThresholdError) setNewRuleThresholdError(null);
                  } else if (m === "cert_days") {
                    setNewRuleOp("lte");
                    setNewRuleThreshold("14");
                    if (newRuleThresholdError) setNewRuleThresholdError(null);
                  } else if (m === "conntrack_pct") {
                    setNewRuleOp("gte");
                    setNewRuleThreshold("80");
                    if (newRuleThresholdError) setNewRuleThresholdError(null);
                  } else if (m === "tcp_time_wait") {
                    setNewRuleOp("gte");
                    setNewRuleThreshold("2000");
                    if (newRuleThresholdError) setNewRuleThresholdError(null);
                  }
                }}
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
                <SelectItem value="expire_days">expire_days (天)</SelectItem>
                <SelectItem value="cert_days">cert_days (SSL 剩余天)</SelectItem>
                <SelectItem value="ext">ext:&lt;key&gt; (自定义)</SelectItem>
              </FormSelectField>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <FormSelectField
                id="new-alert-rule-op"
                containerClassName="space-y-1"
                label="比较符"
                value={newRuleOp}
                onValueChange={(v) => setNewRuleOp(v as AlertOperator)}
                triggerClassName="bg-surface/60 font-mono-num text-xs"
              >
                <SelectItem value="gte">≥</SelectItem>
                <SelectItem value="gt">&gt;</SelectItem>
                <SelectItem value="lte">≤</SelectItem>
                <SelectItem value="lt">&lt;</SelectItem>
              </FormSelectField>
              <FormInputField
                id="new-alert-rule-threshold"
                ref={newRuleThresholdRef}
                containerClassName="space-y-1"
                label="触发阈值"
                value={newRuleThreshold}
                onChange={(e) => {
                  setNewRuleThreshold(e.target.value);
                  if (newRuleThresholdError) setNewRuleThresholdError(null);
                  if (createRuleError) setCreateRuleError(null);
                }}
                placeholder="85"
                error={newRuleThresholdError}
                aria-describedby={createRuleError ? createRuleErrorId : undefined}
                required
                className="bg-surface/60 font-mono-num text-xs"
              />
              <FormInputField
                id="new-alert-rule-duration"
                containerClassName="space-y-1"
                label="防抖秒数"
                value={newRuleDuration}
                onChange={(e) => setNewRuleDuration(e.target.value)}
                placeholder="30"
                className="bg-surface/60 font-mono-num text-xs"
              />
            </div>

            {newRuleMetricMode === "ext" && (
              <FormField
                id="new-alert-rule-ext-key"
                label="自定义扩展指标键名"
                error={newRuleExtKeyError}
                className="space-y-1.5"
              >
                {(field) => (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-surface/60 px-2.5 py-2 text-xs">
                    <span className="font-mono-num text-xs text-muted-foreground">ext:</span>
                    <Input
                      id={field.id}
                      ref={newRuleExtKeyRef}
                      value={newRuleExtKey}
                      onChange={(e) => {
                        setNewRuleExtKey(e.target.value);
                        if (newRuleExtKeyError) setNewRuleExtKeyError(null);
                        if (createRuleError) setCreateRuleError(null);
                      }}
                      placeholder="指标键名 (如 gpu_temp)"
                      aria-invalid={field.ariaInvalid}
                      aria-describedby={
                        [field.ariaDescribedBy, createRuleError ? createRuleErrorId : undefined]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      required
                      className="h-7 w-44 bg-card font-mono-num text-xs"
                    />
                    {discoveredExtKeys.slice(0, 6).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setNewRuleExtKey(k);
                          if (newRuleExtKeyError) setNewRuleExtKeyError(null);
                        }}
                        className="rounded-sm border border-border bg-card px-1.5 py-0.5 font-mono-num text-xs text-muted-foreground hover:border-primary hover:text-primary"
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                )}
              </FormField>
            )}

            {isProbeMetric && (
              <FormSelectField
                id="new-alert-rule-probe"
                containerClassName="space-y-1"
                label="关联探测任务"
                value={newRuleProbeId}
                onValueChange={setNewRuleProbeId}
                triggerClassName="bg-surface/60 text-xs"
              >
                <SelectItem value="__all__">探测任务: 节点全部任务聚合</SelectItem>
                {probes.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    仅监控任务: {p.name} ({p.kind.toUpperCase()})
                  </SelectItem>
                ))}
              </FormSelectField>
            )}

            {channels.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5 rounded-md border border-border-subtle bg-surface/60 px-2.5 py-2 text-xs">
                <span className="text-xs text-muted-foreground">
                  绑定渠道(留空=全部):
                </span>
                {channels.map((ch) => (
                  <label key={ch.id} className="inline-flex cursor-pointer items-center gap-1.5">
                    <Checkbox
                      aria-label={`绑定通知渠道 ${ch.name}`}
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

            {createRuleOpen && (
              <SelectorEditor
                value={newRuleSelector}
                onChange={setNewRuleSelector}
                nodes={nodesProp}
                compact
              />
            )}

            {createRuleError && (
              <Alert
                id={createRuleErrorId}
                variant="destructive"
                role="alert"
                className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
              >
                <AlertDescription className="text-xs text-error">
                  {createRuleError}
                </AlertDescription>
              </Alert>
            )}

            <DialogFooter className="-mx-5 -mb-4 mt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creatingRule}
                onClick={() => setCreateRuleOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={creatingRule}
                className="bg-primary text-on-primary hover:bg-primary-hover"
              >
                {creatingRule ? "创建中..." : "新增规则"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {editingRule && (
        <Suspense fallback={null}>
          <AlertRuleEditModal
            rule={editingRule}
            nodes={nodesProp}
            probes={probes}
            channels={channels}
            onClose={() => setEditingRule(null)}
            onSave={handleSaveRule}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(deletingRule)}
        onOpenChange={(open) => {
          if (!open) setDeletingRule(null);
        }}
        title="确认删除告警规则"
        description={
          deletingRule
            ? `删除告警规则「${deletingRule.name}」后将不再触发该阈值通知。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        onConfirm={handleConfirmDeleteRule}
      />
    </div>
  );
}

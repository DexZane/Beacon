import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  FormInputField,
  FormSelectField,
} from "@/components/ui/form-field";
import { SearchInput } from "@/components/ui/search-input";
import { SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import ActivityRibbon from "@/components/ui/react-bits/ActivityRibbon";
import LatticeLoader from "@/components/ui/react-bits/LatticeLoader";
import { isInteractiveTarget } from "@/lib/utils";
import {
  createProbe,
  deleteProbe,
  fetchProbeMatrix,
  toggleProbe,
  updateProbe,
} from "../api/client";
import { BackhaulMatrixCard } from "../components/BackhaulMatrixCard";
import { SelectorEditor } from "../components/SelectorEditor";
import { useNodesMeta, type NodeMetaItem } from "../stores/telemetryStore";

const ProbeEditModal = lazy(() =>
  import("../components/ProbeEditModal").then((m) => ({ default: m.ProbeEditModal })),
);
import type {
  ProbeIPFamily,
  ProbeKind,
  ProbeMatrixItem,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
import { matchesSelector } from "../utils/format";
import {
  computeActiveProbeMatchedNodes,
  computeProbeMatchNodesKey,
  computeProbeMatchStats,
} from "../utils/selectors";
import {
  buildProbeMatrixSeriesMap,
  EMPTY_ACTIVITY_SERIES,
  formatLatencyValue,
} from "../utils/probeSeries";

interface ProbesViewProps {
  active: boolean;
  nodes?: readonly NodeMetaItem[];
  probes: ProbeTask[];
  normalizedQuery: string;
  onProbesChange: (updater: (prev: ProbeTask[]) => ProbeTask[]) => void;
  onSelectNode: (id: string) => void;
}

function probeKindBadgeClass(kind: ProbeKind) {
  switch (kind) {
    case "http":
      return "bg-success/10 text-success";
    case "tls":
    case "ws":
    case "tcp":
      return "bg-primary/10 text-primary";
    default:
      return "bg-warning/10 text-warning";
  }
}

function latencyTier(avgMs: number, lossPct: number) {
  if (lossPct >= 10 || avgMs >= 300) {
    return { badge: "高延迟/异常", cls: "bg-error/10 text-error", stroke: "var(--color-error, #ef4444)" };
  }
  if (lossPct >= 2 || avgMs >= 150) {
    return { badge: "轻微抖动", cls: "bg-warning/10 text-warning", stroke: "var(--color-warning, #f59e0b)" };
  }
  if (avgMs >= 50) {
    return { badge: "正常", cls: "bg-primary/10 text-primary", stroke: "var(--color-primary, #3b82f6)" };
  }
  return { badge: "优秀", cls: "bg-success/10 text-success", stroke: "var(--color-success, #22c55e)" };
}

export function ProbesView({
  active,
  nodes: nodesProp,
  probes,
  normalizedQuery,
  onProbesChange,
  onSelectNode,
}: ProbesViewProps) {
  const storeNodes = useNodesMeta();
  const nodes = nodesProp ?? storeNodes;
  const [probeKindFilter, setProbeKindFilter] = useState<"all" | ProbeKind>("all");
  const [taskSearch, setTaskSearch] = useState("");
  const [selectedProbeId, setSelectedProbeId] = useState<string>("");
  const [editingProbe, setEditingProbe] = useState<ProbeTask | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deletingProbe, setDeletingProbe] = useState<ProbeTask | null>(null);

  const [newProbeName, setNewProbeName] = useState("");
  const [newProbeKind, setNewProbeKind] = useState<ProbeKind>("tcp");
  const [newProbeIPFamily, setNewProbeIPFamily] = useState<ProbeIPFamily>("auto");
  const [newProbeTarget, setNewProbeTarget] = useState("");
  const [newProbeInterval, setNewProbeInterval] = useState("60");
  const [newProbeTimeout, setNewProbeTimeout] = useState("3000");
  const [newProbeSelector, setNewProbeSelector] = useState<SelectorRule>({
    groups: [],
    tags: [],
  });
  const [creating, setCreating] = useState(false);
  const [newProbeNameError, setNewProbeNameError] = useState<string | null>(null);
  const [newProbeTargetError, setNewProbeTargetError] = useState<string | null>(null);
  const [createProbeError, setCreateProbeError] = useState<string | null>(null);

  const newProbeNameRef = useRef<HTMLInputElement>(null);
  const newProbeTargetRef = useRef<HTMLInputElement>(null);
  const createProbeErrorId = "create-probe-server-error";

  const [matrixRows, setMatrixRows] = useState<ProbeMatrixItem[]>([]);
  const [matrixLoading, setMatrixLoading] = useState(false);

  const seriesByNodeId = useMemo(
    () => buildProbeMatrixSeriesMap(matrixRows),
    [matrixRows],
  );

  const effectiveQuery = (taskSearch.trim() || normalizedQuery).toLowerCase();

  const filteredProbes = useMemo(
    () =>
      probes.filter(
        (p) =>
          (probeKindFilter === "all" || p.kind === probeKindFilter) &&
          (!effectiveQuery ||
            p.name.toLowerCase().includes(effectiveQuery) ||
            p.target.toLowerCase().includes(effectiveQuery)),
      ),
    [probes, probeKindFilter, effectiveQuery],
  );

  const activeProbe = useMemo(
    () => probes.find((p) => p.id === selectedProbeId) ?? probes[0] ?? null,
    [probes, selectedProbeId],
  );

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  const probeMatchNodesKey = useMemo(
    () => computeProbeMatchNodesKey(nodes),
    [nodes],
  );

  const probeMatchStats = useMemo(
    () => computeProbeMatchStats(probes, nodesRef.current),
    [probes, probeMatchNodesKey],
  );

  const activeProbeMatchedNodes = useMemo(
    () => computeActiveProbeMatchedNodes(activeProbe, nodesRef.current),
    [activeProbe, probeMatchNodesKey],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  useEffect(() => {
    if (!active || !activeProbe) {
      setMatrixRows([]);
      setMatrixLoading(false);
      return;
    }
    const controller = new AbortController();
    setMatrixLoading(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - 3600;
    fetchProbeMatrix(activeProbe.id, fromTS, toTS, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setMatrixRows(rows ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMatrixRows([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setMatrixLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [active, activeProbe?.id]);

  const resetCreateErrors = () => {
    setNewProbeNameError(null);
    setNewProbeTargetError(null);
    setCreateProbeError(null);
  };

  const handleCreateProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateProbeError(null);
    const nextNameErr = !newProbeName.trim() ? "请输入探测任务名称" : null;
    const nextTargetErr = !newProbeTarget.trim() ? "请输入探测目标地址" : null;
    setNewProbeNameError(nextNameErr);
    setNewProbeTargetError(nextTargetErr);

    if (nextNameErr || nextTargetErr) {
      if (nextNameErr) {
        newProbeNameRef.current?.focus();
      } else {
        newProbeTargetRef.current?.focus();
      }
      return;
    }
    setCreating(true);
    try {
      const task = await createProbe({
        name: newProbeName.trim(),
        kind: newProbeKind,
        target: newProbeTarget.trim(),
        ip_family: newProbeIPFamily,
        interval_sec: Math.max(5, Math.round(Number(newProbeInterval) || 60)),
        timeout_ms: Math.max(200, Math.round(Number(newProbeTimeout) || 3000)),
        selector: newProbeSelector,
      });
      onProbesChange((prev) => [task, ...prev]);
      setSelectedProbeId(task.id);
      const matched = nodes.filter((n) => matchesSelector(n, task.selector)).length;
      setNewProbeName("");
      setNewProbeIPFamily("auto");
      setNewProbeTarget("");
      setNewProbeSelector({ groups: [], tags: [] });
      resetCreateErrors();
      setCreateOpen(false);
      toast.success(`探测任务「${task.name}」已创建并下发至 ${matched} 台节点`);
    } catch (err) {
      setCreateProbeError(err instanceof Error ? err.message : "创建探测任务失败");
    } finally {
      setCreating(false);
    }
  };

  const handleSaveProbe = async (
    id: string,
    payload: Parameters<typeof updateProbe>[1],
  ) => {
    try {
      const updated = await updateProbe(id, payload);
      onProbesChange((prev) => prev.map((p) => (p.id === id ? updated : p)));
      toast.success(`已更新探测任务「${updated.name}」并触发配置下发`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新探测任务失败");
      throw err;
    }
  };

  const handleDeleteProbe = async () => {
    if (!deletingProbe) return;
    const targetId = deletingProbe.id;
    try {
      await deleteProbe(targetId);
      onProbesChange((prev) => prev.filter((p) => p.id !== targetId));
      setDeletingProbe(null);
      toast.success("已删除探测任务并重算下发策略");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除探测任务失败");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex items-center gap-2.5">
          <h1 className="whitespace-nowrap text-xl font-semibold tracking-tight text-foreground">
            网络探测
          </h1>
          <Badge
            variant="secondary"
            className="whitespace-nowrap rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono-num text-xs text-muted-foreground"
          >
            {filteredProbes.length} / {probes.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            wrap
            aria-label="按协议筛选"
            value={probeKindFilter}
            onValueChange={(v) => {
              if (v) setProbeKindFilter(v as "all" | ProbeKind);
            }}
            className="inline-flex w-full max-w-full flex-wrap items-center justify-start gap-0.5 rounded-2xl border border-border bg-card p-0.5 sm:w-auto sm:rounded-full"
          >
            {(["all", "icmp", "tcp", "http", "tls", "dns", "ws"] as const).map((k) => (
              <ToggleGroupItem
                key={k}
                value={k}
                className="h-7 shrink-0 whitespace-nowrap rounded-full px-2 font-mono-num text-[11px] uppercase text-muted-foreground hover:text-foreground data-[state=on]:bg-primary-container data-[state=on]:font-semibold data-[state=on]:text-on-primary-container sm:px-3 sm:text-xs"
              >
                {k === "all" ? "全部" : k}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <SearchInput
            aria-label="搜索探测任务"
            value={taskSearch}
            onValueChange={setTaskSearch}
            clearLabel="清空探测任务搜索"
            placeholder="搜索任务..."
            containerClassName="flex-1 sm:w-52 sm:flex-none"
            className="h-8 rounded-full bg-card text-xs"
          />
          <Button
            type="button"
            size="sm"
            onClick={() => setCreateOpen(true)}
            className="h-8 gap-1.5 whitespace-nowrap rounded-full bg-primary px-3.5 text-xs text-on-primary hover:bg-primary-hover"
          >
            <Plus className="size-3.5" />
            <span>新建探测</span>
          </Button>
        </div>
      </div>

      {/* List-Detail 2-Column Workspace on xl+ */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
      {/* Declarative Probe List */}
      <Card className={`m3-outlined-card gap-0 overflow-hidden py-0 ${activeProbe ? "xl:col-span-7" : "xl:col-span-12"}`}>
        <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <CardTitle className="whitespace-nowrap text-sm font-semibold">声明式探测任务列表</CardTitle>
            <Badge
              variant="secondary"
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="whitespace-nowrap rounded-full bg-primary-container font-mono-num text-xs text-on-primary-container"
            >
              {filteredProbes.length} 个任务
            </Badge>
          </div>
          <span className="hidden whitespace-nowrap font-mono-num text-xs text-muted-foreground sm:inline">
            点击任意行查看规则预览与延迟矩阵
          </span>
        </CardHeader>

        {/* Unified Compact Two-Row Task List (zero horizontal overflow in split view) */}
        <div className="max-h-[560px] divide-y divide-border overflow-y-auto beacon-scroll">
          {filteredProbes.length === 0 && (
            <div className="py-10 text-center text-xs text-muted-foreground">
              未找到匹配的探测任务
            </div>
          )}
          {filteredProbes.map((p) => {
            const stats = probeMatchStats.get(p.id) ?? { matchedCount: 0, syncedCount: 0 };
            const { matchedCount, syncedCount } = stats;
            const allSynced = matchedCount === 0 || syncedCount === matchedCount;
            const isSelected = activeProbe?.id === p.id;
            const selectorText =
              [
                p.selector.groups.length ? `分组: ${p.selector.groups.join(",")}` : "",
                p.selector.tags.length ? `标签: ${p.selector.tags.join(",")}` : "",
              ]
                .filter(Boolean)
                .join(" · ") || "全部节点";

            return (
              <div
                key={p.id}
                onClick={(e) => {
                  if (isInteractiveTarget(e.target, e.currentTarget)) return;
                  setSelectedProbeId(p.id);
                }}
                className={`cursor-pointer space-y-2 px-4 py-3 text-xs transition-colors ${
                  isSelected
                    ? "border-l-2 border-l-primary bg-primary/6"
                    : "border-l-2 border-l-transparent hover:bg-surface/65"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedProbeId(p.id);
                    }}
                    className="min-w-0 flex-1 cursor-pointer space-y-1 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${p.enabled ? "bg-success" : "bg-muted-foreground"}`}
                      />
                      <span className={`whitespace-normal break-words text-sm font-semibold ${isSelected ? "text-primary" : "text-foreground"}`}>
                        {p.name}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pl-3">
                      <Badge
                        variant="secondary"
                        className={`shrink-0 rounded-sm font-mono-num text-[11px] uppercase ${probeKindBadgeClass(p.kind)}`}
                      >
                        {p.kind}
                      </Badge>
                      {p.ip_family && p.ip_family !== "auto" && (
                        <Badge
                          variant="outline"
                          className="shrink-0 rounded-sm font-mono-num text-[10px] uppercase text-muted-foreground"
                        >
                          {p.ip_family}
                        </Badge>
                      )}
                      <Badge
                        variant="secondary"
                        className={`shrink-0 rounded-full font-mono-num text-[11px] ${
                          allSynced ? "bg-success/10 text-success" : "bg-warning/10 text-warning"
                        }`}
                      >
                        {syncedCount}/{matchedCount} {allSynced ? "已同步" : "待下发"}
                      </Badge>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1 pt-0.5" onClick={(e) => e.stopPropagation()}>
                    <Switch
                      aria-label={`启用探测任务 ${p.name}`}
                      checked={p.enabled}
                      onCheckedChange={async (checked) => {
                        try {
                          await toggleProbe(p.id, checked);
                          onProbesChange((prev) =>
                            prev.map((x) => (x.id === p.id ? { ...x, enabled: checked } : x)),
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
                      title="编辑探测任务"
                      aria-label={`编辑探测任务 ${p.name}`}
                      onClick={() => setEditingProbe(p)}
                      className="text-muted-foreground hover:text-primary"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title="删除探测任务"
                      aria-label={`删除探测任务 ${p.name}`}
                      onClick={() => setDeletingProbe(p)}
                      className="text-muted-foreground hover:text-error"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono-num">
                    <span className="truncate text-foreground/85">{p.target}</span>
                    <span className="shrink-0 text-[11px]">{p.interval_sec}s / {p.timeout_ms}ms</span>
                  </div>
                  <code className="shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-mono-num text-[11px]">
                    {selectorText}
                  </code>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {activeProbe && (() => {
        const syncedMatchedCount = activeProbeMatchedNodes.filter(
          (n) => n.synced_version >= n.config_version,
        ).length;
        const allMatchedSynced =
          activeProbeMatchedNodes.length === 0 ||
          syncedMatchedCount === activeProbeMatchedNodes.length;
        const compiledExpr =
          [
            activeProbe.selector.groups.length
              ? `group in [${activeProbe.selector.groups.join(", ")}]`
              : "",
            activeProbe.selector.tags.length
              ? `tags intersect [${activeProbe.selector.tags.join(", ")}]`
              : "",
          ]
            .filter(Boolean)
            .join(" && ") || "* (全部节点)";

        return (
          <Card className="m3-outlined-card gap-0 overflow-hidden py-0 xl:col-span-5 xl:sticky xl:top-20">
            <CardHeader className="flex-col items-start justify-between gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center xl:flex-col xl:items-start">
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm font-semibold">多节点延迟与丢包热力矩阵</CardTitle>
                  <span className="font-mono-num text-xs text-primary">
                    {activeProbe.name}
                  </span>
                </div>
                <p className="mt-0.5 font-mono-num text-xs text-muted-foreground">
                  目标: {activeProbe.target} ({activeProbe.kind.toUpperCase()}) · 最近 1 小时采样 · 命中 {activeProbeMatchedNodes.length}/{nodes.length} 台
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="max-w-xs truncate rounded border border-border bg-surface px-2 py-0.5 font-mono-num text-xs text-muted-foreground">
                  {compiledExpr}
                </code>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 gap-1 rounded-full px-2.5 text-[11px]"
                  onClick={() => {
                    const toTS = Math.floor(Date.now() / 1000);
                    const fromTS = toTS - 3600;
                    window.open(
                      `/api/v1/probes/${encodeURIComponent(activeProbe.id)}/matrix?from=${fromTS}&to=${toTS}&format=csv`,
                      "_blank",
                    );
                  }}
                >
                  <Download className="size-3" />
                  <span>导出 CSV</span>
                </Button>
                <Badge
                  variant="secondary"
                  className={`whitespace-nowrap rounded-full font-mono-num text-xs ${
                    allMatchedSynced
                      ? "bg-success/10 text-success"
                      : "bg-warning/10 text-warning"
                  }`}
                >
                  <span
                    className={`mr-1.5 size-1.5 rounded-full ${
                      allMatchedSynced ? "bg-success" : "bg-warning"
                    }`}
                  />
                  {allMatchedSynced ? "已同步 · 正常" : `待下发 (${syncedMatchedCount}/${activeProbeMatchedNodes.length})`}
                </Badge>
              </div>
            </CardHeader>
            <CardContent
              aria-busy={matrixLoading || undefined}
              className="grid max-h-[540px] grid-cols-1 gap-3 overflow-y-auto beacon-scroll p-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2"
            >
              {matrixLoading && matrixRows.length === 0 ? (
                <div className="col-span-full flex justify-center py-8 text-muted-foreground">
                  <LatticeLoader label="正在加载延迟矩阵" fontSize={12} cellSize={5} />
                </div>
              ) : matrixRows.length === 0 ? (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  暂无命中节点的探测采样数据
                </div>
              ) : (
                matrixRows.map((row, idx) => {
                  const matchedNode = nodeMap.get(row.node_id);
                  const tier = latencyTier(row.avg_ms, row.loss_pct);
                  const series = seriesByNodeId.get(row.node_id) ?? EMPTY_ACTIVITY_SERIES;
                  const animateEntrance = idx < 12;
                  return (
                    <div
                      key={row.node_id}
                      className={`w-full rounded-xl border border-border bg-surface/60 p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-surface${
                        animateEntrance ? " animate-beacon-enter" : ""
                      }`}
                      style={
                        animateEntrance
                          ? { animationDelay: `${Math.min(idx * 30, 240)}ms` }
                          : undefined
                      }
                    >
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <button
                            type="button"
                            onClick={() => onSelectNode(row.node_id)}
                            className="inline-flex min-h-6 min-w-6 max-w-full items-center rounded-sm text-left font-medium text-foreground transition-colors hover:text-primary"
                          >
                            <span className="whitespace-normal break-words">
                              {row.node_name}
                              {matchedNode?.region ? ` (${matchedNode.region})` : ""}
                            </span>
                          </button>
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-mono-num text-[11px] font-medium ${tier.cls}`}
                          >
                            {tier.badge}
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-end justify-between gap-3">
                          <div className="min-w-0 font-mono-num">
                            <div className="flex items-baseline gap-1">
                              <span
                                className={`text-xl font-semibold ${
                                  row.avg_ms >= 150 ? "text-warning" : "text-foreground"
                                }`}
                              >
                                {row.avg_ms}
                              </span>
                              <span className="text-xs text-muted-foreground">ms</span>
                            </div>
                            <div
                              className={`mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] ${
                                row.loss_pct >= 2 ? "text-warning" : "text-muted-foreground"
                              }`}
                            >
                              <span className="whitespace-nowrap">丢包 {row.loss_pct}%</span>
                              {(row.p95_ms ?? 0) > 0 && (
                                <span className="whitespace-nowrap">P95 {row.p95_ms}ms</span>
                              )}
                              {(row.p99_ms ?? 0) > 0 && (
                                <span className="whitespace-nowrap">P99 {row.p99_ms}ms</span>
                              )}
                              {(row.jitter_ms ?? 0) > 0 && (
                                <span className="whitespace-nowrap">抖动 {row.jitter_ms}ms</span>
                              )}
                            </div>
                          </div>
                          {series.length >= 2 ? (
                            <ActivityRibbon
                              compact
                              data={series}
                              label={`${row.node_name} 延迟趋势`}
                              unit="ms"
                              width={150}
                              height={44}
                              strokeWidth={1.8}
                              showGrid={false}
                              showDelta={false}
                              color={tier.stroke}
                              formatValue={formatLatencyValue}
                              className="shrink-0"
                            />
                          ) : (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              采样不足
                            </span>
                          )}
                        </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        );
      })()}
      </div>

      {/* Fleet Three-Network Backhaul Matrix */}
      <BackhaulMatrixCard active={active} onSelectNode={onSelectNode} />

      {/* New Probe Dialog */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) resetCreateErrors();
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>新建声明式网络探测</DialogTitle>
            <DialogDescription>
              创建后将按标签选择器自动匹配并下发至对应在线节点。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateProbe} noValidate className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <FormInputField
                ref={newProbeNameRef}
                containerClassName="space-y-1 sm:col-span-2"
                label="任务名称"
                value={newProbeName}
                onChange={(e) => {
                  setNewProbeName(e.target.value);
                  if (newProbeNameError) setNewProbeNameError(null);
                  if (createProbeError) setCreateProbeError(null);
                }}
                placeholder="例如：东京 ICMP 拨测"
                error={newProbeNameError}
                aria-describedby={createProbeError ? createProbeErrorId : undefined}
                required
                className="bg-surface/60"
              />
              <FormSelectField
                containerClassName="space-y-1"
                label="协议类型"
                value={newProbeKind}
                onValueChange={(v) => setNewProbeKind(v as ProbeKind)}
                triggerClassName="bg-surface/60 font-mono-num"
              >
                <SelectItem value="tcp">TCP</SelectItem>
                <SelectItem value="icmp">ICMP</SelectItem>
                <SelectItem value="http">HTTP</SelectItem>
                <SelectItem value="tls">TLS</SelectItem>
                <SelectItem value="dns">DNS</SelectItem>
                <SelectItem value="ws">WS</SelectItem>
              </FormSelectField>
              <FormSelectField
                containerClassName="space-y-1"
                label="IP 协议族"
                value={newProbeIPFamily}
                onValueChange={(v) => setNewProbeIPFamily(v as ProbeIPFamily)}
                triggerClassName="bg-surface/60 font-mono-num"
              >
                <SelectItem value="auto">自动 (双栈)</SelectItem>
                <SelectItem value="ipv4">仅 IPv4</SelectItem>
                <SelectItem value="ipv6">仅 IPv6</SelectItem>
              </FormSelectField>
            </div>

            <FormInputField
              ref={newProbeTargetRef}
              containerClassName="space-y-1"
              label="探测目标地址"
              value={newProbeTarget}
              onChange={(e) => {
                setNewProbeTarget(e.target.value);
                if (newProbeTargetError) setNewProbeTargetError(null);
                if (createProbeError) setCreateProbeError(null);
              }}
              placeholder="例如：1.1.1.1 或 https://example.com/health"
              error={newProbeTargetError}
              aria-describedby={createProbeError ? createProbeErrorId : undefined}
              required
              className="bg-surface/60 font-mono-num"
            />

            <div className="grid grid-cols-2 gap-3">
              <FormInputField
                containerClassName="space-y-1"
                label="采样周期（秒）"
                type="number"
                min="5"
                value={newProbeInterval}
                onChange={(e) => setNewProbeInterval(e.target.value)}
                className="bg-surface/60 font-mono-num"
              />
              <FormInputField
                containerClassName="space-y-1"
                label="超时时间（毫秒）"
                type="number"
                min="200"
                value={newProbeTimeout}
                onChange={(e) => setNewProbeTimeout(e.target.value)}
                className="bg-surface/60 font-mono-num"
              />
            </div>

            <SelectorEditor
              value={newProbeSelector}
              onChange={setNewProbeSelector}
              nodes={nodes}
              compact
            />

            {createProbeError && (
              <Alert
                id={createProbeErrorId}
                variant="destructive"
                role="alert"
                className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
              >
                <AlertDescription className="text-xs text-error">
                  {createProbeError}
                </AlertDescription>
              </Alert>
            )}

            <DialogFooter className="-mx-5 -mb-4 mt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={creating}
                className="bg-primary text-on-primary hover:bg-primary-hover"
              >
                {creating ? "创建中..." : "新建并自动下发"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {editingProbe && (
        <Suspense fallback={null}>
          <ProbeEditModal
            probe={editingProbe}
            nodes={nodes}
            onClose={() => setEditingProbe(null)}
            onSave={handleSaveProbe}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(deletingProbe)}
        onOpenChange={(open) => {
          if (!open) setDeletingProbe(null);
        }}
        title="确认删除探测任务"
        description={
          deletingProbe
            ? `删除探测任务「${deletingProbe.name}」后将同步下发配置移除对应节点采集项，历史探测采样统计不再展示。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        onConfirm={handleDeleteProbe}
      />
    </div>
  );
}

import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Download, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { BlurFade } from "@/components/ui/blur-fade";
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
import { Input } from "@/components/ui/input";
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
  createProbe,
  deleteProbe,
  fetchProbeMatrix,
  toggleProbe,
  updateProbe,
} from "../api/client";
import { BackhaulMatrixCard } from "../components/BackhaulMatrixCard";
import { SelectorEditor } from "../components/SelectorEditor";

const ProbeEditModal = lazy(() =>
  import("../components/ProbeEditModal").then((m) => ({ default: m.ProbeEditModal })),
);
import type {
  NodeItem,
  ProbeIPFamily,
  ProbeKind,
  ProbeMatrixItem,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
import { matchesSelector } from "../utils/format";

interface ProbesViewProps {
  active: boolean;
  nodes: NodeItem[];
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

function buildSparklinePoints(seedStr: string, avgMs: number): string {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const pts: string[] = [];
  const count = 12;
  const base = Math.max(8, Math.min(20, 14 + (avgMs > 150 ? -3 : 2)));
  for (let i = 0; i < count; i++) {
    hash = (hash * 1664525 + 1013904223) >>> 0;
    const jitter = ((hash % 11) - 5) * 1.1;
    const x = (i / (count - 1)) * 68;
    const y = Math.max(3, Math.min(23, base + jitter));
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(" ");
}

export function ProbesView({
  active,
  nodes,
  probes,
  normalizedQuery,
  onProbesChange,
  onSelectNode,
}: ProbesViewProps) {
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

  const [matrixRows, setMatrixRows] = useState<ProbeMatrixItem[]>([]);
  const [matrixLoading, setMatrixLoading] = useState(false);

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

  const probeMatchStats = useMemo(() => {
    const map = new Map<string, { matchedCount: number; syncedCount: number }>();
    for (const p of probes) {
      let matchedCount = 0;
      let syncedCount = 0;
      for (const n of nodes) {
        if (matchesSelector(n, p.selector)) {
          matchedCount++;
          if (n.synced_version >= n.config_version) syncedCount++;
        }
      }
      map.set(p.id, { matchedCount, syncedCount });
    }
    return map;
  }, [probes, nodes]);

  const activeProbeMatchedNodes = useMemo(
    () => (activeProbe ? nodes.filter((n) => matchesSelector(n, activeProbe.selector)) : []),
    [activeProbe, nodes],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  useEffect(() => {
    if (!active || !activeProbe) {
      setMatrixRows([]);
      return;
    }
    let cancelled = false;
    setMatrixLoading(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - 3600;
    fetchProbeMatrix(activeProbe.id, fromTS, toTS)
      .then((rows) => {
        if (!cancelled) setMatrixRows(rows ?? []);
      })
      .catch(() => {
        if (!cancelled) setMatrixRows([]);
      })
      .finally(() => {
        if (!cancelled) setMatrixLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, activeProbe?.id]);

  const handleCreateProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProbeName.trim() || !newProbeTarget.trim()) {
      toast.warning("请填写完整的探测任务名称与目标地址");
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
      setCreateOpen(false);
      toast.success(`探测任务「${task.name}」已创建并下发至 ${matched} 台节点`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建探测任务失败");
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
            value={probeKindFilter}
            onValueChange={(v) => {
              if (v) setProbeKindFilter(v as "all" | ProbeKind);
            }}
            className="inline-flex max-w-full items-center overflow-x-auto no-scrollbar rounded-full border border-border bg-card p-0.5"
          >
            {(["all", "icmp", "tcp", "http", "tls", "dns", "ws"] as const).map((k) => (
              <ToggleGroupItem
                key={k}
                value={k}
                className="h-7 shrink-0 whitespace-nowrap rounded-full px-3 font-mono-num text-xs uppercase text-muted-foreground hover:text-foreground data-[state=on]:bg-primary-container data-[state=on]:font-semibold data-[state=on]:text-on-primary-container"
              >
                {k === "all" ? "全部" : k}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="relative flex-1 sm:w-52 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={taskSearch}
              onChange={(e) => setTaskSearch(e.target.value)}
              placeholder="搜索任务..."
              className="h-8 rounded-full bg-card pl-8 text-xs"
            />
          </div>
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
              className="whitespace-nowrap rounded-full bg-primary-container font-mono-num text-xs text-on-primary-container"
            >
              {filteredProbes.length} 个任务
            </Badge>
          </div>
          <span className="hidden whitespace-nowrap font-mono-num text-xs text-muted-foreground sm:inline">
            点击任意行查看规则预览与延迟矩阵
          </span>
        </CardHeader>

        {/* Mobile Card List */}
        <div className="max-h-[520px] divide-y divide-border overflow-y-auto beacon-scroll md:hidden">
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
                onClick={() => setSelectedProbeId(p.id)}
                className={`cursor-pointer space-y-2 p-3.5 text-xs ${isSelected ? "bg-primary/5" : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${p.enabled ? "bg-success" : "bg-muted-foreground"}`}
                    />
                    <span className={`truncate text-sm font-semibold ${isSelected ? "text-primary" : ""}`}>
                      {p.name}
                    </span>
                    <Badge
                      variant="secondary"
                      className={`shrink-0 rounded-sm font-mono-num text-[11px] uppercase ${probeKindBadgeClass(p.kind)}`}
                    >
                      {p.kind}
                    </Badge>
                  </div>
                  <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    <Switch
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
                      onClick={() => setDeletingProbe(p)}
                      className="text-muted-foreground hover:text-error"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-muted-foreground">
                  <span className="truncate">{p.target}</span>
                  <span className="shrink-0">{p.interval_sec}s / {p.timeout_ms}ms</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-num text-[11px]">
                    {selectorText}
                  </code>
                  <Badge
                    variant="secondary"
                    className={`rounded-full font-mono-num text-[11px] ${
                      allSynced ? "bg-success/10 text-success" : "bg-warning/10 text-warning"
                    }`}
                  >
                    {syncedCount}/{matchedCount} {allSynced ? "已同步" : "待下发"}
                  </Badge>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block">
          <Table containerClassName="max-h-[540px] overflow-auto beacon-scroll">
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <TableRow className="bg-surface/80 hover:bg-surface/80">
                <TableHead className="whitespace-nowrap pl-4 text-xs font-medium text-muted-foreground">任务名称</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">协议</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">探测目标地址</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">周期 / 超时</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">声明式选择器</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">下发同步</TableHead>
                <TableHead className="whitespace-nowrap pr-4 text-right text-xs font-medium text-muted-foreground">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="text-sm">
              {filteredProbes.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-xs text-muted-foreground">
                    未找到匹配的探测任务
                  </TableCell>
                </TableRow>
              )}
              {filteredProbes.map((p) => {
                const stats = probeMatchStats.get(p.id) ?? { matchedCount: 0, syncedCount: 0 };
                const { matchedCount, syncedCount } = stats;
                const allSynced = matchedCount === 0 || syncedCount === matchedCount;
                const isSelected = activeProbe?.id === p.id;
                const selectorText =
                  [
                    p.selector.groups.length
                      ? `分组: ${p.selector.groups.join(",")}`
                      : "",
                    p.selector.tags.length ? `标签: ${p.selector.tags.join(",")}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ") || "全部节点";

                return (
                  <TableRow
                    key={p.id}
                    onClick={() => setSelectedProbeId(p.id)}
                    className={`cursor-pointer ${
                      isSelected ? "bg-primary/5" : "hover:bg-surface/70"
                    }`}
                  >
                    <TableCell className="pl-4 font-semibold">
                      <span
                        className={`inline-flex items-center gap-2 ${
                          isSelected ? "text-primary" : ""
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${
                            p.enabled ? "bg-success" : "bg-muted-foreground"
                          }`}
                        />
                        {p.name}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="inline-flex items-center gap-1">
                        <Badge
                          variant="secondary"
                          className={`rounded-sm font-mono-num text-xs uppercase ${probeKindBadgeClass(p.kind)}`}
                        >
                          {p.kind}
                        </Badge>
                        {p.ip_family && p.ip_family !== "auto" && (
                          <Badge
                            variant="outline"
                            className="rounded-sm font-mono-num text-[10px] uppercase text-muted-foreground"
                          >
                            {p.ip_family}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono-num text-xs">{p.target}</TableCell>
                    <TableCell className="font-mono-num text-xs text-muted-foreground">
                      {p.interval_sec}s / {p.timeout_ms}ms
                    </TableCell>
                    <TableCell>
                      <code className="rounded border border-border bg-surface px-2 py-0.5 font-mono-num text-xs">
                        {selectorText}
                      </code>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="secondary"
                        className={`rounded-full font-mono-num text-xs ${
                          allSynced
                            ? "bg-success/10 text-success"
                            : "bg-warning/10 text-warning"
                        }`}
                      >
                        {syncedCount}/{matchedCount} {allSynced ? "已同步" : "待下发"}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="pr-4 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <Switch
                          checked={p.enabled}
                          onCheckedChange={async (checked) => {
                            try {
                              await toggleProbe(p.id, checked);
                              onProbesChange((prev) =>
                                prev.map((x) =>
                                  x.id === p.id ? { ...x, enabled: checked } : x,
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
                          title="编辑探测任务"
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
                          onClick={() => setDeletingProbe(p)}
                          className="text-muted-foreground hover:text-error"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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
            <CardContent className="grid max-h-[540px] grid-cols-1 gap-3 overflow-y-auto beacon-scroll p-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              {matrixLoading ? (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  正在加载延迟矩阵...
                </div>
              ) : matrixRows.length === 0 ? (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  暂无命中节点的探测采样数据
                </div>
              ) : (
                matrixRows.map((row, idx) => {
                  const matchedNode = nodeMap.get(row.node_id);
                  const tier = latencyTier(row.avg_ms, row.loss_pct);
                  const sparkPoints = buildSparklinePoints(`${activeProbe.id}:${row.node_id}`, row.avg_ms);
                  return (
                    <BlurFade
                      key={`${activeProbe.id}-${row.node_id}`}
                      delay={Math.min(idx * 0.03, 0.24)}
                      duration={0.22}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectNode(row.node_id)}
                        className="w-full rounded-xl border border-border bg-surface/60 p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-surface"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate font-medium text-foreground">
                            {row.node_name}
                            {matchedNode?.region ? ` (${matchedNode.region})` : ""}
                          </span>
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-mono-num text-[11px] font-medium ${tier.cls}`}
                          >
                            {tier.badge}
                          </span>
                        </div>
                        <div className="mt-2.5 flex items-end justify-between gap-3">
                          <div className="font-mono-num">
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
                              className={`mt-0.5 text-[11px] ${
                                row.loss_pct >= 2 ? "text-warning" : "text-muted-foreground"
                              }`}
                            >
                              丢包 {row.loss_pct}%
                              {(row.p95_ms ?? 0) > 0 ? ` · P95 ${row.p95_ms}ms` : ""}
                              {(row.p99_ms ?? 0) > 0 ? ` · P99 ${row.p99_ms}ms` : ""}
                              {(row.jitter_ms ?? 0) > 0 ? ` · 抖动 ${row.jitter_ms}ms` : ""}
                            </div>
                          </div>
                          <svg
                            viewBox="0 0 68 26"
                            className="h-7 w-20 shrink-0 overflow-visible"
                            aria-hidden="true"
                          >
                            <polyline
                              fill="none"
                              stroke={tier.stroke}
                              strokeWidth="1.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              points={sparkPoints}
                            />
                          </svg>
                        </div>
                      </button>
                    </BlurFade>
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
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>新建声明式网络探测</DialogTitle>
            <DialogDescription>
              创建后将按标签选择器自动匹配并下发至对应在线节点。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateProbe} className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-medium text-muted-foreground">任务名称</label>
                <Input
                  value={newProbeName}
                  onChange={(e) => setNewProbeName(e.target.value)}
                  placeholder="例如：东京 ICMP 拨测"
                  className="bg-surface/60"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">协议类型</label>
                <Select
                  value={newProbeKind}
                  onValueChange={(v) => setNewProbeKind(v as ProbeKind)}
                >
                  <SelectTrigger className="w-full bg-surface/60 font-mono-num">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tcp">TCP</SelectItem>
                    <SelectItem value="icmp">ICMP</SelectItem>
                    <SelectItem value="http">HTTP</SelectItem>
                    <SelectItem value="tls">TLS</SelectItem>
                    <SelectItem value="dns">DNS</SelectItem>
                    <SelectItem value="ws">WS</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">IP 协议族</label>
                <Select
                  value={newProbeIPFamily}
                  onValueChange={(v) => setNewProbeIPFamily(v as ProbeIPFamily)}
                >
                  <SelectTrigger className="w-full bg-surface/60 font-mono-num">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动 (双栈)</SelectItem>
                    <SelectItem value="ipv4">仅 IPv4</SelectItem>
                    <SelectItem value="ipv6">仅 IPv6</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">探测目标地址</label>
              <Input
                value={newProbeTarget}
                onChange={(e) => setNewProbeTarget(e.target.value)}
                placeholder="例如：1.1.1.1 或 https://example.com/health"
                className="bg-surface/60 font-mono-num"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">采样周期（秒）</label>
                <Input
                  type="number"
                  min="5"
                  value={newProbeInterval}
                  onChange={(e) => setNewProbeInterval(e.target.value)}
                  className="bg-surface/60 font-mono-num"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">超时时间（毫秒）</label>
                <Input
                  type="number"
                  min="200"
                  value={newProbeTimeout}
                  onChange={(e) => setNewProbeTimeout(e.target.value)}
                  className="bg-surface/60 font-mono-num"
                />
              </div>
            </div>

            <SelectorEditor
              value={newProbeSelector}
              onChange={setNewProbeSelector}
              nodes={nodes}
              compact
            />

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

import { useEffect, useMemo, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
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
import { ProbeEditModal } from "../components/ProbeEditModal";
import { SelectorEditor } from "../components/SelectorEditor";
import type {
  NodeItem,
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

export function ProbesView({
  active,
  nodes,
  probes,
  normalizedQuery,
  onProbesChange,
  onSelectNode,
}: ProbesViewProps) {
  const [probeKindFilter, setProbeKindFilter] = useState<"all" | ProbeKind>("all");
  const [selectedProbeId, setSelectedProbeId] = useState<string>("");
  const [editingProbe, setEditingProbe] = useState<ProbeTask | null>(null);

  const [newProbeName, setNewProbeName] = useState("");
  const [newProbeKind, setNewProbeKind] = useState<ProbeKind>("tcp");
  const [newProbeTarget, setNewProbeTarget] = useState("");
  const [newProbeInterval, setNewProbeInterval] = useState("60");
  const [newProbeTimeout, setNewProbeTimeout] = useState("3000");
  const [newProbeSelector, setNewProbeSelector] = useState<SelectorRule>({
    groups: [],
    tags: [],
  });

  const [matrixRows, setMatrixRows] = useState<ProbeMatrixItem[]>([]);
  const [matrixLoading, setMatrixLoading] = useState(false);

  const filteredProbes = useMemo(
    () =>
      probes.filter(
        (p) =>
          (probeKindFilter === "all" || p.kind === probeKindFilter) &&
          (!normalizedQuery ||
            p.name.toLowerCase().includes(normalizedQuery) ||
            p.target.toLowerCase().includes(normalizedQuery)),
      ),
    [probes, probeKindFilter, normalizedQuery],
  );

  const activeProbe = useMemo(
    () => probes.find((p) => p.id === selectedProbeId) ?? probes[0] ?? null,
    [probes, selectedProbeId],
  );

  const activeProbeMatchedNodes = useMemo(
    () => (activeProbe ? nodes.filter((n) => matchesSelector(n, activeProbe.selector)) : []),
    [activeProbe, nodes],
  );

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // M4 P4: Single request GET /api/v1/probes/{id}/matrix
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
    try {
      const task = await createProbe({
        name: newProbeName.trim(),
        kind: newProbeKind,
        target: newProbeTarget.trim(),
        interval_sec: Math.max(5, Math.round(Number(newProbeInterval) || 60)),
        timeout_ms: Math.max(200, Math.round(Number(newProbeTimeout) || 3000)),
        selector: newProbeSelector,
      });
      onProbesChange((prev) => [task, ...prev]);
      setSelectedProbeId(task.id);
      const matched = nodes.filter((n) => matchesSelector(n, task.selector)).length;
      setNewProbeName("");
      setNewProbeTarget("");
      setNewProbeSelector({ groups: [], tags: [] });
      toast.success(`探测任务「${task.name}」已创建并下发至 ${matched} 台节点`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建探测任务失败");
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

  const handleDeleteProbe = async (probeId: string) => {
    try {
      await deleteProbe(probeId);
      onProbesChange((prev) => prev.filter((p) => p.id !== probeId));
      toast.success("已删除探测任务并重算下发策略");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除探测任务失败");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-[26px] leading-tight font-bold tracking-tight">
            网络探测 · 多点拨测
          </h1>
          <p className="mt-1 text-[13px] text-text-secondary">
            基于声明式标签选择器下发 ICMP / TCP / HTTP 拨测策略与链路延迟矩阵
          </p>
        </div>
        <div className="inline-flex items-center rounded border border-border bg-surface p-0.5">
          {(["all", "icmp", "tcp", "http"] as const).map((k) => (
            <Button
              key={k}
              type="button"
              size="xs"
              variant={probeKindFilter === k ? "outline" : "ghost"}
              onClick={() => setProbeKindFilter(k)}
              className={`font-mono-num uppercase ${
                probeKindFilter === k ? "bg-card text-primary shadow-2xs" : ""
              }`}
            >
              {k === "all" ? "全部" : k}
            </Button>
          ))}
        </div>
      </div>

      {/* 新建探测任务（M6 F5 多分组/多标签 + 实时命中预览） */}
      <Card className="bg-surface py-4 shadow-none">
        <CardContent className="px-4">
          <form onSubmit={handleCreateProbe} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
              <Input
                value={newProbeName}
                onChange={(e) => setNewProbeName(e.target.value)}
                placeholder="任务名称 (如: 东京ICMP)"
                className="bg-card shadow-none sm:col-span-2"
              />
              <Select
                value={newProbeKind}
                onValueChange={(v) => setNewProbeKind(v as ProbeKind)}
              >
                <SelectTrigger className="w-full bg-card font-mono-num shadow-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="tcp">TCP</SelectItem>
                  <SelectItem value="icmp">ICMP</SelectItem>
                  <SelectItem value="http">HTTP</SelectItem>
                </SelectContent>
              </Select>
              <Input
                value={newProbeTarget}
                onChange={(e) => setNewProbeTarget(e.target.value)}
                placeholder="目标 (如: 1.1.1.1 或 URL)"
                className="bg-card font-mono-num shadow-none sm:col-span-2"
              />
              <Button type="submit">新建并自动下发</Button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Input
                type="number"
                min="5"
                value={newProbeInterval}
                onChange={(e) => setNewProbeInterval(e.target.value)}
                placeholder="周期(秒)"
                className="h-8 bg-card font-mono-num text-xs shadow-none"
              />
              <Input
                type="number"
                min="200"
                value={newProbeTimeout}
                onChange={(e) => setNewProbeTimeout(e.target.value)}
                placeholder="超时(毫秒)"
                className="h-8 bg-card font-mono-num text-xs shadow-none"
              />
            </div>

            <SelectorEditor
              value={newProbeSelector}
              onChange={setNewProbeSelector}
              nodes={nodes}
              compact
            />
          </form>
        </CardContent>
      </Card>

      {/* 声明式探测任务列表 */}
      <Card className="gap-0 overflow-hidden py-0 shadow-none">
        <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <CardTitle className="text-base font-bold">声明式探测任务列表</CardTitle>
            <Badge
              variant="secondary"
              className="rounded-full bg-primary/10 font-mono-num text-primary"
            >
              {filteredProbes.length} 个任务
            </Badge>
          </div>
          <span className="font-mono-num text-xs text-text-muted">
            点击任意行查看规则预览与延迟矩阵
          </span>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow className="bg-surface hover:bg-surface">
              <TableHead className="pl-4 text-xs text-text-secondary">任务名称</TableHead>
              <TableHead className="text-xs text-text-secondary">协议</TableHead>
              <TableHead className="text-xs text-text-secondary">探测目标地址</TableHead>
              <TableHead className="text-xs text-text-secondary">周期 / 超时</TableHead>
              <TableHead className="text-xs text-text-secondary">声明式标签选择器</TableHead>
              <TableHead className="text-xs text-text-secondary">下发同步</TableHead>
              <TableHead className="pr-4 text-right text-xs text-text-secondary">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="text-[13px]">
            {filteredProbes.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-xs text-text-secondary">
                  未找到匹配的探测任务
                </TableCell>
              </TableRow>
            )}
            {filteredProbes.map((p) => {
              const matched = nodes.filter((n) => matchesSelector(n, p.selector));
              // M4 L3: count matched nodes with synced_version >= config_version
              const syncedCount = matched.filter(
                (n) => n.synced_version >= n.config_version,
              ).length;
              const allSynced = matched.length === 0 || syncedCount === matched.length;
              const isSelected = activeProbe?.id === p.id;
              const selectorText =
                [
                  p.selector.groups.length
                    ? `groups: ${p.selector.groups.join(",")}`
                    : "",
                  p.selector.tags.length ? `tags: ${p.selector.tags.join(",")}` : "",
                ]
                  .filter(Boolean)
                  .join(", ") || "all nodes";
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
                          p.enabled ? "bg-success" : "bg-text-muted"
                        }`}
                      />
                      {p.name}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="secondary"
                      className={`rounded-sm font-mono-num uppercase ${
                        p.kind === "http"
                          ? "bg-success/10 text-success"
                          : p.kind === "tcp"
                            ? "bg-accent/10 text-accent"
                            : "bg-primary/10 text-primary"
                      }`}
                    >
                      {p.kind}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono-num">{p.target}</TableCell>
                  <TableCell className="font-mono-num text-text-secondary">
                    {p.interval_sec}s / {p.timeout_ms}ms
                  </TableCell>
                  <TableCell>
                    <code className="rounded border border-border bg-surface px-2 py-0.5 font-mono-num text-[11px]">
                      {selectorText}
                    </code>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="secondary"
                      className={`rounded-full font-mono-num ${
                        allSynced
                          ? "bg-success/10 text-success"
                          : "bg-warning/10 text-warning"
                      }`}
                    >
                      {syncedCount}/{matched.length} {allSynced ? "synced" : "pending"}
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
                        className="text-text-muted hover:text-primary"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="删除探测任务"
                        onClick={() => void handleDeleteProbe(p.id)}
                        className="text-text-muted hover:text-error"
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
      </Card>

      {activeProbe && (
        <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
          <Card className="py-4 shadow-none lg:col-span-4">
            <CardContent className="space-y-4 px-4">
              <div className="border-b border-border pb-3">
                <h2 className="text-base font-bold">声明式规则与命中预览</h2>
                <p className="mt-0.5 text-xs text-primary">当前选中: {activeProbe.name}</p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary">编译后下发表达式</span>
                  <span className="text-text-muted">自动匹配</span>
                </div>
                <pre className="overflow-x-auto rounded border border-border bg-surface p-3 font-mono-num text-xs text-primary">
                  <code>
                    {[
                      activeProbe.selector.groups.length
                        ? `group in [${activeProbe.selector.groups.join(", ")}]`
                        : "",
                      activeProbe.selector.tags.length
                        ? `tags intersect [${activeProbe.selector.tags.join(", ")}]`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" && ") || "* (all online agents)"}
                  </code>
                </pre>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary">实时命中节点列表</span>
                  <span className="font-mono-num text-primary">
                    已命中 {activeProbeMatchedNodes.length}/{nodes.length} 台
                  </span>
                </div>
                <div className="divide-y divide-border-subtle rounded border border-border bg-surface/50">
                  {activeProbeMatchedNodes.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onSelectNode(m.id)}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] hover:bg-surface"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <span
                          className={`size-1.5 rounded-full ${
                            m.status === "online" ? "bg-success" : "bg-warning"
                          }`}
                        />
                        {m.name} ({m.region})
                      </span>
                      <span className="font-mono-num text-xs text-text-secondary">
                        {m.synced_version >= m.config_version
                          ? `v${m.synced_version}`
                          : `pending v${m.config_version}`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="gap-0 overflow-hidden py-0 shadow-none lg:col-span-8">
            <CardHeader className="border-b border-border px-4 py-3">
              <CardTitle className="text-base font-bold">多节点实时延迟与丢包矩阵</CardTitle>
              <p className="font-mono-num text-xs text-text-secondary">
                目标: {activeProbe.target} ({activeProbe.kind.toUpperCase()}) · 最近 1 小时采样
              </p>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
              {matrixLoading ? (
                <div className="col-span-full py-8 text-center text-xs text-text-secondary">
                  正在加载延迟矩阵...
                </div>
              ) : matrixRows.length === 0 ? (
                <div className="col-span-full py-8 text-center text-xs text-text-secondary">
                  暂无命中节点的探测采样数据
                </div>
              ) : (
                matrixRows.map((row) => {
                  const matchedNode = nodeMap.get(row.node_id);
                  return (
                    <button
                      key={row.node_id}
                      type="button"
                      onClick={() => onSelectNode(row.node_id)}
                      className="rounded border border-border bg-surface p-3.5 text-left transition-colors hover:border-primary/40"
                    >
                      <div className="flex items-center justify-between text-xs text-text-secondary">
                        <span className="truncate">
                          {row.node_name}
                          {matchedNode?.region ? ` (${matchedNode.region})` : ""}
                        </span>
                        <span
                          className={`shrink-0 font-mono-num ${
                            row.loss_pct >= 2 ? "text-warning" : "text-success"
                          }`}
                        >
                          {row.loss_pct}% 丢包
                        </span>
                      </div>
                      <div
                        className={`mt-2 font-mono-num text-[22px] font-bold ${
                          row.avg_ms >= 80 ? "text-warning" : ""
                        }`}
                      >
                        {row.avg_ms} ms
                      </div>
                      <Progress
                        value={Math.min(100, Math.max(10, row.avg_ms))}
                        className="mt-2 h-1.5 bg-surface-container"
                      />
                    </button>
                  );
                })
              )}
            </CardContent>
          </Card>
        </section>
      )}

      <ProbeEditModal
        probe={editingProbe}
        nodes={nodes}
        onClose={() => setEditingProbe(null)}
        onSave={handleSaveProbe}
      />
    </div>
  );
}

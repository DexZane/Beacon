import { useEffect, useMemo, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

function latencyTier(avgMs: number, lossPct: number) {
  if (lossPct >= 10 || avgMs >= 300) {
    return { badge: "高延迟/异常", cls: "bg-error/10 text-error" };
  }
  if (lossPct >= 2 || avgMs >= 150) {
    return { badge: "轻微抖动", cls: "bg-warning/10 text-warning" };
  }
  if (avgMs >= 50) {
    return { badge: "正常", cls: "bg-primary/10 text-primary" };
  }
  return { badge: "优秀", cls: "bg-success/10 text-success" };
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
  const [createOpen, setCreateOpen] = useState(false);
  const [deletingProbe, setDeletingProbe] = useState<ProbeTask | null>(null);

  const [newProbeName, setNewProbeName] = useState("");
  const [newProbeKind, setNewProbeKind] = useState<ProbeKind>("tcp");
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
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            网络探测 · 多点拨测
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            基于声明式标签选择器下发 ICMP / TCP / HTTP 拨测策略与链路延迟矩阵
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-full border border-border bg-card p-0.5">
            {(["all", "icmp", "tcp", "http"] as const).map((k) => (
              <Button
                key={k}
                type="button"
                size="xs"
                variant={probeKindFilter === k ? "secondary" : "ghost"}
                onClick={() => setProbeKindFilter(k)}
                className={`whitespace-nowrap rounded-full px-3 font-mono-num uppercase ${
                  probeKindFilter === k
                    ? "bg-primary-container font-semibold text-on-primary-container hover:bg-primary-container/90"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {k === "all" ? "全部" : k}
              </Button>
            ))}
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

      {/* Declarative Probe List */}
      <Card className="m3-outlined-card gap-0 overflow-hidden py-0">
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
          <span className="whitespace-nowrap font-mono-num text-xs text-muted-foreground">
            点击任意行查看规则预览与延迟矩阵
          </span>
        </CardHeader>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface/60 hover:bg-surface/60">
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
                const matched = nodes.filter((n) => matchesSelector(n, p.selector));
                const syncedCount = matched.filter(
                  (n) => n.synced_version >= n.config_version,
                ).length;
                const allSynced = matched.length === 0 || syncedCount === matched.length;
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
                      <Badge
                        variant="secondary"
                        className={`rounded-sm font-mono-num text-xs uppercase ${
                          p.kind === "http"
                            ? "bg-success/10 text-success"
                            : p.kind === "tcp"
                              ? "bg-primary/10 text-primary"
                              : "bg-warning/10 text-warning"
                        }`}
                      >
                        {p.kind}
                      </Badge>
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
                        {syncedCount}/{matched.length} {allSynced ? "已同步" : "待下发"}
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

      {activeProbe && (
        <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
          <Card className="apple-card border-0 py-4 lg:col-span-4">
            <CardContent className="space-y-4 px-4">
              <div className="border-b border-border pb-3">
                <h2 className="text-sm font-semibold">声明式规则与命中预览</h2>
                <p className="mt-0.5 text-xs text-primary">当前选中: {activeProbe.name}</p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">编译后下发表达式</span>
                  <span className="text-muted-foreground">自动匹配</span>
                </div>
                <pre className="overflow-x-auto rounded-md border border-border bg-surface p-3 font-mono-num text-xs text-primary">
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
                      .join(" && ") || "* (全部在线节点)"}
                  </code>
                </pre>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">实时命中节点列表</span>
                  <span className="font-mono-num text-primary">
                    已命中 {activeProbeMatchedNodes.length}/{nodes.length} 台
                  </span>
                </div>
                <div className="divide-y divide-border-subtle rounded-md border border-border bg-surface/50">
                  {activeProbeMatchedNodes.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onSelectNode(m.id)}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-surface"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <span
                          className={`size-1.5 rounded-full ${
                            m.status === "online" ? "bg-success" : "bg-warning"
                          }`}
                        />
                        {m.name} ({m.region || "默认区"})
                      </span>
                      <span className="font-mono-num text-xs text-muted-foreground">
                        {m.synced_version >= m.config_version
                          ? `已同步 v${m.synced_version}`
                          : `待下发 v${m.config_version}`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="apple-card gap-0 overflow-hidden border-0 py-0 lg:col-span-8">
            <CardHeader className="border-b border-border px-4 py-3">
              <CardTitle className="text-sm font-semibold">多节点延迟与丢包热力矩阵</CardTitle>
              <p className="font-mono-num text-xs text-muted-foreground">
                目标: {activeProbe.target} ({activeProbe.kind.toUpperCase()}) · 最近 1 小时采样
              </p>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
              {matrixLoading ? (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  正在加载延迟矩阵...
                </div>
              ) : matrixRows.length === 0 ? (
                <div className="col-span-full py-8 text-center text-xs text-muted-foreground">
                  暂无命中节点的探测采样数据
                </div>
              ) : (
                matrixRows.map((row) => {
                  const matchedNode = nodeMap.get(row.node_id);
                  const tier = latencyTier(row.avg_ms, row.loss_pct);
                  return (
                    <button
                      key={row.node_id}
                      type="button"
                      onClick={() => onSelectNode(row.node_id)}
                      className="rounded-md border border-border bg-surface/60 p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-surface"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate font-medium text-foreground">
                          {row.node_name}
                          {matchedNode?.region ? ` (${matchedNode.region})` : ""}
                        </span>
                        <span
                          className={`shrink-0 rounded-sm px-1.5 py-0.5 font-mono-num text-xs font-medium ${tier.cls}`}
                        >
                          {tier.badge}
                        </span>
                      </div>
                      <div className="mt-2.5 flex items-baseline justify-between font-mono-num">
                        <span className="text-xl font-semibold text-foreground">
                          {row.avg_ms} ms
                        </span>
                        <span
                          className={`text-xs ${
                            row.loss_pct >= 2 ? "text-warning" : "text-muted-foreground"
                          }`}
                        >
                          丢包 {row.loss_pct}%
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </CardContent>
          </Card>
        </section>
      )}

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
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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

      <ProbeEditModal
        probe={editingProbe}
        nodes={nodes}
        onClose={() => setEditingProbe(null)}
        onSave={handleSaveProbe}
      />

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

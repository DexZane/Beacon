import { useMemo, useState } from "react";
import {
  BellOff,
  CheckCircle2,
  ExternalLink,
  FilterX,
  GitCompareArrows,
  Pencil,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { batchPatchNodes, fetchNodes } from "../api/client";
import { AgentVersionBadge } from "../components/AgentVersionBadge";
import type { NodeItem } from "../types/contract";
import {
  formatBytes,
  formatClock,
  formatExpiry,
  formatPrice,
  trafficTypeLabel,
} from "../utils/format";

interface FleetViewProps {
  nodes: NodeItem[];
  searchFilteredNodes: NodeItem[];
  groups: string[];
  allTags: string[];
  serverVersion: string;
  onNodesChange: (updater: (prev: NodeItem[]) => NodeItem[]) => void;
  onClearSearch: () => void;
  onSelectNode: (id: string) => void;
  onEditNode: (id: string) => void;
  onOpenCompare: (initialIds?: string[]) => void;
  onNavigateSystem: () => void;
}

export function FleetView({
  nodes,
  searchFilteredNodes,
  groups,
  allTags,
  serverVersion,
  onNodesChange,
  onClearSearch,
  onSelectNode,
  onEditNode,
  onOpenCompare,
  onNavigateSystem,
}: FleetViewProps) {
  const [fleetGroup, setFleetGroup] = useState<string>("__all__");
  const [fleetTag, setFleetTag] = useState<string>("__all__");
  const [fleetStatus, setFleetStatus] = useState<
    "__all__" | "online" | "grace" | "offline" | "muted"
  >("__all__");
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batchGroupDraft, setBatchGroupDraft] = useState("");
  const [batchTagsDraft, setBatchTagsDraft] = useState("");
  const [batchQuotaGbDraft, setBatchQuotaGbDraft] = useState("");

  const nowUnix = Math.floor(Date.now() / 1000);
  const onlineCount = nodes.filter(
    (n) => n.status === "online" || n.status === "muted",
  ).length;
  const graceCount = nodes.filter((n) => n.status === "grace").length;

  const filteredFleetNodes = useMemo(() => {
    return searchFilteredNodes.filter((n) => {
      if (fleetGroup !== "__all__" && n.group !== fleetGroup) return false;
      if (fleetTag !== "__all__" && !n.tags.includes(fleetTag)) return false;
      const isMuted = n.muted_until > nowUnix;
      if (fleetStatus === "online" && n.status !== "online") return false;
      if (fleetStatus === "grace" && n.status !== "grace") return false;
      if (fleetStatus === "offline" && n.status !== "offline") return false;
      if (fleetStatus === "muted" && !isMuted) return false;
      return true;
    });
  }, [searchFilteredNodes, fleetGroup, fleetTag, fleetStatus, nowUnix]);

  const handleBatchMute = async () => {
    if (checkedIds.length === 0) return;
    const count = checkedIds.length;
    const ids = [...checkedIds];
    const nextMuted = Math.floor(Date.now() / 1000) + 7200;
    try {
      await batchPatchNodes({ ids, muted_until: nextMuted });
      onNodesChange((prev) =>
        prev.map((n) => (ids.includes(n.id) ? { ...n, muted_until: nextMuted } : n)),
      );
      setCheckedIds([]);
      toast.success(`已批量静默 ${count} 台节点告警 2 小时`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量静默失败");
    }
  };

  const handleBatchApplyMeta = async () => {
    if (checkedIds.length === 0) return;
    const ids = [...checkedIds];
    const patch: Parameters<typeof batchPatchNodes>[0] = { ids };
    let changed = false;

    if (batchGroupDraft.trim()) {
      patch.group = batchGroupDraft.trim();
      changed = true;
    }
    if (batchTagsDraft.trim()) {
      patch.tags = batchTagsDraft
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      changed = true;
    }
    if (batchQuotaGbDraft.trim() !== "") {
      const gb = Number(batchQuotaGbDraft.trim());
      if (!Number.isNaN(gb) && gb >= 0) {
        patch.traffic_limit = Math.round(gb * 1024 * 1024 * 1024);
        changed = true;
      }
    }
    if (!changed) {
      toast.warning("请至少输入分组、标签或月流量配额(GB)其中一项");
      return;
    }
    try {
      await batchPatchNodes(patch);
      const fresh = await fetchNodes();
      onNodesChange(() => fresh ?? []);
      setCheckedIds([]);
      setBatchGroupDraft("");
      setBatchTagsDraft("");
      setBatchQuotaGbDraft("");
      toast.success(`已批量更新 ${ids.length} 台节点配置并同步策略`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量更新失败");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-[26px] leading-tight font-bold tracking-tight">
            基础设施 (Fleet)
          </h1>
          <p className="mt-1 text-[13px] text-text-secondary">
            实时监控全球边缘与核心节点资源水位、网络吞吐、Agent 版本及策略同步状态
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {nodes.length >= 2 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                onOpenCompare(checkedIds.length >= 2 ? checkedIds.slice(0, 6) : undefined)
              }
            >
              <GitCompareArrows className="size-3.5 text-primary" />
              <span>
                {checkedIds.length >= 2
                  ? `对比已选 (${Math.min(6, checkedIds.length)})`
                  : "多节点对比"}
              </span>
            </Button>
          )}
          <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
            总节点 <strong className="ml-1">{nodes.length}</strong>
          </Badge>
          <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
            <span className="mr-1.5 size-1.5 rounded-full bg-success" />
            在线 <strong className="ml-1 text-success">{onlineCount}</strong>
          </Badge>
          <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
            <span className="mr-1.5 size-1.5 rounded-full bg-warning" />
            宽限 <strong className="ml-1 text-warning">{graceCount}</strong>
          </Badge>
        </div>
      </div>

      <Card className="bg-surface py-3 shadow-none">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-text-secondary">分组:</span>
              {["__all__", ...groups].map((g) => (
                <Button
                  key={g}
                  type="button"
                  size="xs"
                  variant={fleetGroup === g ? "outline" : "ghost"}
                  onClick={() => setFleetGroup(g)}
                  className={
                    fleetGroup === g
                      ? "border-primary/40 bg-card text-primary shadow-2xs"
                      : "bg-card text-text-secondary"
                  }
                >
                  {g === "__all__" ? "全部" : g}
                </Button>
              ))}
            </div>

            <Separator orientation="vertical" className="hidden h-4 sm:block" />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-text-secondary">标签:</span>
              {allTags.slice(0, 6).map((t) => (
                <Button
                  key={t}
                  type="button"
                  size="xs"
                  variant={fleetTag === t ? "outline" : "ghost"}
                  onClick={() => setFleetTag((cur) => (cur === t ? "__all__" : t))}
                  className={
                    fleetTag === t
                      ? "border-primary/40 bg-card text-primary shadow-2xs"
                      : "bg-card text-text-secondary"
                  }
                >
                  #{t}
                </Button>
              ))}
            </div>

            <Separator orientation="vertical" className="hidden h-4 sm:block" />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-text-secondary">状态:</span>
              {(
                [
                  ["online", "在线", "bg-success"],
                  ["grace", "宽限", "bg-warning"],
                  ["offline", "离线", "bg-error"],
                  ["muted", "静默", "bg-text-muted"],
                ] as const
              ).map(([st, lbl, dot]) => (
                <Button
                  key={st}
                  type="button"
                  size="xs"
                  variant={fleetStatus === st ? "outline" : "ghost"}
                  onClick={() => setFleetStatus((cur) => (cur === st ? "__all__" : st))}
                  className={
                    fleetStatus === st
                      ? "border-primary/40 bg-card text-primary shadow-2xs"
                      : "bg-card text-text-secondary"
                  }
                >
                  <span className={`size-1.5 rounded-full ${dot}`} />
                  {lbl}
                </Button>
              ))}
            </div>
          </div>

          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              setFleetGroup("__all__");
              setFleetTag("__all__");
              setFleetStatus("__all__");
            }}
          >
            <FilterX className="size-3.5" />
            <span>重置筛选</span>
          </Button>
        </CardContent>
      </Card>

      {checkedIds.length > 0 && (
        <Card className="border-primary/25 bg-primary/5 py-3 shadow-none">
          <CardContent className="space-y-2.5 px-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[13px]">
                <CheckCircle2 className="size-4 text-primary" />
                <span>
                  已选 <strong className="font-mono-num text-primary">{checkedIds.length}</strong>{" "}
                  台节点
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {checkedIds.length >= 2 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onOpenCompare(checkedIds.slice(0, 6))}
                  >
                    <GitCompareArrows className="size-3.5 text-primary" />
                    <span>曲线对比</span>
                  </Button>
                )}
                <Button type="button" size="xs" variant="outline" onClick={handleBatchMute}>
                  <BellOff className="size-3.5 text-warning" />
                  <span>批量静默 2h</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setCheckedIds([])}
                >
                  取消选择
                </Button>
                <Button type="button" size="xs" onClick={onNavigateSystem}>
                  <Terminal className="size-3.5" />
                  <span>生成安装命令</span>
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-4">
              <Input
                value={batchGroupDraft}
                onChange={(e) => setBatchGroupDraft(e.target.value)}
                placeholder="新分组 (如: prod)"
                className="h-8 bg-card text-xs shadow-none"
              />
              <Input
                value={batchTagsDraft}
                onChange={(e) => setBatchTagsDraft(e.target.value)}
                placeholder="新标签 (逗号分隔)"
                className="h-8 bg-card text-xs shadow-none"
              />
              <Input
                value={batchQuotaGbDraft}
                onChange={(e) => setBatchQuotaGbDraft(e.target.value)}
                placeholder="月流量限额 GB (0=不限)"
                className="h-8 bg-card font-mono-num text-xs shadow-none"
              />
              <Button type="button" size="sm" className="h-8 text-xs" onClick={handleBatchApplyMeta}>
                应用批量变更
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="overflow-hidden py-0 shadow-none">
        <Table>
          <TableHeader>
            <TableRow className="bg-surface hover:bg-surface">
              <TableHead className="w-10 pl-4">
                <Checkbox
                  checked={
                    filteredFleetNodes.length > 0 &&
                    checkedIds.length === filteredFleetNodes.length
                  }
                  onCheckedChange={(checked) =>
                    setCheckedIds(checked ? filteredFleetNodes.map((n) => n.id) : [])
                  }
                />
              </TableHead>
              <TableHead className="text-xs text-text-secondary">节点与 IP</TableHead>
              <TableHead className="text-xs text-text-secondary">分组与标签</TableHead>
              <TableHead className="text-xs text-text-secondary">状态</TableHead>
              <TableHead className="text-xs text-text-secondary">CPU / 内存</TableHead>
              <TableHead className="text-right text-xs text-text-secondary">
                实时带宽 (↑/↓)
              </TableHead>
              <TableHead className="text-xs text-text-secondary">月度配额</TableHead>
              <TableHead className="pr-4 text-right text-xs text-text-secondary">
                策略同步
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="text-[13px]">
            {filteredFleetNodes.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="py-10 text-center text-xs text-text-secondary">
                  当前筛选条件下暂无节点
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => {
                      onClearSearch();
                      setFleetGroup("__all__");
                      setFleetTag("__all__");
                      setFleetStatus("__all__");
                    }}
                    className="ml-2 px-1"
                  >
                    重置全部筛选
                  </Button>
                </TableCell>
              </TableRow>
            )}
            {filteredFleetNodes.map((n) => {
              const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
              const isChecked = checkedIds.includes(n.id);
              const isMuted = n.muted_until > nowUnix;
              const isSynced = n.synced_version >= n.config_version;
              return (
                <TableRow
                  key={n.id}
                  className={isChecked ? "bg-primary/5" : "hover:bg-surface/70"}
                >
                  <TableCell className="pl-4">
                    <Checkbox
                      checked={isChecked}
                      onCheckedChange={(checked) =>
                        setCheckedIds((prev) =>
                          checked ? [...prev, n.id] : prev.filter((x) => x !== n.id),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="group text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 font-semibold group-hover:text-primary">
                        <span>{n.name}</span>
                        <AgentVersionBadge
                          agentVersion={n.agent_version}
                          serverVersion={serverVersion}
                          compact
                        />
                        <ExternalLink className="size-3 text-text-muted group-hover:text-primary" />
                      </div>
                      <div className="font-mono-num text-[11px] text-text-muted">
                        {n.ipv4 || "--"} · {n.region}
                        {n.provider ? ` · ${n.provider}` : ""}
                      </div>
                      {((n.price && n.price > 0) || (n.expired_at && n.expired_at > 0)) && (() => {
                        const exp = formatExpiry(n.expired_at);
                        const priceText = formatPrice(n.price, n.currency, n.billing_cycle);
                        return (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono-num text-[10px]">
                            {priceText && (
                              <span className="text-primary">
                                {priceText}
                                {n.auto_renew ? " (自动续费)" : ""}
                              </span>
                            )}
                            {exp.dateStr && (
                              <span className={exp.urgent ? "text-warning" : "text-text-muted"}>
                                {exp.dateStr} · {exp.label}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </button>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="outline" className="rounded-sm bg-card text-[11px]">
                        {n.group}
                      </Badge>
                      {n.tags.map((t) => (
                        <Badge
                          key={t}
                          variant="secondary"
                          className="rounded-sm bg-surface text-[11px] font-normal text-text-secondary"
                        >
                          {t}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="secondary"
                      className={`rounded-full ${
                        isMuted
                          ? "bg-surface-dim text-text-secondary"
                          : n.status === "online"
                            ? "bg-success/10 text-success"
                            : n.status === "grace"
                              ? "bg-warning/10 text-warning"
                              : "bg-error/10 text-error"
                      }`}
                    >
                      <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                      {isMuted
                        ? "已静默"
                        : n.status === "online"
                          ? "在线"
                          : n.status === "grace"
                            ? "宽限期"
                            : "离线"}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="w-36 space-y-1 font-mono-num text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span className="w-6 text-text-muted">CPU</span>
                        <Progress
                          value={Math.min(100, n.live.cpu)}
                          className="h-1.5 flex-1 bg-surface-container"
                        />
                        <span className="w-8 text-right">{Math.round(n.live.cpu)}%</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="w-6 text-text-muted">MEM</span>
                        <Progress
                          value={Math.min(100, ramPct)}
                          className="h-1.5 flex-1 bg-surface-container [&_[data-slot=progress-indicator]]:bg-accent"
                        />
                        <span className="w-8 text-right">{Math.round(ramPct)}%</span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono-num text-xs">
                    <div className="text-primary">↑ {formatBytes(n.live.net_out_bps, true)}</div>
                    <div className="text-accent">↓ {formatBytes(n.live.net_in_bps, true)}</div>
                  </TableCell>
                  <TableCell className="min-w-[116px]">
                    <div className="flex flex-col gap-1">
                      <div className="flex justify-between font-mono-num text-[11px] text-text-secondary">
                        <span>{formatBytes(n.quota_used)}</span>
                        <span>
                          {n.traffic_limit > 0 ? formatBytes(n.traffic_limit) : "不限"}
                        </span>
                      </div>
                      <Progress
                        value={n.traffic_limit > 0 ? Math.min(100, n.quota_pct) : 15}
                        className="h-1.5 bg-surface-container"
                      />
                      <div className="text-[10px] text-text-muted">
                        {trafficTypeLabel(n.traffic_limit_type)} · {n.traffic_reset_day}日重置
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <div className="text-right">
                        <Badge
                          variant="secondary"
                          className={`font-mono-num ${
                            isMuted
                              ? "bg-surface-dim text-text-secondary"
                              : isSynced
                                ? "bg-success/10 text-success"
                                : "bg-warning/10 text-warning"
                          }`}
                        >
                          {isMuted
                            ? "silenced"
                            : isSynced
                              ? `synced v${n.synced_version}`
                              : `pending v${n.config_version}`}
                        </Badge>
                        <div className="mt-0.5 font-mono-num text-[10px] text-text-muted">
                          {formatClock(n.last_seen_at)}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="编辑节点自定义配置"
                        onClick={() => onEditNode(n.id)}
                        className="text-text-muted hover:text-primary"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

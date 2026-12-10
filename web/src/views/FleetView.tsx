import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  ArrowUpDown,
  BellOff,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Eye,
  FilterX,
  GitCompareArrows,
  MemoryStick,
  Microchip,
  MoreHorizontal,
  Network,
  Pencil,
  RefreshCw,
  Server,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  batchPatchNodes,
  fetchLatestRelease,
  fetchNodes,
  upgradeNodeAgent,
} from "../api/client";
import { AgentVersionBadge } from "../components/AgentVersionBadge";
import { BatchOpsModal } from "../components/BatchOpsModal";
import { summarizeNodeGPUs } from "../components/NodeGpuCard";
import { OsIcon } from "../components/OsIcon";
import { RegionFlag } from "../components/RegionFlag";
import type { NodeItem } from "../types/contract";
import {
  formatBytes,
  formatClock,
  formatExpiry,
  formatPrice,
  trafficTypeLabel,
} from "../utils/format";

export type FleetStatusFilter = "__all__" | "online" | "grace" | "offline" | "muted";
export type FleetSortKey = "default" | "cpu" | "ram" | "traffic" | "expiry" | "gpu_free" | "gpu_temp";

export interface FleetPresetFilter {
  status?: FleetStatusFilter;
  sort?: FleetSortKey;
  nonce: number;
}

interface FleetViewProps {
  nodes: NodeItem[];
  searchFilteredNodes: NodeItem[];
  groups: string[];
  allTags: string[];
  serverVersion: string;
  presetFilter?: FleetPresetFilter | null;
  onNodesChange: (updater: (prev: NodeItem[]) => NodeItem[]) => void;
  onClearSearch: () => void;
  onSelectNode: (id: string) => void;
  onEditNode: (id: string) => void;
  onOpenCompare: (initialIds?: string[]) => void;
  onNavigateSystem: () => void;
}

const FLEET_PREFS_KEY = "beacon_fleet_prefs";

const VALID_STATUSES = new Set<FleetStatusFilter>(["__all__", "online", "grace", "offline", "muted"]);
const VALID_SORTS = new Set<FleetSortKey>(["default", "cpu", "ram", "traffic", "expiry", "gpu_free", "gpu_temp"]);

function loadFleetPrefs(): {
  group: string;
  tag: string;
  status: FleetStatusFilter;
  sort: FleetSortKey;
} {
  try {
    const raw = window.localStorage.getItem(FLEET_PREFS_KEY);
    if (!raw) return { group: "__all__", tag: "__all__", status: "__all__", sort: "default" };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const status = typeof parsed.status === "string" && VALID_STATUSES.has(parsed.status as FleetStatusFilter)
      ? (parsed.status as FleetStatusFilter)
      : "__all__";
    const sort = typeof parsed.sort === "string" && VALID_SORTS.has(parsed.sort as FleetSortKey)
      ? (parsed.sort as FleetSortKey)
      : "default";
    return {
      group: typeof parsed.group === "string" ? parsed.group : "__all__",
      tag: typeof parsed.tag === "string" ? parsed.tag : "__all__",
      status,
      sort,
    };
  } catch {
    return { group: "__all__", tag: "__all__", status: "__all__", sort: "default" };
  }
}

export function FleetView({
  nodes,
  searchFilteredNodes,
  groups,
  allTags,
  serverVersion,
  presetFilter,
  onNodesChange,
  onClearSearch,
  onSelectNode,
  onEditNode,
  onOpenCompare,
}: FleetViewProps) {
  const initialPrefs = useMemo(() => loadFleetPrefs(), []);
  const [fleetGroup, setFleetGroup] = useState<string>(initialPrefs.group);
  const [fleetTag, setFleetTag] = useState<string>(initialPrefs.tag);
  const [fleetStatus, setFleetStatus] = useState<FleetStatusFilter>(initialPrefs.status);
  const [fleetSort, setFleetSort] = useState<FleetSortKey>(initialPrefs.sort);

  useEffect(() => {
    if (!presetFilter) return;
    setFleetGroup("__all__");
    setFleetTag("__all__");
    if (presetFilter.status !== undefined) setFleetStatus(presetFilter.status);
    if (presetFilter.sort !== undefined) setFleetSort(presetFilter.sort);
  }, [presetFilter]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        FLEET_PREFS_KEY,
        JSON.stringify({ group: fleetGroup, tag: fleetTag, status: fleetStatus, sort: fleetSort }),
      );
    } catch {
      // ignore storage quota errors
    }
  }, [fleetGroup, fleetTag, fleetStatus, fleetSort]);
  const [refreshing, setRefreshing] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batchGroupDraft, setBatchGroupDraft] = useState("");
  const [batchTagsDraft, setBatchTagsDraft] = useState("");
  const [batchQuotaGbDraft, setBatchQuotaGbDraft] = useState("");
  const [confirmMuteOpen, setConfirmMuteOpen] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [batchOpsOpen, setBatchOpsOpen] = useState(false);
  const [upgradingBatch, setUpgradingBatch] = useState(false);

  const handleBatchUpgrade = async (targetIds?: string[]) => {
    if (upgradingBatch) return;
    const candidates = (targetIds && targetIds.length > 0
      ? nodes.filter((n) => targetIds.includes(n.id))
      : nodes
    ).filter((n) => n.status === "online" || n.status === "muted");
    if (candidates.length === 0) {
      toast.warning("没有可升级的在线节点");
      return;
    }
    setUpgradingBatch(true);
    try {
      const rel = await fetchLatestRelease(true);
      let dispatched = 0;
      let skipped = 0;
      for (const n of candidates) {
        const osRaw = (n.os || "").toLowerCase();
        const osKey = osRaw.includes("darwin") || osRaw.includes("mac")
          ? "darwin"
          : osRaw.includes("win")
            ? "windows"
            : "linux";
        const archRaw = (n.arch || "").toLowerCase();
        const archKey = archRaw.includes("arm64") || archRaw.includes("aarch64") ? "arm64" : "amd64";
        const asset = rel.assets[`${osKey}-${archKey}`];
        if (!asset?.url) {
          skipped++;
          continue;
        }
        try {
          await upgradeNodeAgent(n.id, {
            version: rel.version,
            url: asset.url,
            sha256: asset.sha256,
          });
          dispatched++;
        } catch {
          skipped++;
        }
      }
      if (dispatched > 0) {
        toast.success(
          `已向 ${dispatched} 台在线节点下发 ${rel.version} 升级指令${skipped > 0 ? `（跳过 ${skipped} 台）` : ""}`,
        );
      } else {
        toast.error(`未成功下发升级指令（目标版本 ${rel.version}，请检查资产架构匹配）`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "拉取最新 Release 失败");
    } finally {
      setUpgradingBatch(false);
    }
  };

  const nowUnix = Math.floor(Date.now() / 1000);
  const onlineCount = nodes.filter(
    (n) => n.status === "online" || n.status === "muted",
  ).length;
  const offlineCount = nodes.filter((n) => n.status === "offline").length;
  const graceCount = nodes.filter((n) => n.status === "grace").length;
  const mutedCount = nodes.filter((n) => n.muted_until > nowUnix).length;

  const handleRefreshNodes = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const fresh = await fetchNodes();
      onNodesChange(() => fresh ?? []);
      toast.success("节点列表已刷新");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "刷新失败");
    } finally {
      setRefreshing(false);
    }
  };

  const filteredFleetNodes = useMemo(() => {
    const list = searchFilteredNodes.filter((n) => {
      if (fleetGroup !== "__all__" && n.group !== fleetGroup) return false;
      if (fleetTag !== "__all__" && !n.tags.includes(fleetTag)) return false;
      const isMuted = n.muted_until > nowUnix;
      if (fleetStatus === "online" && n.status !== "online") return false;
      if (fleetStatus === "grace" && n.status !== "grace") return false;
      if (fleetStatus === "offline" && n.status !== "offline") return false;
      if (fleetStatus === "muted" && !isMuted) return false;
      return true;
    });
    if (fleetSort === "default") return list;
    return [...list].sort((a, b) => {
      if (fleetSort === "cpu") return b.live.cpu - a.live.cpu;
      if (fleetSort === "ram") {
        const ra = a.mem_total > 0 ? a.live.ram_used / a.mem_total : 0;
        const rb = b.mem_total > 0 ? b.live.ram_used / b.mem_total : 0;
        return rb - ra;
      }
      if (fleetSort === "traffic") {
        return ((b.period_in ?? 0) + (b.period_out ?? 0)) - ((a.period_in ?? 0) + (a.period_out ?? 0));
      }
      if (fleetSort === "expiry") {
        const ea = a.expired_at || Number.MAX_SAFE_INTEGER;
        const eb = b.expired_at || Number.MAX_SAFE_INTEGER;
        return ea - eb;
      }
      if (fleetSort === "gpu_free") {
        const ga = summarizeNodeGPUs(a.live.gpus);
        const gb = summarizeNodeGPUs(b.live.gpus);
        const fa = ga ? ga.totalMB - ga.usedMB : -1;
        const fb = gb ? gb.totalMB - gb.usedMB : -1;
        return fb - fa;
      }
      if (fleetSort === "gpu_temp") {
        const ga = summarizeNodeGPUs(a.live.gpus);
        const gb = summarizeNodeGPUs(b.live.gpus);
        const ta = ga ? ga.maxTemp : -1;
        const tb = gb ? gb.maxTemp : -1;
        return tb - ta;
      }
      return 0;
    });
  }, [searchFilteredNodes, fleetGroup, fleetTag, fleetStatus, fleetSort, nowUnix]);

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
      setConfirmMuteOpen(false);
      toast.success(`已批量静默 ${count} 台节点告警 2 小时`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量静默失败");
    }
  };

  const buildBatchMetaPatch = () => {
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
    return { ids, patch, changed };
  };

  const requestBatchApply = () => {
    if (checkedIds.length === 0) return;
    const { changed } = buildBatchMetaPatch();
    if (!changed) {
      toast.warning("请至少输入分组、标签或月流量配额(GB)其中一项");
      return;
    }
    setConfirmApplyOpen(true);
  };

  const handleBatchApplyMeta = async () => {
    const { ids, patch, changed } = buildBatchMetaPatch();
    if (!changed || ids.length === 0) return;
    try {
      await batchPatchNodes(patch);
      const fresh = await fetchNodes();
      onNodesChange(() => fresh ?? []);
      setCheckedIds([]);
      setBatchGroupDraft("");
      setBatchTagsDraft("");
      setBatchQuotaGbDraft("");
      setConfirmApplyOpen(false);
      toast.success(`已批量更新 ${ids.length} 台节点配置并同步策略`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量更新失败");
    }
  };

  return (
    <div className="space-y-4">
      {/* Header: Title + Interactive Status Quick Filter Pills + Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-1 text-xl font-semibold tracking-tight text-foreground">
            基础设施
          </h1>
          {([
            { key: "__all__" as const, label: "全部", count: nodes.length, dot: "bg-primary" },
            { key: "online" as const, label: "在线", count: onlineCount, dot: "bg-success" },
            { key: "offline" as const, label: "离线", count: offlineCount, dot: "bg-error" },
            ...(graceCount > 0 || fleetStatus === "grace"
              ? [{ key: "grace" as const, label: "宽限", count: graceCount, dot: "bg-warning" }]
              : []),
            ...(mutedCount > 0 || fleetStatus === "muted"
              ? [{ key: "muted" as const, label: "已静默", count: mutedCount, dot: "bg-muted-foreground" }]
              : []),
          ]).map((pill) => {
            const active = fleetStatus === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() =>
                  setFleetStatus((prev) =>
                    prev === pill.key && pill.key !== "__all__" ? "__all__" : pill.key,
                  )
                }
                className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 font-mono-num text-xs transition-colors ${
                  active
                    ? "border-primary/35 bg-primary-container font-medium text-on-primary-container"
                    : "border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground"
                }`}
              >
                <span className={`size-1.5 rounded-full ${pill.dot}`} />
                <span>{pill.label}</span>
                <span className="opacity-75">{pill.count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onlineCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={upgradingBatch}
              onClick={() => void handleBatchUpgrade(checkedIds.length > 0 ? checkedIds : undefined)}
              className="h-8 whitespace-nowrap rounded-full bg-card px-3 text-xs"
            >
              <ArrowUpCircle className={`size-3.5 text-primary ${upgradingBatch ? "animate-spin" : ""}`} />
              <span>
                {upgradingBatch
                  ? "升级下发中..."
                  : checkedIds.length > 0
                    ? `升级已选 (${checkedIds.length})`
                    : "一键升级全部"}
              </span>
            </Button>
          )}
          {nodes.length >= 2 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                onOpenCompare(checkedIds.length >= 2 ? checkedIds.slice(0, 6) : undefined)
              }
              className="h-8 whitespace-nowrap rounded-full bg-card px-3 text-xs"
            >
              <GitCompareArrows className="size-3.5 text-primary" />
              <span>
                {checkedIds.length >= 2
                  ? `对比已选 (${Math.min(6, checkedIds.length)})`
                  : "多节点对比"}
              </span>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void handleRefreshNodes()}
            className="h-8 whitespace-nowrap rounded-full bg-card px-3 text-xs"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {/* Single-Row Dropdown Filter Bar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <Select value={fleetGroup} onValueChange={setFleetGroup}>
            <SelectTrigger size="sm" className="h-8 w-full rounded-full bg-card px-3 text-xs sm:w-auto sm:min-w-[110px]">
              <span className="text-muted-foreground">分组:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {allTags.length > 0 && (
            <Select value={fleetTag} onValueChange={setFleetTag}>
              <SelectTrigger size="sm" className="h-8 w-full rounded-full bg-card px-3 text-xs sm:w-auto sm:min-w-[110px]">
                <span className="text-muted-foreground">标签:</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部</SelectItem>
                {allTags.map((t) => (
                  <SelectItem key={t} value={t}>
                    #{t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <Select
            value={fleetStatus}
            onValueChange={(v) => setFleetStatus(v as typeof fleetStatus)}
          >
            <SelectTrigger size="sm" className="h-8 w-full rounded-full bg-card px-3 text-xs sm:w-auto sm:min-w-[110px]">
              <span className="text-muted-foreground">状态:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部</SelectItem>
              <SelectItem value="online">在线</SelectItem>
              <SelectItem value="grace">宽限</SelectItem>
              <SelectItem value="offline">离线</SelectItem>
              <SelectItem value="muted">已静默</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={fleetSort}
            onValueChange={(v) => setFleetSort(v as typeof fleetSort)}
          >
            <SelectTrigger size="sm" className="h-8 w-full rounded-full bg-card px-3 text-xs sm:w-auto sm:min-w-[125px]">
              <span className="text-muted-foreground">排序:</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">默认顺序</SelectItem>
              <SelectItem value="cpu">CPU 使用率</SelectItem>
              <SelectItem value="ram">内存使用率</SelectItem>
              <SelectItem value="gpu_free">空闲显存</SelectItem>
              <SelectItem value="gpu_temp">GPU 温度</SelectItem>
              <SelectItem value="traffic">月度流量</SelectItem>
              <SelectItem value="expiry">到期时间</SelectItem>
            </SelectContent>
          </Select>

          {(fleetGroup !== "__all__" || fleetTag !== "__all__" || fleetStatus !== "__all__" || fleetSort !== "default") && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setFleetGroup("__all__");
                setFleetTag("__all__");
                setFleetStatus("__all__");
                setFleetSort("default");
              }}
              className="col-span-2 h-8 justify-self-start whitespace-nowrap rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground sm:col-span-1"
            >
              <FilterX className="size-3.5" />
              <span>重置</span>
            </Button>
          )}
        </div>

        <span className="self-end font-mono-num text-xs text-muted-foreground sm:self-auto">
          共 {filteredFleetNodes.length} 个节点
        </span>
      </div>

      {/* Selected Rows Batch Toolbar */}
      {checkedIds.length > 0 && (
        <Card className="border-primary/25 bg-primary/5 py-3 shadow-none">
          <CardContent className="space-y-2.5 px-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm">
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
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setBatchOpsOpen(true)}
                >
                  <Terminal className="size-3.5 text-primary" />
                  <span>批量巡检</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setConfirmMuteOpen(true)}
                >
                  <BellOff className="size-3.5 text-warning" />
                  <span>批量静默 2h</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setCheckedIds([])}
                >
                  取消选择
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-4">
              <Input
                value={batchGroupDraft}
                onChange={(e) => setBatchGroupDraft(e.target.value)}
                placeholder="覆盖分组 (如: prod)"
                className="h-8 bg-card text-xs"
              />
              <Input
                value={batchTagsDraft}
                onChange={(e) => setBatchTagsDraft(e.target.value)}
                placeholder="覆盖标签 (逗号分隔)"
                className="h-8 bg-card text-xs"
              />
              <Input
                value={batchQuotaGbDraft}
                onChange={(e) => setBatchQuotaGbDraft(e.target.value)}
                placeholder="月流量限额 GB (0=不限)"
                className="h-8 bg-card font-mono-num text-xs"
              />
              <Button
                type="button"
                size="sm"
                className="h-8 bg-primary text-xs text-on-primary hover:bg-primary-hover"
                onClick={requestBatchApply}
              >
                应用批量变更
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Node Fleet Table & Mobile Cards */}
      <Card className="m3-outlined-card overflow-hidden py-0">
        {/* Mobile Card List */}
        <div className="max-h-[68vh] divide-y divide-border overflow-y-auto beacon-scroll md:hidden">
          {filteredFleetNodes.length === 0 && (
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Server className="size-4" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">当前筛选条件下暂无节点</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    onClearSearch();
                    setFleetGroup("__all__");
                    setFleetTag("__all__");
                    setFleetStatus("__all__");
                  }}
                >
                  重置全部筛选
                </Button>
              </EmptyContent>
            </Empty>
          )}
          {filteredFleetNodes.map((n) => {
            const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
            const isChecked = checkedIds.includes(n.id);
            const isMuted = n.muted_until > nowUnix;
            const isSynced = n.synced_version >= n.config_version;
            const unlimited = n.traffic_limit <= 0;
            const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
            const exp = formatExpiry(n.expired_at);
            const priceText = formatPrice(n.price, n.currency, n.billing_cycle);

            return (
              <div
                key={n.id}
                className={`space-y-2.5 p-3.5 ${isChecked ? "bg-primary/5" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Checkbox
                      checked={isChecked}
                      className="mt-1"
                      onCheckedChange={(checked) =>
                        setCheckedIds((prev) =>
                          checked ? [...prev, n.id] : prev.filter((x) => x !== n.id),
                        )
                      }
                    />
                    <button
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="min-w-0 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                        <RegionFlag region={n.region} size="sm" />
                        <span className="truncate">{n.name}</span>
                        <AgentVersionBadge
                          agentVersion={n.agent_version}
                          serverVersion={serverVersion}
                          compact
                        />
                        {(() => {
                          const gpu = summarizeNodeGPUs(n.live.gpus);
                          if (!gpu) return null;
                          return (
                            <Badge
                              variant="secondary"
                              className={`rounded-full px-1.5 py-0 font-mono-num text-[10px] ${
                                gpu.maxTemp >= 80
                                  ? "bg-error/10 text-error"
                                  : gpu.maxTemp >= 65
                                    ? "bg-warning/10 text-warning"
                                    : "bg-primary/10 text-primary"
                              }`}
                            >
                              <Microchip className="mr-0.5 size-3" />
                              {gpu.count}×GPU · 显存 {gpu.vramPct}% · {gpu.maxTemp.toFixed(0)}°C
                            </Badge>
                          );
                        })()}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono-num text-[11px] text-muted-foreground">
                        <OsIcon os={n.os} size="xs" />
                        <span>
                          {n.ipv4 || "--"} · {n.region || "默认区"}
                          {n.provider ? ` · ${n.provider}` : ""}
                        </span>
                      </div>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Badge
                      variant="secondary"
                      className={`rounded-full text-[11px] ${
                        isMuted
                          ? "bg-surface-dim text-muted-foreground"
                          : n.status === "online"
                            ? "bg-success/10 text-success"
                            : n.status === "grace"
                              ? "bg-warning/10 text-warning"
                              : "bg-error/10 text-error"
                      }`}
                    >
                      <span className="mr-1 size-1.5 rounded-full bg-current" />
                      {isMuted
                        ? "已静默"
                        : n.status === "online"
                          ? "在线"
                          : n.status === "grace"
                            ? "宽限期"
                            : "离线"}
                    </Badge>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          title="节点操作"
                          className="text-muted-foreground hover:text-primary"
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40 text-xs">
                        <DropdownMenuItem onClick={() => onSelectNode(n.id)}>
                          <Eye className="size-3.5" />
                          <span>查看详情</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => onEditNode(n.id)}>
                          <Pencil className="size-3.5" />
                          <span>编辑配置</span>
                        </DropdownMenuItem>
                        {nodes.length >= 2 && (
                          <DropdownMenuItem onClick={() => onOpenCompare([n.id])}>
                            <GitCompareArrows className="size-3.5" />
                            <span>多节点对比</span>
                          </DropdownMenuItem>
                        )}
                        {(n.status === "online" || n.status === "muted") && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              disabled={upgradingBatch}
                              onClick={() => void handleBatchUpgrade([n.id])}
                            >
                              <ArrowUpCircle className="size-3.5" />
                              <span>升级探针</span>
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 rounded-lg border border-border-subtle bg-surface/50 px-3 py-2 font-mono-num text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <Cpu className="size-3 text-primary/80" />
                        <span>CPU</span>
                      </span>
                      <span>{Math.round(n.live.cpu)}%</span>
                    </div>
                    <Progress value={Math.min(100, n.live.cpu)} variant="cpu" className="h-1.5 bg-surface-container" />
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <MemoryStick className="size-3 text-chart-4" />
                        <span>MEM</span>
                      </span>
                      <span>{Math.round(ramPct)}%</span>
                    </div>
                    <Progress
                      value={Math.min(100, ramPct)}
                      variant="ram"
                      className="h-1.5 bg-surface-container"
                    />
                  </div>
                  <div className="flex flex-col justify-between text-right">
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-end gap-1 text-primary">
                        <ArrowUp className="size-3 shrink-0" />
                        <span>{formatBytes(n.live.net_out_bps, true)}</span>
                      </div>
                      <div className="flex items-center justify-end gap-1 text-success">
                        <ArrowDown className="size-3 shrink-0" />
                        <span>{formatBytes(n.live.net_in_bps, true)}</span>
                      </div>
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {unlimited
                        ? `月流量 ${formatBytes(periodUsed)}`
                        : `${formatBytes(n.quota_used)} / ${formatBytes(n.traffic_limit)}`}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1">
                    <Badge variant="outline" className="rounded-sm bg-card px-1.5 py-0 text-[11px]">
                      {n.group}
                    </Badge>
                    {n.tags.slice(0, 3).map((t) => (
                      <Badge
                        key={t}
                        variant="secondary"
                        className="rounded-sm bg-surface px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
                      >
                        {t}
                      </Badge>
                    ))}
                    {(priceText || exp.dateStr) && (
                      <span className={`font-mono-num ${exp.urgent ? "text-warning" : "text-muted-foreground"}`}>
                        {priceText ? `${priceText} ` : ""}
                        {exp.dateStr ? `· ${exp.label}` : ""}
                      </span>
                    )}
                  </div>
                  <Badge
                    variant="secondary"
                    className={`font-mono-num text-[11px] ${
                      isMuted
                        ? "bg-surface-dim text-muted-foreground"
                        : isSynced
                          ? "bg-success/10 text-success"
                          : "bg-warning/10 text-warning"
                    }`}
                  >
                    {isMuted
                      ? "已静默"
                      : isSynced
                        ? `v${n.synced_version}`
                        : `待下发 v${n.config_version}`}
                  </Badge>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block">
          <Table containerClassName="max-h-[68vh] overflow-auto beacon-scroll">
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <TableRow className="bg-surface/80 hover:bg-surface/80">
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
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">节点与 IP</TableHead>
                <TableHead className="hidden whitespace-nowrap text-xs font-medium text-muted-foreground 2xl:table-cell">到期与成本</TableHead>
                <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">分组与标签</TableHead>
                <TableHead className="w-[84px] min-w-[84px] whitespace-nowrap text-xs font-medium text-muted-foreground">状态</TableHead>
                <TableHead className="w-[156px] min-w-[156px] whitespace-nowrap text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Cpu className="size-3.5 text-primary/80" />
                    <span>CPU / 内存</span>
                  </span>
                </TableHead>
                <TableHead className="w-[128px] min-w-[128px] max-w-[128px] whitespace-nowrap text-right text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center justify-end gap-1">
                    <ArrowUpDown className="size-3.5 text-success" />
                    <span>实时带宽</span>
                  </span>
                </TableHead>
                <TableHead className="w-[164px] min-w-[164px] whitespace-nowrap text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Network className="size-3.5 text-warning" />
                    <span>月度流量</span>
                  </span>
                </TableHead>
                <TableHead className="w-[136px] min-w-[136px] whitespace-nowrap pr-4 text-right text-xs font-medium text-muted-foreground">
                  策略同步
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="text-sm">
              {filteredFleetNodes.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9} className="p-0">
                    <Empty className="py-10">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <Server className="size-4" />
                        </EmptyMedia>
                        <EmptyTitle className="text-sm">当前筛选条件下暂无节点</EmptyTitle>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            onClearSearch();
                            setFleetGroup("__all__");
                            setFleetTag("__all__");
                            setFleetStatus("__all__");
                          }}
                        >
                          重置全部筛选
                        </Button>
                      </EmptyContent>
                    </Empty>
                  </TableCell>
                </TableRow>
              )}
              {filteredFleetNodes.map((n) => {
                const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
                const isChecked = checkedIds.includes(n.id);
                const isMuted = n.muted_until > nowUnix;
                const isSynced = n.synced_version >= n.config_version;
                const unlimited = n.traffic_limit <= 0;
                const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
                const exp = formatExpiry(n.expired_at);
                const priceText = formatPrice(n.price, n.currency, n.billing_cycle);

                return (
                  <TableRow
                    key={n.id}
                    onClick={() => onSelectNode(n.id)}
                    className={`cursor-pointer transition-colors ${isChecked ? "bg-primary/5" : "hover:bg-surface/70"}`}
                  >
                    <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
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
                      <div className="group text-left">
                        <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold group-hover:text-primary">
                          <RegionFlag region={n.region} size="sm" />
                          <span>{n.name}</span>
                          <AgentVersionBadge
                            agentVersion={n.agent_version}
                            serverVersion={serverVersion}
                            compact
                          />
                          {(() => {
                            const gpu = summarizeNodeGPUs(n.live.gpus);
                            if (!gpu) return null;
                            return (
                              <Badge
                                variant="secondary"
                                className={`rounded-full px-1.5 py-0 font-mono-num text-[10px] ${
                                  gpu.maxTemp >= 80
                                    ? "bg-error/10 text-error"
                                    : gpu.maxTemp >= 65
                                      ? "bg-warning/10 text-warning"
                                      : "bg-primary/10 text-primary"
                                }`}
                              >
                                <Microchip className="mr-0.5 size-3" />
                                {gpu.count}×GPU · 显存 {gpu.vramPct}% · {gpu.maxTemp.toFixed(0)}°C
                              </Badge>
                            );
                          })()}
                          <ExternalLink className="size-3 text-muted-foreground group-hover:text-primary" />
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 font-mono-num text-xs text-muted-foreground">
                          <OsIcon os={n.os} size="xs" />
                          <span>
                            {n.ipv4 || "--"} · {n.region || "默认区"}
                            {n.provider ? ` · ${n.provider}` : ""}
                          </span>
                        </div>
                        {(priceText || exp.dateStr) && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono-num text-[11px] 2xl:hidden">
                            {priceText && <span className="text-foreground/80">{priceText}</span>}
                            {exp.dateStr && (
                              <span className={exp.urgent ? "text-warning" : "text-muted-foreground"}>
                                {exp.label}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="hidden font-mono-num text-xs 2xl:table-cell">
                      {priceText || exp.dateStr ? (
                        <div className="space-y-0.5">
                          {priceText && (
                            <div className="text-foreground">
                              {priceText}
                              {n.auto_renew ? " (自动续费)" : ""}
                            </div>
                          )}
                          {exp.dateStr && (
                            <div className={exp.urgent ? "text-warning" : "text-muted-foreground"}>
                              {exp.dateStr} · {exp.label}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">--</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="outline" className="rounded-sm bg-card text-xs">
                          {n.group}
                        </Badge>
                        {n.tags.map((t) => (
                          <Badge
                            key={t}
                            variant="secondary"
                            className="rounded-sm bg-surface text-xs font-normal text-muted-foreground"
                          >
                            {t}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="secondary"
                        className={`rounded-full text-xs ${
                          isMuted
                            ? "bg-surface-dim text-muted-foreground"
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
                    <TableCell className="w-[156px] min-w-[156px]">
                      <div className="w-36 space-y-1 font-mono-num text-xs tabular-nums">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex w-10 shrink-0 items-center gap-1 text-muted-foreground">
                            <Cpu className="size-3 shrink-0 text-primary/80" />
                            <span>CPU</span>
                          </span>
                          <Progress
                            value={Math.min(100, n.live.cpu)}
                            variant="cpu"
                            className="h-1.5 flex-1 bg-surface-container"
                          />
                          <span className="w-8 text-right">{Math.round(n.live.cpu)}%</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex w-10 shrink-0 items-center gap-1 text-muted-foreground">
                            <MemoryStick className="size-3 shrink-0 text-chart-4" />
                            <span>MEM</span>
                          </span>
                          <Progress
                            value={Math.min(100, ramPct)}
                            variant="ram"
                            className="h-1.5 flex-1 bg-surface-container"
                          />
                          <span className="w-8 text-right">{Math.round(ramPct)}%</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="w-[128px] min-w-[128px] max-w-[128px] text-right font-mono-num text-xs">
                      <div className="ml-auto flex w-[112px] flex-col gap-0.5 tabular-nums">
                        <div className="flex items-center justify-between gap-1.5 text-primary">
                          <ArrowUp className="size-3 shrink-0 opacity-85" />
                          <span className="truncate text-right">{formatBytes(n.live.net_out_bps, true)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-1.5 text-success">
                          <ArrowDown className="size-3 shrink-0 opacity-85" />
                          <span className="truncate text-right">{formatBytes(n.live.net_in_bps, true)}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="w-[164px] min-w-[164px] font-mono-num text-xs tabular-nums">
                      {unlimited ? (
                        <div className="space-y-0.5">
                          <div className="text-foreground">{formatBytes(periodUsed)}</div>
                          <div className="text-muted-foreground">
                            不限配额 · {n.traffic_reset_day}日重置
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <div className="flex justify-between text-muted-foreground">
                            <span className="text-foreground">{formatBytes(n.quota_used)}</span>
                            <span>{formatBytes(n.traffic_limit)}</span>
                          </div>
                          <Progress
                            value={Math.min(100, n.quota_pct)}
                            variant="traffic"
                            className="h-1.5 bg-surface-container"
                          />
                          <div className="text-muted-foreground">
                            {trafficTypeLabel(n.traffic_limit_type)} · {n.traffic_reset_day}日重置
                          </div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="pr-4 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <div className="text-right">
                          <Badge
                            variant="secondary"
                            className={`font-mono-num text-xs ${
                              isMuted
                                ? "bg-surface-dim text-muted-foreground"
                                : isSynced
                                  ? "bg-success/10 text-success"
                                  : "bg-warning/10 text-warning"
                            }`}
                          >
                            {isMuted
                              ? "已静默"
                              : isSynced
                                ? `已同步 v${n.synced_version}`
                                : `待下发 v${n.config_version}`}
                          </Badge>
                          <div className="mt-0.5 font-mono-num text-xs text-muted-foreground">
                            {formatClock(n.last_seen_at)}
                          </div>
                        </div>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              title="节点操作"
                              className="text-muted-foreground hover:text-primary"
                            >
                              <MoreHorizontal className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-40 text-xs">
                            <DropdownMenuItem onClick={() => onSelectNode(n.id)}>
                              <Eye className="size-3.5" />
                              <span>查看详情</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onEditNode(n.id)}>
                              <Pencil className="size-3.5" />
                              <span>编辑配置</span>
                            </DropdownMenuItem>
                            {nodes.length >= 2 && (
                              <DropdownMenuItem onClick={() => onOpenCompare([n.id])}>
                                <GitCompareArrows className="size-3.5" />
                                <span>多节点对比</span>
                              </DropdownMenuItem>
                            )}
                            {(n.status === "online" || n.status === "muted") && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={upgradingBatch}
                                  onClick={() => void handleBatchUpgrade([n.id])}
                                >
                                  <ArrowUpCircle className="size-3.5" />
                                  <span>升级探针</span>
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      <ConfirmDialog
        open={confirmMuteOpen}
        onOpenChange={setConfirmMuteOpen}
        title="确认批量静默告警"
        description={`将对已选的 ${checkedIds.length} 台节点开启 2 小时告警静默，期间不会发送触发通知。`}
        confirmLabel="确认静默 2 小时"
        onConfirm={handleBatchMute}
      />

      <ConfirmDialog
        open={confirmApplyOpen}
        onOpenChange={setConfirmApplyOpen}
        title="确认应用批量配置变更"
        description={`即将覆写已选 ${checkedIds.length} 台节点的分组/标签/月流量限额并立即触发策略下发。`}
        confirmLabel="确认覆盖并下发"
        onConfirm={handleBatchApplyMeta}
      />

      <BatchOpsModal
        open={batchOpsOpen}
        onOpenChange={setBatchOpsOpen}
        nodes={nodes.filter((n) => checkedIds.includes(n.id))}
      />
    </div>
  );
}

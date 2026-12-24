import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  ArrowUpDown,
  Cpu,
  Eye,
  FilterX,
  GitCompareArrows,
  MemoryStick,
  Microchip,
  MoreHorizontal,
  Network,
  Pencil,
  RefreshCw,
  Search,
  Server,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { usePageShellScrollChrome } from "@/components/ui/page-shell";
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
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import {
  batchPatchNodes,
  fetchLatestRelease,
  fetchNodes,
  upgradeNodeAgent,
} from "../api/client";
import { AgentVersionBadge } from "../components/AgentVersionBadge";
import { FleetBatchToolbar } from "../components/FleetBatchToolbar";
import { FleetNodeRow } from "../components/FleetNodeRow";
import { summarizeNodeGPUs } from "../components/NodeGpuCard";
import { OsIcon } from "../components/OsIcon";
import { RegionFlag } from "../components/RegionFlag";
import type { NodeItem } from "../types/contract";
import { computeTrafficForecast } from "../utils/forecast";
import {
  formatBandwidth,
  formatBytes,
  formatExpiry,
  formatPrice,
} from "../utils/format";

const BatchOpsModal = lazy(() =>
  import("../components/BatchOpsModal").then((m) => ({ default: m.BatchOpsModal })),
);

export type FleetStatusFilter = "__all__" | "online" | "grace" | "offline" | "muted";
export type FleetSortKey =
  | "default"
  | "cpu"
  | "ram"
  | "traffic"
  | "exhaust"
  | "expiry"
  | "gpu_free"
  | "gpu_temp";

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
const VALID_SORTS = new Set<FleetSortKey>([
  "default",
  "cpu",
  "ram",
  "traffic",
  "exhaust",
  "expiry",
  "gpu_free",
  "gpu_temp",
]);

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
  usePageShellScrollChrome({ stickySubbar: true });
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);
  const initialPrefs = useMemo(() => loadFleetPrefs(), []);
  const [fleetGroup, setFleetGroup] = useState<string>(initialPrefs.group);
  const [fleetTag, setFleetTag] = useState<string>(initialPrefs.tag);
  const [fleetStatus, setFleetStatus] = useState<FleetStatusFilter>(initialPrefs.status);
  const [fleetSort, setFleetSort] = useState<FleetSortKey>(initialPrefs.sort);
  const [fleetSearch, setFleetSearch] = useState("");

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
  const [batchResetDayDraft, setBatchResetDayDraft] = useState("");
  const [confirmMuteOpen, setConfirmMuteOpen] = useState(false);
  const [confirmRenewOpen, setConfirmRenewOpen] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [batchOpsOpen, setBatchOpsOpen] = useState(false);
  const [upgradingBatch, setUpgradingBatch] = useState(false);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const upgradingBatchRef = useRef(upgradingBatch);
  upgradingBatchRef.current = upgradingBatch;

  const handleBatchUpgrade = useCallback(async (targetIds?: string[]) => {
    if (upgradingBatchRef.current) return;
    const currentNodes = nodesRef.current;
    const candidates = (targetIds && targetIds.length > 0
      ? currentNodes.filter((n) => targetIds.includes(n.id))
      : currentNodes
    ).filter((n) => n.status === "online" || n.status === "muted");
    if (candidates.length === 0) {
      toast.warning("没有可升级的在线节点");
      return;
    }
    upgradingBatchRef.current = true;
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
      upgradingBatchRef.current = false;
      setUpgradingBatch(false);
    }
  }, []);

  const nowUnix = useMemo(() => Math.floor(Date.now() / 1000), [nodes]);
  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const { onlineCount, offlineCount, graceCount, mutedCount } = useMemo(() => {
    let online = 0;
    let offline = 0;
    let grace = 0;
    let muted = 0;
    for (const n of nodes) {
      if (n.status === "online" || n.status === "muted") online++;
      else if (n.status === "offline") offline++;
      else if (n.status === "grace") grace++;
      if (n.muted_until > nowUnix) muted++;
    }
    return { onlineCount: online, offlineCount: offline, graceCount: grace, mutedCount: muted };
  }, [nodes, nowUnix]);

  const handleToggleCheck = useCallback((id: string, checked: boolean) => {
    setCheckedIds((prev) =>
      checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id),
    );
  }, []);

  const handleRowUpgrade = useCallback(
    (ids: string[]) => {
      void handleBatchUpgrade(ids);
    },
    [handleBatchUpgrade],
  );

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
    const localQ = fleetSearch.trim().toLowerCase();
    const list = searchFilteredNodes.filter((n) => {
      if (fleetGroup !== "__all__" && n.group !== fleetGroup) return false;
      if (fleetTag !== "__all__" && !n.tags.includes(fleetTag)) return false;
      const isMuted = n.muted_until > nowUnix;
      if (fleetStatus === "online" && n.status !== "online") return false;
      if (fleetStatus === "grace" && n.status !== "grace") return false;
      if (fleetStatus === "offline" && n.status !== "offline") return false;
      if (fleetStatus === "muted" && !isMuted) return false;
      if (localQ) {
        const hit =
          n.name.toLowerCase().includes(localQ) ||
          n.group.toLowerCase().includes(localQ) ||
          n.region.toLowerCase().includes(localQ) ||
          (n.ipv4 ?? "").toLowerCase().includes(localQ) ||
          (n.provider ?? "").toLowerCase().includes(localQ) ||
          n.tags.some((t) => t.toLowerCase().includes(localQ));
        if (!hit) return false;
      }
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
      if (fleetSort === "exhaust") {
        const score = (n: NodeItem) => {
          if (n.traffic_limit <= 0) return Number.MAX_SAFE_INTEGER;
          const fc = computeTrafficForecast(
            n.quota_used,
            n.traffic_limit,
            n.traffic_reset_day || 1,
            nowUnix * 1000,
          );
          return fc.daysUntilExhausted >= 0 ? fc.daysUntilExhausted : Number.MAX_SAFE_INTEGER - 1;
        };
        return score(a) - score(b);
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
  }, [searchFilteredNodes, fleetGroup, fleetTag, fleetStatus, fleetSort, fleetSearch, nowUnix]);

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

  const handleBatchRenew = async () => {
    if (checkedIds.length === 0) return;
    const ids = [...checkedIds];
    try {
      await batchPatchNodes({ ids, renew_cycle: true });
      const fresh = await fetchNodes();
      onNodesChange(() => fresh ?? []);
      setCheckedIds([]);
      setConfirmRenewOpen(false);
      toast.success(`已为 ${ids.length} 台节点按各自账单周期一键续期`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量续期失败");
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
    if (batchResetDayDraft.trim() !== "") {
      const rd = Math.trunc(Number(batchResetDayDraft.trim()));
      if (!Number.isNaN(rd) && rd >= 1 && rd <= 31) {
        patch.traffic_reset_day = rd;
        changed = true;
      }
    }
    return { ids, patch, changed };
  };

  const requestBatchApply = () => {
    if (checkedIds.length === 0) return;
    if (batchResetDayDraft.trim() !== "") {
      const rd = Math.trunc(Number(batchResetDayDraft.trim()));
      if (Number.isNaN(rd) || rd < 1 || rd > 31) {
        toast.warning("流量重置日请输入 1 至 31 之间的整数");
        return;
      }
    }
    const { changed } = buildBatchMetaPatch();
    if (!changed) {
      toast.warning("请至少输入分组、标签、月流量配额(GB)或流量重置日其中一项");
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
      setBatchResetDayDraft("");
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

      {/* Single-Row Sticky Filter Bar (Local Search + Group/Tag/Sort, no duplicate status select) */}
      <div className="sticky top-14 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 backdrop-blur-sm">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[160px] flex-1 sm:w-56 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="搜索节点名称、IP或标签"
              value={fleetSearch}
              onChange={(e) => setFleetSearch(e.target.value)}
              placeholder="搜索名称、IP或标签"
              className="h-8 rounded-full bg-surface/60 pl-8 pr-7 text-xs"
            />
            {fleetSearch && (
              <button
                type="button"
                onClick={() => setFleetSearch("")}
                aria-label="清空筛选"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <Select value={fleetGroup} onValueChange={setFleetGroup}>
            <SelectTrigger
              aria-label="按分组筛选节点"
              size="sm"
              className="h-8 w-auto min-w-[104px] rounded-full bg-surface/60 px-3 text-xs"
            >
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
              <SelectTrigger
                aria-label="按标签筛选节点"
                size="sm"
                className="h-8 w-auto min-w-[104px] rounded-full bg-surface/60 px-3 text-xs"
              >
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
            value={fleetSort}
            onValueChange={(v) => setFleetSort(v as typeof fleetSort)}
          >
            <SelectTrigger
              aria-label="节点排序方式"
              size="sm"
              className="h-8 w-auto min-w-[118px] rounded-full bg-surface/60 px-3 text-xs"
            >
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
              <SelectItem value="exhaust">预计耗尽</SelectItem>
              <SelectItem value="expiry">到期时间</SelectItem>
            </SelectContent>
          </Select>

          {(fleetSearch.trim() !== "" || fleetGroup !== "__all__" || fleetTag !== "__all__" || fleetStatus !== "__all__" || fleetSort !== "default") && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setFleetSearch("");
                setFleetGroup("__all__");
                setFleetTag("__all__");
                setFleetStatus("__all__");
                setFleetSort("default");
              }}
              className="h-8 whitespace-nowrap rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <FilterX className="size-3.5" />
              <span>重置</span>
            </Button>
          )}
        </div>

        <span className="shrink-0 font-mono-num text-xs text-muted-foreground">
          共 {filteredFleetNodes.length} 个节点
        </span>
      </div>

      {/* Selected Rows Batch Toolbar */}
      <FleetBatchToolbar
        checkedCount={checkedIds.length}
        batchGroupDraft={batchGroupDraft}
        batchTagsDraft={batchTagsDraft}
        batchQuotaGbDraft={batchQuotaGbDraft}
        batchResetDayDraft={batchResetDayDraft}
        onGroupChange={setBatchGroupDraft}
        onTagsChange={setBatchTagsDraft}
        onQuotaGbChange={setBatchQuotaGbDraft}
        onResetDayChange={setBatchResetDayDraft}
        onCompare={() => onOpenCompare(checkedIds.slice(0, 6))}
        onOpenBatchOps={() => setBatchOpsOpen(true)}
        onRequestRenew={() => setConfirmRenewOpen(true)}
        onRequestMute={() => setConfirmMuteOpen(true)}
        onClearSelection={() => setCheckedIds([])}
        onRequestApply={requestBatchApply}
      />

      {/* Node Fleet Table & Mobile Cards */}
      <Card className="m3-outlined-card overflow-hidden py-0">
        {!isDesktop ? (
          /* Mobile Card List (natural scroll, no nested scroll trap) */
          <div className="divide-y divide-border">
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
            const isChecked = checkedSet.has(n.id);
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
                      aria-label={`选择节点 ${n.name}`}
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
                          {formatBandwidth(n.bandwidth_mbps) ? ` · ${formatBandwidth(n.bandwidth_mbps)}` : ""}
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
                          aria-label={`节点 ${n.name} 更多操作`}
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

                <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-border-subtle bg-surface/50 px-2.5 py-2 font-mono-num text-xs min-[360px]:grid-cols-2 min-[360px]:gap-3 sm:px-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <Cpu className="size-3 text-metric-cpu" />
                        <span>CPU</span>
                      </span>
                      <span>{Math.round(n.live.cpu)}%</span>
                    </div>
                    <Progress
                      value={Math.min(100, n.live.cpu)}
                      variant="cpu"
                      aria-label={`${n.name} CPU`}
                      className="h-1.5 bg-surface-container"
                    />
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <MemoryStick className="size-3 text-metric-ram" />
                        <span>MEM</span>
                      </span>
                      <span>{Math.round(ramPct)}%</span>
                    </div>
                    <Progress
                      value={Math.min(100, ramPct)}
                      variant="ram"
                      aria-label={`${n.name} 内存`}
                      className="h-1.5 bg-surface-container"
                    />
                  </div>
                  <div className="flex flex-col justify-between text-right">
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-end gap-1 text-metric-net-out">
                        <ArrowUp className="size-3 shrink-0" />
                        <span>{formatBytes(n.live.net_out_bps, true)}</span>
                      </div>
                      <div className="flex items-center justify-end gap-1 text-metric-net-in">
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
        ) : (
          /* Desktop Table (natural canvas scroll) */
          <div>
          <Table containerClassName="overflow-x-auto beacon-scroll">
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <TableRow className="bg-surface/80 hover:bg-surface/80">
                <TableHead className="w-10 pl-4">
                  <Checkbox
                    aria-label="全选当前列表节点"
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
                    <Cpu className="size-3.5 text-metric-cpu" />
                    <span>CPU / 内存</span>
                  </span>
                </TableHead>
                <TableHead className="w-[128px] min-w-[128px] max-w-[128px] whitespace-nowrap text-right text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center justify-end gap-1">
                    <ArrowUpDown className="size-3.5 text-metric-net-in" />
                    <span>实时带宽</span>
                  </span>
                </TableHead>
                <TableHead className="w-[164px] min-w-[164px] whitespace-nowrap text-xs font-medium text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Network className="size-3.5 text-metric-traffic" />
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
              {filteredFleetNodes.map((n) => (
                <FleetNodeRow
                  key={n.id}
                  node={n}
                  serverVersion={serverVersion}
                  isMuted={n.muted_until > nowUnix}
                  isChecked={checkedSet.has(n.id)}
                  canCompare={nodes.length >= 2}
                  upgradingBatch={upgradingBatch}
                  onToggleCheck={handleToggleCheck}
                  onSelect={onSelectNode}
                  onEdit={onEditNode}
                  onCompare={onOpenCompare}
                  onUpgrade={handleRowUpgrade}
                />
              ))}
            </TableBody>
          </Table>
          </div>
        )}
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
        open={confirmRenewOpen}
        onOpenChange={setConfirmRenewOpen}
        title="确认批量一键续期"
        description={`将为已选的 ${checkedIds.length} 台节点按各自账单周期（未设置时默认 30 天）顺延到期时间；已过期节点将从当前时间开始计算。`}
        confirmLabel="确认批量续期"
        onConfirm={handleBatchRenew}
      />

      <ConfirmDialog
        open={confirmApplyOpen}
        onOpenChange={setConfirmApplyOpen}
        title="确认应用批量配置变更"
        description={`即将覆写已选 ${checkedIds.length} 台节点的分组/标签/月流量限额/重置日并立即触发策略下发。`}
        confirmLabel="确认覆盖并下发"
        onConfirm={handleBatchApplyMeta}
      />

      {batchOpsOpen && (
        <Suspense fallback={null}>
          <BatchOpsModal
            open={batchOpsOpen}
            onOpenChange={setBatchOpsOpen}
            nodes={nodes.filter((n) => checkedSet.has(n.id))}
          />
        </Suspense>
      )}
    </div>
  );
}

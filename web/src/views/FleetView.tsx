import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpCircle,
  ArrowUpDown,
  Cpu,
  FilterX,
  GitCompareArrows,
  Network,
  RefreshCw,
  Server,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { SearchInput } from "@/components/ui/search-input";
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
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import { useI18n } from "../i18n";
import {
  convertTrafficValue,
  parseTrafficDraftToBytes,
  type TrafficUnit,
} from "../utils/trafficUnit";
import {
  getTelemetryNodes,
  useMutedNodeCount,
  useNodeById,
  useNodes,
  useNodesMeta,
  type NodeMetaItem,
} from "../stores/telemetryStore";
import { DEFAULT_BATCH_CONCURRENCY, runWithConcurrency } from "../utils/batchAsync";
import {
  batchPatchNodes,
  fetchLatestRelease,
  fetchNodes,
  upgradeNodeAgent,
} from "../api/client";
import { FleetBatchToolbar } from "../components/FleetBatchToolbar";
import { FleetMobileNodeCard } from "../components/FleetMobileNodeCard";
import { FleetNodeRow } from "../components/FleetNodeRow";
import type { NodeItem } from "../types/contract";
import type { TrafficForecastCache } from "../utils/forecast";
import { filterNodesByQuery, sortFleetNodes } from "../utils/selectors";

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
  nodes?: NodeItem[];
  searchFilteredNodes?: NodeItem[];
  searchQuery?: string;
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

function isLiveFleetSort(sort: FleetSortKey): boolean {
  return sort !== "default" && sort !== "expiry";
}

interface FleetLiveRowItemProps {
  nodeId: string;
  nodeProp?: NodeItem;
  mode: "table" | "mobile";
  serverVersion: string;
  nowUnix: number;
  isChecked: boolean;
  canCompare: boolean;
  upgradingBatch: boolean;
  onToggleCheck: (id: string, checked: boolean) => void;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onCompare: (ids: string[]) => void;
  onUpgrade: (ids: string[]) => void;
}

const FleetLiveRowItem = memo(function FleetLiveRowItem({
  nodeId,
  nodeProp,
  mode,
  serverVersion,
  nowUnix,
  isChecked,
  canCompare,
  upgradingBatch,
  onToggleCheck,
  onSelect,
  onEdit,
  onCompare,
  onUpgrade,
}: FleetLiveRowItemProps) {
  const storeNode = useNodeById(nodeProp ? null : nodeId);
  const node = nodeProp ?? storeNode;
  if (!node) return null;
  const isMuted = node.muted_until > nowUnix;
  if (mode === "mobile") {
    return (
      <FleetMobileNodeCard
        node={node}
        serverVersion={serverVersion}
        isMuted={isMuted}
        isChecked={isChecked}
        canCompare={canCompare}
        upgradingBatch={upgradingBatch}
        onToggleCheck={onToggleCheck}
        onSelect={onSelect}
        onEdit={onEdit}
        onCompare={onCompare}
        onUpgrade={onUpgrade}
      />
    );
  }
  return (
    <FleetNodeRow
      node={node}
      serverVersion={serverVersion}
      isMuted={isMuted}
      isChecked={isChecked}
      canCompare={canCompare}
      upgradingBatch={upgradingBatch}
      onToggleCheck={onToggleCheck}
      onSelect={onSelect}
      onEdit={onEdit}
      onCompare={onCompare}
      onUpgrade={onUpgrade}
    />
  );
});

interface FleetLiveNodeListProps {
  filteredIds: readonly string[];
  nodesProp?: NodeItem[];
  fleetSort: FleetSortKey;
  mode: "table" | "mobile";
  serverVersion: string;
  nowUnix: number;
  checkedSet: ReadonlySet<string>;
  canCompare: boolean;
  upgradingBatch: boolean;
  onToggleCheck: (id: string, checked: boolean) => void;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onCompare: (ids: string[]) => void;
  onUpgrade: (ids: string[]) => void;
}

const FleetLiveSortedList = memo(function FleetLiveSortedList({
  filteredIds,
  nodesProp,
  fleetSort,
  mode,
  serverVersion,
  nowUnix,
  checkedSet,
  canCompare,
  upgradingBatch,
  onToggleCheck,
  onSelect,
  onEdit,
  onCompare,
  onUpgrade,
}: FleetLiveNodeListProps) {
  const storeNodes = useNodes();
  const liveNodes = nodesProp ?? storeNodes;
  const forecastCacheRef = useRef<TrafficForecastCache>(new Map());
  const filteredIdSet = useMemo(() => new Set(filteredIds), [filteredIds]);
  const sortedNodes = useMemo(() => {
    if (filteredIdSet.size === 0) return [];
    const subset = liveNodes.filter((n) => filteredIdSet.has(n.id));
    return sortFleetNodes(subset, fleetSort, nowUnix * 1000, forecastCacheRef.current);
  }, [liveNodes, filteredIdSet, fleetSort, nowUnix]);

  if (mode === "mobile") {
    return (
      <>
        {sortedNodes.map((n) => (
          <FleetMobileNodeCard
            key={n.id}
            node={n}
            serverVersion={serverVersion}
            isMuted={n.muted_until > nowUnix}
            isChecked={checkedSet.has(n.id)}
            canCompare={canCompare}
            upgradingBatch={upgradingBatch}
            onToggleCheck={onToggleCheck}
            onSelect={onSelect}
            onEdit={onEdit}
            onCompare={onCompare}
            onUpgrade={onUpgrade}
          />
        ))}
      </>
    );
  }

  return (
    <>
      {sortedNodes.map((n) => (
        <FleetNodeRow
          key={n.id}
          node={n}
          serverVersion={serverVersion}
          isMuted={n.muted_until > nowUnix}
          isChecked={checkedSet.has(n.id)}
          canCompare={canCompare}
          upgradingBatch={upgradingBatch}
          onToggleCheck={onToggleCheck}
          onSelect={onSelect}
          onEdit={onEdit}
          onCompare={onCompare}
          onUpgrade={onUpgrade}
        />
      ))}
    </>
  );
});

const FleetLiveNodeList = memo(function FleetLiveNodeList(props: FleetLiveNodeListProps) {
  const {
    filteredIds,
    nodesProp,
    fleetSort,
    mode,
    serverVersion,
    nowUnix,
    checkedSet,
    canCompare,
    upgradingBatch,
    onToggleCheck,
    onSelect,
    onEdit,
    onCompare,
    onUpgrade,
  } = props;

  const nodesByIdProp = useMemo(() => {
    if (!nodesProp) return null;
    const map = new Map<string, NodeItem>();
    for (const n of nodesProp) {
      map.set(n.id, n);
    }
    return map;
  }, [nodesProp]);

  if (isLiveFleetSort(fleetSort)) {
    return <FleetLiveSortedList {...props} />;
  }

  return (
    <>
      {filteredIds.map((id) => (
        <FleetLiveRowItem
          key={id}
          nodeId={id}
          nodeProp={nodesByIdProp?.get(id)}
          mode={mode}
          serverVersion={serverVersion}
          nowUnix={nowUnix}
          isChecked={checkedSet.has(id)}
          canCompare={canCompare}
          upgradingBatch={upgradingBatch}
          onToggleCheck={onToggleCheck}
          onSelect={onSelect}
          onEdit={onEdit}
          onCompare={onCompare}
          onUpgrade={onUpgrade}
        />
      ))}
    </>
  );
});

export function FleetView({
  nodes: nodesProp,
  searchFilteredNodes: searchFilteredNodesProp,
  searchQuery = "",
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
  const { t } = useI18n();
  const storeNodesMeta = useNodesMeta();
  const mutedNodeCount = useMutedNodeCount();
  const nodesMeta: readonly NodeMetaItem[] = nodesProp ?? storeNodesMeta;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchFilteredMeta: readonly NodeMetaItem[] = useMemo(
    () => searchFilteredNodesProp ?? filterNodesByQuery(nodesMeta, normalizedQuery),
    [searchFilteredNodesProp, nodesMeta, normalizedQuery],
  );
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
  const [batchQuotaDraft, setBatchQuotaDraft] = useState("");
  const [batchQuotaUnit, setBatchQuotaUnit] = useState<TrafficUnit>("GB");
  const [batchResetDayDraft, setBatchResetDayDraft] = useState("");
  const [batchResetDayError, setBatchResetDayError] = useState<string | null>(null);
  const [batchFormError, setBatchFormError] = useState<string | null>(null);
  const [confirmMuteOpen, setConfirmMuteOpen] = useState(false);
  const [confirmRenewOpen, setConfirmRenewOpen] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [batchOpsOpen, setBatchOpsOpen] = useState(false);
  const [upgradingBatch, setUpgradingBatch] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectAllCheckboxRef = useRef<HTMLButtonElement | null>(null);
  const nodesPropRef = useRef(nodesProp);
  nodesPropRef.current = nodesProp;
  const upgradingBatchRef = useRef(upgradingBatch);
  upgradingBatchRef.current = upgradingBatch;

  const handleBatchUpgrade = useCallback(async (targetIds?: string[]) => {
    if (upgradingBatchRef.current) return;
    const currentNodes = nodesPropRef.current ?? getTelemetryNodes();
    const targetIdSet = targetIds && targetIds.length > 0 ? new Set(targetIds) : null;
    const candidates = currentNodes.filter(
      (n) =>
        (n.status === "online" || n.status === "muted") &&
        (!targetIdSet || targetIdSet.has(n.id)),
    );
    if (candidates.length === 0) {
      toast.warning("没有可升级的在线节点");
      return;
    }
    upgradingBatchRef.current = true;
    setUpgradingBatch(true);
    try {
      const rel = await fetchLatestRelease(true);
      const outcomes = await runWithConcurrency(
        candidates,
        DEFAULT_BATCH_CONCURRENCY,
        async (n) => {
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
            return false;
          }
          try {
            await upgradeNodeAgent(n.id, {
              version: rel.version,
              url: asset.url,
              sha256: asset.sha256,
            });
            return true;
          } catch {
            return false;
          }
        },
      );
      let dispatched = 0;
      let skipped = 0;
      for (const ok of outcomes) {
        if (ok) dispatched++;
        else skipped++;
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

  const nowUnix = useMemo(() => Math.floor(Date.now() / 1000), [nodesMeta, mutedNodeCount]);
  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const { onlineCount, offlineCount, graceCount, mutedCount } = useMemo(() => {
    let online = 0;
    let offline = 0;
    let grace = 0;
    let muted = 0;
    for (const n of nodesMeta) {
      if (n.status === "online" || n.status === "muted") online++;
      else if (n.status === "offline") offline++;
      else if (n.status === "grace") grace++;
      if (n.muted_until > nowUnix) muted++;
    }
    return { onlineCount: online, offlineCount: offline, graceCount: grace, mutedCount: muted };
  }, [nodesMeta, nowUnix]);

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
    return searchFilteredMeta.filter((n) => {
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
  }, [searchFilteredMeta, fleetGroup, fleetTag, fleetStatus, fleetSearch, nowUnix]);

  const isExpirySort = fleetSort === "expiry";
  const filteredFleetIds = useMemo(() => {
    if (!isExpirySort) {
      return filteredFleetNodes.map((n) => n.id);
    }
    return [...filteredFleetNodes]
      .sort(
        (a, b) =>
          (a.expired_at || Number.MAX_SAFE_INTEGER) -
          (b.expired_at || Number.MAX_SAFE_INTEGER),
      )
      .map((n) => n.id);
  }, [filteredFleetNodes, isExpirySort]);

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
    const quotaBytes = parseTrafficDraftToBytes(batchQuotaDraft, batchQuotaUnit);
    if (quotaBytes !== null) {
      patch.traffic_limit = quotaBytes;
      changed = true;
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
        setBatchResetDayError("流量重置日请输入 1 至 31 之间的整数");
        setBatchFormError(null);
        return;
      }
    }
    const { changed } = buildBatchMetaPatch();
    if (!changed) {
      setBatchResetDayError(null);
      setBatchFormError(t("fleet.batch.emptyError"));
      return;
    }
    setBatchResetDayError(null);
    setBatchFormError(null);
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
      setBatchQuotaDraft("");
      setBatchResetDayDraft("");
      setBatchResetDayError(null);
      setBatchFormError(null);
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
            { key: "__all__" as const, label: "全部", count: nodesMeta.length, dot: "bg-primary" },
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
                aria-pressed={active}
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
                <span className={active ? "font-mono-num font-normal" : "font-mono-num"}>
                  {pill.count}
                </span>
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
          {nodesMeta.length >= 2 && (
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
          <SearchInput
            ref={searchInputRef}
            aria-label="搜索节点名称、IP或标签"
            value={fleetSearch}
            onValueChange={setFleetSearch}
            clearLabel="清空筛选"
            placeholder="搜索名称、IP或标签"
            containerClassName="min-w-[160px] flex-1 sm:w-56 sm:flex-none"
            className="h-8 rounded-full bg-surface/60 text-xs"
          />

          <Select value={fleetGroup} onValueChange={setFleetGroup}>
            <SelectTrigger
              prefix="分组:"
              accessibleContext="按分组筛选节点"
              size="sm"
              width="auto"
              className="min-h-8 min-w-[104px] rounded-full bg-surface/60 px-3 text-xs"
            >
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
                prefix="标签:"
                accessibleContext="按标签筛选节点"
                size="sm"
                width="auto"
                className="min-h-8 min-w-[104px] rounded-full bg-surface/60 px-3 text-xs"
              >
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
              prefix="排序:"
              accessibleContext="节点排序方式"
              size="sm"
              width="auto"
              className="min-h-8 min-w-[118px] rounded-full bg-surface/60 px-3 text-xs"
            >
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
                requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              className="h-8 whitespace-nowrap rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <FilterX className="size-3.5" />
              <span>重置</span>
            </Button>
          )}
        </div>

        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="shrink-0 font-mono-num text-xs text-muted-foreground"
        >
          共 {filteredFleetNodes.length} 个节点
        </span>
      </div>

      {/* Selected Rows Batch Toolbar */}
      <FleetBatchToolbar
        checkedCount={checkedIds.length}
        batchGroupDraft={batchGroupDraft}
        batchTagsDraft={batchTagsDraft}
        batchQuotaDraft={batchQuotaDraft}
        batchQuotaUnit={batchQuotaUnit}
        batchResetDayDraft={batchResetDayDraft}
        batchResetDayError={batchResetDayError}
        batchFormError={batchFormError}
        onGroupChange={(v) => {
          setBatchGroupDraft(v);
          if (batchFormError) setBatchFormError(null);
        }}
        onTagsChange={(v) => {
          setBatchTagsDraft(v);
          if (batchFormError) setBatchFormError(null);
        }}
        onQuotaChange={(v) => {
          setBatchQuotaDraft(v);
          if (batchFormError) setBatchFormError(null);
        }}
        onQuotaUnitChange={(nextUnit) => {
          setBatchQuotaDraft((prev) => convertTrafficValue(prev, batchQuotaUnit, nextUnit));
          setBatchQuotaUnit(nextUnit);
        }}
        onResetDayChange={(v) => {
          setBatchResetDayDraft(v);
          if (batchResetDayError) setBatchResetDayError(null);
          if (batchFormError) setBatchFormError(null);
        }}
        onCompare={() => onOpenCompare(checkedIds.slice(0, 6))}
        onOpenBatchOps={() => setBatchOpsOpen(true)}
        onRequestRenew={() => setConfirmRenewOpen(true)}
        onRequestMute={() => setConfirmMuteOpen(true)}
        onClearSelection={() => {
          setCheckedIds([]);
          setBatchResetDayError(null);
          setBatchFormError(null);
          requestAnimationFrame(() => {
            if (selectAllCheckboxRef.current?.isConnected) {
              selectAllCheckboxRef.current.focus();
            } else {
              searchInputRef.current?.focus();
            }
          });
        }}
        onRequestApply={requestBatchApply}
      />

      {/* Node Fleet Table & Mobile Cards */}
      <Card className="m3-outlined-card overflow-hidden py-0">
        {!isDesktop ? (
          /* Mobile Card List (natural scroll, no nested scroll trap) */
          <div className="divide-y divide-border">
          {filteredFleetIds.length === 0 && (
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
          {filteredFleetIds.length > 0 && (
            <FleetLiveNodeList
              filteredIds={filteredFleetIds}
              nodesProp={nodesProp}
              fleetSort={fleetSort}
              mode="mobile"
              serverVersion={serverVersion}
              nowUnix={nowUnix}
              checkedSet={checkedSet}
              canCompare={nodesMeta.length >= 2}
              upgradingBatch={upgradingBatch}
              onToggleCheck={handleToggleCheck}
              onSelect={onSelectNode}
              onEdit={onEditNode}
              onCompare={onOpenCompare}
              onUpgrade={handleRowUpgrade}
            />
          )}
          </div>
        ) : (
          /* Desktop Table (natural canvas scroll) */
          <div>
          <Table containerClassName="overflow-x-auto beacon-scroll">
            <TableCaption className="sr-only">基础设施节点列表</TableCaption>
            <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
              <TableRow className="bg-surface/80 hover:bg-surface/80">
                <TableHead className="w-10 pl-4">
                  <Checkbox
                    ref={selectAllCheckboxRef}
                    aria-label="全选当前列表节点"
                    checked={
                      filteredFleetIds.length > 0 &&
                      checkedIds.length === filteredFleetIds.length
                    }
                    onCheckedChange={(checked) =>
                      setCheckedIds(checked ? filteredFleetIds : [])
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
              {filteredFleetIds.length === 0 && (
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
              {filteredFleetIds.length > 0 && (
                <FleetLiveNodeList
                  filteredIds={filteredFleetIds}
                  nodesProp={nodesProp}
                  fleetSort={fleetSort}
                  mode="table"
                  serverVersion={serverVersion}
                  nowUnix={nowUnix}
                  checkedSet={checkedSet}
                  canCompare={nodesMeta.length >= 2}
                  upgradingBatch={upgradingBatch}
                  onToggleCheck={handleToggleCheck}
                  onSelect={onSelectNode}
                  onEdit={onEditNode}
                  onCompare={onOpenCompare}
                  onUpgrade={handleRowUpgrade}
                />
              )}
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
            nodes={(nodesProp ?? getTelemetryNodes()).filter((n) => checkedSet.has(n.id))}
          />
        </Suspense>
      )}
    </div>
  );
}

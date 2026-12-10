import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  CheckCircle2,
  Coins,
  Cpu,
  Flame,
  GitCompareArrows,
  Loader2,
  MapPin,
  MemoryStick,
  Microchip,
  Network,
  RefreshCw,
  Server,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import { AnimatedListItem } from "@/components/ui/animated-list";
import { Badge } from "@/components/ui/badge";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SlidingNumber } from "@/components/ui/sliding-number";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchNodeMetrics } from "../api/client";
import { AgentVersionBadge } from "../components/AgentVersionBadge";
import { summarizeNodeGPUs } from "../components/NodeGpuCard";
import { RegionFlag } from "../components/RegionFlag";
import { Skeleton } from "@/components/ui/skeleton";

const WorldMapCard = lazy(() =>
  import("../components/WorldMapCard").then((m) => ({ default: m.WorldMapCard })),
);
import { useI18n } from "../i18n";
import type { AlertEvent, NodeItem, ProbeTask, SiteSettings } from "../types/contract";
import { computeBillingSummary } from "../utils/forecast";
import {
  currencySymbol,
  formatBytes,
  formatDateTime,
  formatExpiry,
  formatPrice,
  trafficTypeLabel,
} from "../utils/format";

export type OverviewTimeWindow = "15m" | "1h" | "6h" | "24h" | "Live";

interface OverviewViewProps {
  active: boolean;
  site: SiteSettings;
  nodes: NodeItem[];
  searchFilteredNodes: NodeItem[];
  probes: ProbeTask[];
  events: AlertEvent[];
  searchQuery: string;
  serverVersion: string;
  timeWindow: OverviewTimeWindow;
  onTimeWindowChange: (w: OverviewTimeWindow) => void;
  onClearSearch: () => void;
  onSelectNode: (id: string) => void;
  onRenewNode?: (node: NodeItem) => Promise<void>;
  onOpenCompare: () => void;
  onNavigateDomain: (domain: "fleet" | "alerting") => void;
}

const WINDOW_SECONDS: Record<Exclude<OverviewTimeWindow, "Live">, number> = {
  "15m": 900,
  "1h": 3600,
  "6h": 21600,
  "24h": 86400,
};

interface HistSummary {
  cpuAvg: number;
  ramAvg: number;
  inBpsAvg: number;
  outBpsAvg: number;
}

export function OverviewView({
  active,
  nodes,
  searchFilteredNodes,
  probes,
  events,
  searchQuery,
  serverVersion,
  timeWindow,
  onTimeWindowChange,
  onClearSearch,
  onSelectNode,
  onRenewNode,
  onOpenCompare,
  onNavigateDomain,
}: OverviewViewProps) {
  const { t } = useI18n();
  const [histByNode, setHistByNode] = useState<Record<string, HistSummary>>({});
  const [loadingHist, setLoadingHist] = useState(false);
  const [billingDialogOpen, setBillingDialogOpen] = useState(false);
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [flyToNodeId, setFlyToNodeId] = useState<string | null>(null);
  const [mapHoveredNodeIds, setMapHoveredNodeIds] = useState<string[]>([]);
  const mapSectionRef = useRef<HTMLDivElement | null>(null);

  const handleLocateOnMap = (nodeId: string) => {
    setFlyToNodeId(null);
    requestAnimationFrame(() => setFlyToNodeId(nodeId));
    mapSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const nodeIdsKey = useMemo(() => nodes.map((n) => n.id).join(","), [nodes]);

  useEffect(() => {
    if (!active || timeWindow === "Live" || nodes.length === 0) {
      setLoadingHist(false);
      return;
    }
    let cancelled = false;
    setLoadingHist(true);

    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - WINDOW_SECONDS[timeWindow];
    const stepSec = timeWindow === "24h" ? 300 : timeWindow === "6h" ? 120 : 30;

    Promise.all(
      nodes.map(async (n) => {
        try {
          const pts = await fetchNodeMetrics(n.id, fromSec, nowSec, stepSec);
          if (!pts || pts.length === 0) return [n.id, null] as const;
          let cpuSum = 0;
          let ramSum = 0;
          let inSum = 0;
          let outSum = 0;
          for (const p of pts) {
            cpuSum += p.cpu;
            ramSum += p.ram_pct;
            inSum += p.net_in_bps;
            outSum += p.net_out_bps;
          }
          const len = pts.length;
          return [
            n.id,
            {
              cpuAvg: cpuSum / len,
              ramAvg: ramSum / len,
              inBpsAvg: inSum / len,
              outBpsAvg: outSum / len,
            } satisfies HistSummary,
          ] as const;
        } catch {
          return [n.id, null] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, HistSummary> = {};
      for (const [id, summary] of pairs) {
        if (summary) next[id] = summary;
      }
      setHistByNode(next);
      setLoadingHist(false);
    });

    return () => {
      cancelled = true;
    };
  }, [active, timeWindow, nodeIdsKey, nodes]);

  const metrics = useMemo(() => {
    let onlineCount = 0;
    let offlineCount = 0;
    let cpuSum = 0;
    let ramPctSum = 0;
    let totalInBps = 0;
    let totalOutBps = 0;

    for (const n of nodes) {
      if (n.status === "online" || n.status === "muted" || n.status === "grace") {
        onlineCount++;
      } else {
        offlineCount++;
      }
      const hist = timeWindow !== "Live" ? histByNode[n.id] : undefined;
      if (hist) {
        cpuSum += hist.cpuAvg;
        ramPctSum += hist.ramAvg;
        totalInBps += hist.inBpsAvg;
        totalOutBps += hist.outBpsAvg;
      } else if (n.status !== "offline") {
        cpuSum += n.live.cpu;
        ramPctSum += n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
        totalInBps += n.live.net_in_bps;
        totalOutBps += n.live.net_out_bps;
      }
    }

    const activeSampleCount =
      timeWindow !== "Live"
        ? Math.max(1, Object.keys(histByNode).length || onlineCount)
        : Math.max(1, onlineCount);

    const firingCount = events.filter((e) => e.status === "firing").length;
    return {
      onlineCount,
      offlineCount,
      avgCpu: nodes.length > 0 ? cpuSum / activeSampleCount : 0,
      avgRamPct: nodes.length > 0 ? ramPctSum / activeSampleCount : 0,
      totalInBps,
      totalOutBps,
      firingCount,
    };
  }, [nodes, events, timeWindow, histByNode]);

  const billingSummary = useMemo(() => computeBillingSummary(nodes), [nodes]);
  const pricedOrExpiringNodes = useMemo(
    () => nodes.filter((n) => (n.price ?? 0) > 0 || (n.expired_at ?? 0) > 0),
    [nodes],
  );
  const recentEvents = useMemo(() => events.slice(0, 30), [events]);

  const handleRenew = async (node: NodeItem) => {
    if (!onRenewNode || renewingId) return;
    setRenewingId(node.id);
    try {
      await onRenewNode(node);
    } finally {
      setRenewingId(null);
    }
  };

  const statusPill = (status: NodeItem["status"]) => {
    switch (status) {
      case "online":
        return { dot: "bg-success", label: "在线", tone: "text-success" };
      case "grace":
        return { dot: "bg-warning", label: "宽限", tone: "text-warning" };
      case "muted":
        return { dot: "bg-muted-foreground", label: "已静默", tone: "text-muted-foreground" };
      default:
        return { dot: "bg-error", label: "离线", tone: "text-error" };
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header + Time Window Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("overview.title")}
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {timeWindow === "Live"
              ? t("overview.liveSub")
              : `窗口均值统计 · 过去 ${timeWindow}`}
          </p>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            value={timeWindow}
            onValueChange={(v) => {
              if (v) onTimeWindowChange(v as OverviewTimeWindow);
            }}
            className="flex max-w-full items-center overflow-x-auto no-scrollbar rounded-full border border-border bg-card p-0.5"
          >
            {(["Live", "15m", "1h", "6h", "24h"] as OverviewTimeWindow[]).map((w) => (
              <ToggleGroupItem
                key={w}
                value={w}
                className="h-7 shrink-0 whitespace-nowrap rounded-full px-3 font-mono-num text-xs text-muted-foreground hover:text-foreground data-[state=on]:bg-primary-container data-[state=on]:font-semibold data-[state=on]:text-on-primary-container"
              >
                {w}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {loadingHist && (
            <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>采样中</span>
            </span>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenCompare}
            className="h-8 gap-1.5 whitespace-nowrap rounded-full border-border bg-card px-3 text-xs"
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            <span>{t("overview.compare")}</span>
          </Button>
        </div>
      </div>

      {/* 4 Material 3 Outlined KPI Summary Cards (2x2 compact grid on mobile) */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
        <Card className="m3-outlined-card relative overflow-hidden py-0">
          {metrics.firingCount > 0 && (
            <BorderBeam
              size={90}
              duration={6}
              colorFrom="#ef4444"
              colorTo="#f59e0b"
              borderWidth={1.5}
            />
          )}
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
              <span className="truncate">{t("overview.kpi.online")}</span>
              <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground sm:h-4 sm:w-4" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5 sm:mt-2 sm:gap-2">
              <span className="font-mono-num text-xl font-semibold text-foreground sm:text-2xl">
                <SlidingNumber value={metrics.onlineCount} />
              </span>
              <span className="font-mono-num text-xs text-muted-foreground sm:text-sm">
                / {nodes.length}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] sm:mt-2.5 sm:gap-2 sm:text-xs">
              <span
                className={`whitespace-nowrap rounded-full px-2 py-0.5 font-medium sm:px-2.5 ${
                  metrics.offlineCount === 0
                    ? "bg-success/10 text-success"
                    : "bg-error/10 text-error"
                }`}
              >
                {metrics.offlineCount === 0
                  ? t("overview.kpi.allOnline")
                  : `${metrics.offlineCount} 台离线`}
              </span>
              <button
                type="button"
                onClick={() => onNavigateDomain("alerting")}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 font-medium transition-colors sm:px-2.5 ${
                  metrics.firingCount === 0
                    ? "bg-surface text-muted-foreground hover:text-foreground"
                    : "bg-error/10 text-error hover:bg-error/15"
                }`}
              >
                {metrics.firingCount > 0 && <AlertCircle className="h-3 w-3 shrink-0" />}
                <span>{metrics.firingCount === 0 ? "0 告警" : `${metrics.firingCount} 告警`}</span>
              </button>
            </div>
          </CardContent>
        </Card>

        <Card className="m3-outlined-card py-0">
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
              <span className="truncate">{t("overview.kpi.load")}</span>
              <Cpu className="h-3.5 w-3.5 shrink-0 text-primary sm:h-4 sm:w-4" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-1 sm:mt-2">
              <span className="inline-flex items-baseline font-mono-num text-xl font-semibold text-foreground sm:text-2xl">
                <SlidingNumber value={Math.floor(metrics.avgCpu)} />
                <span>.{Math.round((metrics.avgCpu % 1) * 10) % 10}%</span>
              </span>
              <span className="ml-0.5 whitespace-nowrap text-[11px] text-muted-foreground sm:ml-1 sm:text-xs">CPU</span>
            </div>
            <div className="mt-2 space-y-1 sm:mt-2.5">
              <Progress value={Math.min(100, metrics.avgCpu)} variant="cpu" className="h-1.5" />
              <div className="flex justify-between font-mono-num text-[11px] text-muted-foreground sm:text-xs">
                <span className="truncate">{t("overview.kpi.ramAvg")}</span>
                <span>{metrics.avgRamPct.toFixed(1)}%</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="m3-outlined-card py-0">
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                <ArrowUpDown className="size-3.5 shrink-0 text-success" />
                <span className="truncate">{t("overview.kpi.throughput")}</span>
              </span>
              <span className="whitespace-nowrap font-mono-num text-[11px] text-muted-foreground sm:text-xs">
                {probes.length} 探测
              </span>
            </div>
            <div className="mt-1.5 space-y-1 font-mono-num sm:mt-2">
              <div className="flex items-center justify-between gap-1 sm:gap-2">
                <ArrowDown className="size-3.5 shrink-0 text-success" />
                <span className="truncate text-sm font-semibold text-foreground sm:text-lg">
                  {formatBytes(metrics.totalInBps, true)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-1 sm:gap-2">
                <ArrowUp className="size-3.5 shrink-0 text-primary" />
                <span className="truncate text-xs font-medium text-foreground sm:text-sm">
                  {formatBytes(metrics.totalOutBps, true)}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* 4th KPI Summary Tile: Assets & Renewals (click to open detail modal) */}
        <Card
          onClick={() => setBillingDialogOpen(true)}
          className="m3-outlined-card cursor-pointer py-0 transition-colors hover:border-primary/50"
        >
          <CardContent className="p-3 sm:p-4">
            <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
              <span className="truncate">{t("overview.kpi.billing")}</span>
              {billingSummary.expiringSoon.length > 0 ? (
                <span className="whitespace-nowrap rounded-full bg-error/10 px-1.5 py-0.5 text-[10px] font-medium text-error sm:px-2 sm:text-[11px]">
                  {billingSummary.expiringSoon.length} 临期
                </span>
              ) : (
                <Coins className="h-3.5 w-3.5 shrink-0 text-muted-foreground sm:h-4 sm:w-4" />
              )}
            </div>
            <div className="mt-1.5 flex items-baseline gap-1 sm:mt-2 sm:gap-1.5">
              {billingSummary.pricedNodeCount > 0 ? (
                <>
                  <span className="inline-flex items-baseline font-mono-num text-xl font-semibold text-foreground sm:text-2xl">
                    <span>¥</span>
                    <SlidingNumber value={Math.floor(billingSummary.monthlyCnyTotal)} />
                    <span className="text-xs font-medium text-muted-foreground sm:text-base">
                      .{billingSummary.monthlyCnyTotal.toFixed(2).split(".")[1]}
                    </span>
                  </span>
                  <span className="whitespace-nowrap text-[11px] text-muted-foreground sm:text-xs">/月</span>
                </>
              ) : (
                <span className="text-sm font-semibold text-muted-foreground sm:text-lg">
                  未配置
                </span>
              )}
            </div>
            <div className="mt-2 flex items-center justify-between gap-1 text-[11px] sm:mt-2.5 sm:gap-2 sm:text-xs">
              <span className="truncate font-mono-num text-muted-foreground">
                {billingSummary.pricedNodeCount > 0
                  ? `年 ¥${billingSummary.yearlyCnyTotal.toFixed(0)}`
                  : `${billingSummary.trafficWarnings.length} 预警`}
              </span>
              <span className="shrink-0 whitespace-nowrap font-medium text-primary">
                {t("overview.kpi.viewDetail")}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Compact single-line renewal / traffic warning strip */}
      {(billingSummary.expiringSoon.length > 0 || billingSummary.trafficWarnings.length > 0) && (
        <button
          type="button"
          onClick={() => setBillingDialogOpen(true)}
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/8 px-4 py-2.5 text-left text-xs transition-colors hover:bg-warning/12"
        >
          <div className="flex flex-wrap items-center gap-3">
            {billingSummary.expiringSoon.length > 0 && (
              <span className="inline-flex items-center gap-1.5 font-medium text-warning">
                <CalendarClock className="size-3.5 shrink-0" />
                <span>
                  {billingSummary.expiringSoon.length} 台节点即将到期：{" "}
                  {billingSummary.expiringSoon
                    .slice(0, 3)
                    .map((x) => x.node.name)
                    .join("、")}
                  {billingSummary.expiringSoon.length > 3 ? " 等" : ""}
                </span>
              </span>
            )}
            {billingSummary.trafficWarnings.length > 0 && (
              <span className="inline-flex items-center gap-1.5 font-medium text-error">
                <Flame className="size-3.5 shrink-0" />
                <span>{billingSummary.trafficWarnings.length} 台节点流量配额预警</span>
              </span>
            )}
          </div>
          <span className="shrink-0 font-medium text-primary">
            {t("overview.kpi.viewDetail")}
          </span>
        </button>
      )}

      {/* GPU Cluster Summary Strip (shown only when GPU nodes exist) */}
      {(() => {
        let totalCards = 0;
        let gpuNodes = 0;
        let usedMB = 0;
        let totalMB = 0;
        let maxTemp = 0;
        let idleCards = 0;
        for (const n of nodes) {
          const s = summarizeNodeGPUs(n.live.gpus);
          if (!s || !n.live.gpus) continue;
          gpuNodes++;
          totalCards += s.count;
          usedMB += s.usedMB;
          totalMB += s.totalMB;
          if (s.maxTemp > maxTemp) maxTemp = s.maxTemp;
          for (const g of n.live.gpus) {
            if (g.mem_total_mb > 0 && g.mem_used_mb / g.mem_total_mb < 0.1) {
              idleCards++;
            }
          }
        }
        if (totalCards === 0) return null;
        const pct = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;
        return (
          <Card className="m3-outlined-card py-0">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="inline-flex items-center gap-1 rounded-full bg-primary/10 font-mono-num text-primary">
                  <Microchip className="size-3.5" />
                  <span>GPU 算力集群 · {gpuNodes} 台 / {totalCards} 卡</span>
                </Badge>
                <span className="font-mono-num text-muted-foreground">
                  显存已用 <strong className="text-foreground">{(usedMB / 1024).toFixed(1)}</strong> /{" "}
                  {(totalMB / 1024).toFixed(1)} GB ({pct}%)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono-num">
                <span className="text-success">空闲卡 (&lt;10% 显存): {idleCards} 张</span>
                <span className={maxTemp >= 80 ? "text-error" : maxTemp >= 65 ? "text-warning" : "text-muted-foreground"}>
                  集群最高温度: {maxTemp.toFixed(0)}°C
                </span>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {/* Global World Map Topology */}
      {nodes.length > 0 && (
        <div ref={mapSectionRef}>
          <Suspense
            fallback={
              <Card className="m3-outlined-card overflow-hidden py-0">
                <CardContent className="p-4">
                  <Skeleton className="h-[240px] w-full rounded-lg sm:h-[300px]" />
                </CardContent>
              </Card>
            }
          >
            <WorldMapCard
              nodes={nodes}
              onSelectNode={onSelectNode}
              highlightedNodeId={hoveredNodeId}
              flyToNodeId={flyToNodeId}
              onHoverClusterNodes={(ids) => setMapHoveredNodeIds(ids ?? [])}
            />
          </Suspense>
        </div>
      )}

      {/* Main Content Split: Snapshot Table + Recent Events */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <Card className="m3-outlined-card py-0 xl:col-span-8">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <div>
              <CardTitle className="text-sm font-semibold">{t("overview.snapshot")}</CardTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                展示 {searchFilteredNodes.length} 台主机运行与配额使用情况
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onNavigateDomain("fleet")}
              className="h-7 whitespace-nowrap rounded-full text-xs text-primary"
            >
              {t("overview.manageAll")}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {searchFilteredNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">
                  {searchQuery ? `未找到匹配 “${searchQuery}” 的节点` : "暂未接入任何主机"}
                </p>
                {searchQuery && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onClearSearch}
                    className="h-7 rounded-full text-xs"
                  >
                    清除筛选条件
                  </Button>
                )}
              </div>
            ) : (
              <>
                {/* Mobile Compact Node Snapshot Cards */}
                <div className="max-h-[460px] divide-y divide-border overflow-y-auto beacon-scroll md:hidden">
                  {searchFilteredNodes.map((n) => {
                    const sp = statusPill(n.status);
                    const ramPct =
                      n.mem_total > 0
                        ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
                        : 0;
                    const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
                    const unlimited = n.traffic_limit <= 0;
                    const isMapHighlighted = mapHoveredNodeIds.includes(n.id);

                    return (
                      <div
                        key={n.id}
                        onClick={() => onSelectNode(n.id)}
                        onMouseEnter={() => setHoveredNodeId(n.id)}
                        onMouseLeave={() => setHoveredNodeId((prev) => (prev === n.id ? null : prev))}
                        className={`block w-full cursor-pointer space-y-2 p-3.5 text-left transition-colors ${
                          isMapHighlighted ? "bg-primary/8 ring-1 ring-inset ring-primary/35" : "hover:bg-surface/70"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <RegionFlag region={n.region} size="sm" />
                            <span className="truncate text-sm font-medium text-foreground">
                              {n.name}
                            </span>
                            <AgentVersionBadge
                              agentVersion={n.agent_version}
                              serverVersion={serverVersion}
                              compact
                            />
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              title="在地图上定位"
                              aria-label={`在地图上定位 ${n.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleLocateOnMap(n.id);
                              }}
                              className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
                            >
                              <MapPin className="size-3.5" />
                            </button>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium ${sp.tone}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${sp.dot}`} />
                              {sp.label}
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 font-mono-num text-xs">
                          <div>
                            <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              <Cpu className="size-3 text-primary/80" />
                              <span>{n.live.cpu.toFixed(0)}%</span>
                            </div>
                            <Progress value={Math.min(100, n.live.cpu)} variant="cpu" className="mt-1 h-1" />
                          </div>
                          <div>
                            <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              <MemoryStick className="size-3 text-chart-4" />
                              <span>{ramPct.toFixed(0)}%</span>
                            </div>
                            <Progress value={ramPct} variant="ram" className="mt-1 h-1" />
                          </div>
                          <div className="space-y-0.5 text-right text-[11px]">
                            <div className="flex items-center justify-end gap-1 text-foreground">
                              <ArrowDown className="size-3 shrink-0 text-success" />
                              <span>{formatBytes(n.live.net_in_bps, true)}</span>
                            </div>
                            <div className="flex items-center justify-end gap-1 text-muted-foreground">
                              <ArrowUp className="size-3 shrink-0 text-primary" />
                              <span>{formatBytes(n.live.net_out_bps, true)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-muted-foreground">
                          <span>
                            {n.region || "默认区"}
                            {n.group ? ` · ${n.group}` : ""}
                          </span>
                          <span>
                            {unlimited
                              ? `月用 ${formatBytes(periodUsed)}`
                              : `${formatBytes(n.quota_used)} / ${formatBytes(n.traffic_limit)} (${n.quota_pct.toFixed(0)}%)`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Snapshot Table */}
                <div className="hidden md:block">
                <Table containerClassName="max-h-[460px] overflow-auto beacon-scroll">
                  <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                    <TableRow className="bg-surface/80 hover:bg-surface/80">
                      <TableHead className="whitespace-nowrap pl-4 text-xs font-medium">节点</TableHead>
                      <TableHead className="whitespace-nowrap text-xs font-medium">状态</TableHead>
                      <TableHead className="whitespace-nowrap text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <Cpu className="size-3.5 text-primary/80" />
                          <span>CPU</span>
                        </span>
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <MemoryStick className="size-3.5 text-chart-4" />
                          <span>内存</span>
                        </span>
                      </TableHead>
                      <TableHead className="w-[136px] min-w-[136px] max-w-[136px] whitespace-nowrap text-right text-xs font-medium">
                        <span className="inline-flex items-center justify-end gap-1">
                          <ArrowUpDown className="size-3.5 text-success" />
                          <span>实时速率</span>
                        </span>
                      </TableHead>
                      <TableHead className="whitespace-nowrap pr-4 text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <Network className="size-3.5 text-warning" />
                          <span>月度流量</span>
                        </span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {searchFilteredNodes.map((n) => {
                      const sp = statusPill(n.status);
                      const ramPct =
                        n.mem_total > 0
                          ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
                          : 0;
                      const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
                      const unlimited = n.traffic_limit <= 0;
                      const isMapHighlighted = mapHoveredNodeIds.includes(n.id);

                      return (
                        <TableRow
                          key={n.id}
                          onClick={() => onSelectNode(n.id)}
                          onMouseEnter={() => setHoveredNodeId(n.id)}
                          onMouseLeave={() => setHoveredNodeId((prev) => (prev === n.id ? null : prev))}
                          className={`group cursor-pointer transition-colors ${
                            isMapHighlighted ? "bg-primary/8" : "hover:bg-surface/70"
                          }`}
                        >
                          <TableCell className="py-2.5 pl-4">
                            <div className="flex items-center gap-2">
                              <RegionFlag region={n.region} size="sm" />
                              <span className="whitespace-nowrap font-medium text-foreground">
                                {n.name}
                              </span>
                              <AgentVersionBadge
                                agentVersion={n.agent_version}
                                serverVersion={serverVersion}
                                compact
                              />
                              <button
                                type="button"
                                title="在地图上定位"
                                aria-label={`在地图上定位 ${n.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleLocateOnMap(n.id);
                                }}
                                className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-all hover:bg-primary/10 hover:text-primary group-hover:opacity-100 focus-visible:opacity-100"
                              >
                                <MapPin className="size-3.5" />
                              </button>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                              <span>{n.region || "默认区"}</span>
                              {n.group && <span>· {n.group}</span>}
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5">
                            <span
                              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium ${sp.tone}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${sp.dot}`} />
                              {sp.label}
                            </span>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            <div className="w-20 space-y-1">
                              <div>{n.live.cpu.toFixed(1)}%</div>
                              <Progress value={Math.min(100, n.live.cpu)} variant="cpu" className="h-1" />
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            <div className="w-20 space-y-1">
                              <div>{ramPct.toFixed(1)}%</div>
                              <Progress value={ramPct} variant="ram" className="h-1" />
                            </div>
                          </TableCell>
                          <TableCell className="w-[136px] min-w-[136px] max-w-[136px] whitespace-nowrap py-2.5 text-right font-mono-num text-xs">
                            <div className="ml-auto flex w-[120px] flex-col gap-0.5 rounded-md border border-border-subtle bg-surface/60 px-2 py-1 tabular-nums">
                              <div className="flex items-center justify-between gap-1.5 text-foreground">
                                <ArrowDown className="size-3 shrink-0 text-success" />
                                <span className="truncate text-right">{formatBytes(n.live.net_in_bps, true)}</span>
                              </div>
                              <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
                                <ArrowUp className="size-3 shrink-0 text-primary" />
                                <span className="truncate text-right">{formatBytes(n.live.net_out_bps, true)}</span>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5 pr-4 font-mono-num text-xs">
                            {unlimited ? (
                              <div className="whitespace-nowrap">
                                <div className="text-foreground">
                                  {formatBytes(periodUsed)}
                                </div>
                                <div className="text-muted-foreground">不限配额</div>
                              </div>
                            ) : (
                              <div className="min-w-44 space-y-1 whitespace-nowrap">
                                <div className="flex items-center justify-between gap-2">
                                  <span>
                                    <span className="text-foreground">{formatBytes(n.quota_used)}</span>
                                    <span className="text-muted-foreground">
                                      {" "}/ {formatBytes(n.traffic_limit)} ({trafficTypeLabel(n.traffic_limit_type)})
                                    </span>
                                  </span>
                                  <span className="text-muted-foreground">
                                    {n.quota_pct.toFixed(0)}%
                                  </span>
                                </div>
                                <Progress
                                  value={Math.min(100, n.quota_pct)}
                                  variant="traffic"
                                  className="h-1"
                                />
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Recent Events Card */}
        <Card className="m3-outlined-card py-0 xl:col-span-4">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <CardTitle className="text-sm font-semibold">{t("overview.recentEvents")}</CardTitle>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onNavigateDomain("alerting")}
              className="h-7 whitespace-nowrap rounded-full text-xs text-primary"
            >
              {t("overview.allEvents")}
            </Button>
          </CardHeader>
          <CardContent className="p-4">
            {recentEvents.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <CheckCircle2 className="h-7 w-7 text-success" />
                <p className="text-sm font-medium text-foreground">{t("overview.noEvents")}</p>
                <p className="text-xs text-muted-foreground">
                  所有监控规则与探针指标均处于正常阈值内
                </p>
              </div>
            ) : (
              <div className="max-h-[420px] space-y-2.5 overflow-y-auto beacon-scroll pr-1">
                <AnimatePresence initial={false}>
                  {recentEvents.map((ev) => {
                    const isFiring = ev.status === "firing";
                    return (
                      <AnimatedListItem key={ev.id}>
                        <button
                          type="button"
                          onClick={() => onSelectNode(ev.node_id)}
                          className="flex w-full items-start gap-3 rounded-xl border border-border bg-surface/40 p-2.5 text-left transition-colors hover:bg-surface"
                        >
                          <span
                            className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                              isFiring ? "bg-error" : "bg-success"
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {ev.rule_name}
                              </span>
                              <Badge
                                variant="outline"
                                className={`h-5 shrink-0 whitespace-nowrap rounded-full border-0 px-2 text-xs ${
                                  isFiring
                                    ? "bg-error/10 text-error"
                                    : "bg-success/10 text-success"
                                }`}
                              >
                                {isFiring ? "告警中" : "已恢复"}
                              </Badge>
                            </div>
                            <div className="mt-0.5 truncate text-xs text-muted-foreground">
                              {ev.node_name} · {ev.message}
                            </div>
                            <div className="mt-1 font-mono-num text-xs text-text-muted">
                              {formatDateTime(ev.resolved_at || ev.started_at)}
                            </div>
                          </div>
                        </button>
                      </AnimatedListItem>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Billing & Renewal Detail Modal */}
      <Dialog open={billingDialogOpen} onOpenChange={setBillingDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Coins className="size-4 text-primary" />
              <span>资产价值、到期与流量耗尽明细</span>
            </DialogTitle>
            <DialogDescription className="font-mono-num text-xs">
              {billingSummary.pricedNodeCount > 0
                ? `已配置计费 ${billingSummary.pricedNodeCount} 台 · 月均估算 ¥${billingSummary.monthlyCnyTotal.toFixed(2)} · 年均估算 ¥${billingSummary.yearlyCnyTotal.toFixed(0)}`
                : "暂未配置节点计费信息，可在节点编辑中设置价格与到期时间"}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[65vh] space-y-4 overflow-y-auto beacon-scroll px-5 py-3 text-xs">
            {billingSummary.byCurrency.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">分币种月均：</span>
                {billingSummary.byCurrency.map((item) => (
                  <span
                    key={item.currency}
                    className="whitespace-nowrap rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono-num text-foreground"
                  >
                    {currencySymbol(item.currency)}
                    {item.monthly.toFixed(2)}/月
                  </span>
                ))}
              </div>
            )}

            {/* 即将到期 / 已过期 */}
            {billingSummary.expiringSoon.length > 0 && (
              <div className="space-y-2 rounded-xl border border-border bg-surface/50 p-3">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <CalendarClock className="size-3.5 text-warning" />
                  <span>30 天内到期 / 已过期 ({billingSummary.expiringSoon.length})</span>
                </div>
                <div className="space-y-1.5">
                  {billingSummary.expiringSoon.map(({ node, expired }) => {
                    const exp = formatExpiry(node.expired_at);
                    const canRenew = Boolean(onRenewNode) && (node.billing_cycle ?? 30) > 0;
                    return (
                      <div
                        key={node.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setBillingDialogOpen(false);
                            onSelectNode(node.id);
                          }}
                          className="min-w-0 flex-1 truncate text-left hover:text-primary"
                        >
                          <span className="font-medium text-foreground">{node.name}</span>
                          <span
                            className={`ml-2 font-mono-num ${
                              expired ? "text-error" : "text-warning"
                            }`}
                          >
                            {exp.dateStr} · {exp.label}
                          </span>
                        </button>
                        {canRenew && (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={renewingId === node.id}
                            onClick={() => void handleRenew(node)}
                            className="h-6 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[11px]"
                          >
                            <RefreshCw
                              className={`size-3 ${renewingId === node.id ? "animate-spin" : ""}`}
                            />
                            已续期
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 流量耗尽预警 */}
            {billingSummary.trafficWarnings.length > 0 && (
              <div className="space-y-2 rounded-xl border border-border bg-surface/50 p-3">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <Flame className="size-3.5 text-error" />
                  <span>流量耗尽预警 ({billingSummary.trafficWarnings.length})</span>
                </div>
                <div className="space-y-1.5">
                  {billingSummary.trafficWarnings.map(({ node, forecast }) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        setBillingDialogOpen(false);
                        onSelectNode(node.id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-primary/40"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-medium text-foreground">{node.name}</span>
                        <span className="ml-2 font-mono-num text-muted-foreground">
                          日均 {formatBytes(forecast.dailyAvgBytes)}/天
                        </span>
                      </div>
                      <div className="shrink-0 whitespace-nowrap font-mono-num">
                        {forecast.daysUntilExhausted === 0 ? (
                          <span className="font-semibold text-error">已用尽</span>
                        ) : forecast.daysUntilExhausted > 0 ? (
                          <span className="font-semibold text-warning">
                            约 {forecast.daysUntilExhausted} 天耗尽 ({forecast.projectedPct}%)
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            预计 {forecast.projectedPct}%
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 单机资产明细表 */}
            <div className="space-y-2">
              <div className="font-medium text-foreground">
                单机资产与续费明细 ({pricedOrExpiringNodes.length})
              </div>
              {pricedOrExpiringNodes.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface/40 px-4 py-6 text-center text-muted-foreground">
                  暂无已录入价格或到期时间的节点
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-surface/60 hover:bg-surface/60">
                        <TableHead className="whitespace-nowrap pl-3 text-xs">节点</TableHead>
                        <TableHead className="whitespace-nowrap text-xs">计费金额</TableHead>
                        <TableHead className="whitespace-nowrap pr-3 text-right text-xs">到期时间</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pricedOrExpiringNodes.map((n) => {
                        const priceText = formatPrice(n.price, n.currency, n.billing_cycle);
                        const exp = formatExpiry(n.expired_at);
                        return (
                          <TableRow
                            key={n.id}
                            onClick={() => {
                              setBillingDialogOpen(false);
                              onSelectNode(n.id);
                            }}
                            className="cursor-pointer hover:bg-surface/60"
                          >
                            <TableCell className="py-2 pl-3 font-medium">
                              {n.name}
                              {n.region ? (
                                <span className="ml-1.5 text-muted-foreground">({n.region})</span>
                              ) : null}
                            </TableCell>
                            <TableCell className="whitespace-nowrap py-2 font-mono-num">
                              {priceText || "--"}
                              {n.auto_renew ? (
                                <span className="ml-1.5 rounded-full bg-surface px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  自动续费
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell
                              className={`whitespace-nowrap py-2 pr-3 text-right font-mono-num ${
                                exp.urgent ? "text-warning" : "text-muted-foreground"
                              }`}
                            >
                              {exp.dateStr ? `${exp.dateStr} · ${exp.label}` : "--"}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="rounded-full"
              onClick={() => setBillingDialogOpen(false)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

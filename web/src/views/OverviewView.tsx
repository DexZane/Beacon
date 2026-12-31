import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  Maximize2,
  MemoryStick,
  Microchip,
  Minimize2,
  Network,
  RefreshCw,
  Server,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import { AnimatedListItem } from "@/components/ui/animated-list";
import { Badge } from "@/components/ui/badge";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  InteractiveCard,
} from "@/components/ui/card";
import { SlidingNumber } from "@/components/ui/sliding-number";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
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
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchNodesMetricsSummary } from "../api/client";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { summarizeNodeGPUs } from "../components/NodeGpuCard";
import { OverviewMobileNodeCard } from "../components/OverviewMobileNodeCard";
import { OverviewNodeRow } from "../components/OverviewNodeRow";
import { MEDIA_QUERY_MD, MEDIA_QUERY_SM, useMediaQuery } from "../hooks/useMediaQuery";
import { useReducedMotion } from "../hooks/useReducedMotion";
import {
  getTelemetryNodes,
  useNodes,
  useNodesMeta,
  useTelemetryMetaVersion,
  type NodeMetaItem,
} from "../stores/telemetryStore";
import { filterNodesByQuery } from "../utils/selectors";
import { Skeleton } from "@/components/ui/skeleton";
import { getInlineLang } from "@/components/ui/lang-region";
import { isInteractiveTarget } from "@/lib/utils";

const WorldMapCard = lazy(() =>
  import("../components/WorldMapCard").then((m) => ({ default: m.WorldMapCard })),
);
import { useI18n } from "../i18n";
import type { AlertEvent, NodeItem, ProbeTask, SiteSettings } from "../types/contract";
import {
  computeNodeIdsKey,
  startHistoricalSummarySync,
  type HistSummary,
} from "../utils/historicalSummary";
import {
  computeStaticBillingKey,
  computeStaticBillingSummary,
  computeTrafficQuotaKey,
  computeTrafficWarnings,
  type StaticBillingSummary,
  type TrafficForecastCache,
} from "../utils/forecast";
import {
  currencySymbol,
  formatBytes,
  formatDateTime,
  formatExpiry,
  formatPrice,
} from "../utils/format";

export type OverviewTimeWindow = "15m" | "1h" | "6h" | "24h" | "Live";

interface OverviewViewProps {
  active: boolean;
  site: SiteSettings;
  nodes?: NodeItem[];
  searchFilteredNodes?: NodeItem[];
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

function useOverviewTrafficWarnings(nodesProp?: NodeItem[]) {
  const storeNodes = useNodes();
  const nodes = nodesProp ?? storeNodes;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const forecastCacheRef = useRef<TrafficForecastCache>(new Map());
  const trafficQuotaKey = useMemo(() => computeTrafficQuotaKey(nodes), [nodes]);
  return useMemo(
    () =>
      computeTrafficWarnings(
        nodesRef.current,
        Math.floor(Date.now() / 1000),
        forecastCacheRef.current,
      ),
    [trafficQuotaKey],
  );
}

interface OverviewOnlineKpiCardProps {
  onlineCount: number;
  totalNodes: number;
  offlineCount: number;
  firingCount: number;
  onOpenAlerting: () => void;
}

const OverviewOnlineKpiCard = memo(function OverviewOnlineKpiCard({
  onlineCount,
  totalNodes,
  offlineCount,
  firingCount,
  onOpenAlerting,
}: OverviewOnlineKpiCardProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en-US";

  return (
    <SpotlightCard intensity={0.1} spotlightSize={220} borderGlow={0.35} className="h-full rounded-xl">
      <Card className="m3-outlined-card relative h-full overflow-hidden py-0">
        {firingCount > 0 && (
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
              <SlidingNumber value={onlineCount} />
            </span>
            <span className="font-mono-num text-xs text-muted-foreground sm:text-sm">
              / {totalNodes}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] sm:mt-2.5 sm:gap-2 sm:text-xs">
            <span
              className={`whitespace-nowrap rounded-full px-2 py-0.5 font-medium sm:px-2.5 ${
                offlineCount === 0
                  ? "bg-success/10 text-success"
                  : "bg-error/10 text-error"
              }`}
            >
              {offlineCount === 0
                ? t("overview.kpi.allOnline")
                : isEn
                  ? `${offlineCount} offline`
                  : `${offlineCount} 台离线`}
            </span>
            <button
              type="button"
              onClick={onOpenAlerting}
              className={`inline-flex min-h-6 min-w-6 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 font-medium transition-colors sm:px-2.5 ${
                firingCount === 0
                  ? "bg-surface text-muted-foreground hover:text-foreground"
                  : "bg-error/10 text-error hover:bg-error/15"
              }`}
            >
              {firingCount > 0 && <AlertCircle className="h-3 w-3 shrink-0" />}
              <span>
                {isEn
                  ? `${firingCount} ${firingCount === 1 ? "alert" : "alerts"}`
                  : firingCount === 0
                    ? "0 告警"
                    : `${firingCount} 告警`}
              </span>
            </button>
          </div>
        </CardContent>
      </Card>
    </SpotlightCard>
  );
});

interface OverviewLoadKpiCardProps {
  avgCpu: number;
  avgRamPct: number;
}

const OverviewLoadKpiCard = memo(function OverviewLoadKpiCard({
  avgCpu,
  avgRamPct,
}: OverviewLoadKpiCardProps) {
  const { t } = useI18n();

  return (
    <SpotlightCard intensity={0.1} spotlightSize={220} borderGlow={0.35} className="h-full rounded-xl">
      <Card className="m3-outlined-card h-full py-0">
        <CardContent className="p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
            <span className="truncate">{t("overview.kpi.load")}</span>
            <Cpu className="h-3.5 w-3.5 shrink-0 text-metric-cpu sm:h-4 sm:w-4" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1 sm:mt-2">
            <span className="inline-flex items-baseline font-mono-num text-xl font-semibold text-foreground sm:text-2xl">
              <SlidingNumber value={avgCpu} decimalPlaces={1} />
              <span>%</span>
            </span>
            <span className="ml-0.5 whitespace-nowrap text-[11px] text-muted-foreground sm:ml-1 sm:text-xs">CPU</span>
          </div>
          <div className="mt-2 space-y-1 sm:mt-2.5">
            <Progress
              value={Math.min(100, avgCpu)}
              variant="cpu"
              aria-label={`${t("overview.kpi.load")} CPU`}
              className="h-1.5"
            />
            <div className="flex justify-between font-mono-num text-[11px] text-muted-foreground sm:text-xs">
              <span className="truncate">{t("overview.kpi.ramAvg")}</span>
              <span className="inline-flex items-baseline">
                <SlidingNumber value={avgRamPct} decimalPlaces={1} />%
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </SpotlightCard>
  );
});

interface OverviewThroughputKpiCardProps {
  formattedInRate: string;
  formattedOutRate: string;
  probeCount: number;
  prefersReducedMotion: boolean;
}

const OverviewThroughputKpiCard = memo(function OverviewThroughputKpiCard({
  formattedInRate,
  formattedOutRate,
  probeCount,
  prefersReducedMotion,
}: OverviewThroughputKpiCardProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en-US";
  const inRateRef = useRef<HTMLSpanElement | null>(null);
  const outRateRef = useRef<HTMLSpanElement | null>(null);
  const prevInRateRef = useRef(formattedInRate);
  const prevOutRateRef = useRef(formattedOutRate);

  useEffect(() => {
    if (prevInRateRef.current === formattedInRate) return;
    prevInRateRef.current = formattedInRate;
    if (prefersReducedMotion) return;
    const el = inRateRef.current;
    if (el && typeof el.animate === "function") {
      el.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: 240,
        easing: "ease-out",
      });
    }
  }, [formattedInRate, prefersReducedMotion]);

  useEffect(() => {
    if (prevOutRateRef.current === formattedOutRate) return;
    prevOutRateRef.current = formattedOutRate;
    if (prefersReducedMotion) return;
    const el = outRateRef.current;
    if (el && typeof el.animate === "function") {
      el.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: 240,
        easing: "ease-out",
      });
    }
  }, [formattedOutRate, prefersReducedMotion]);

  return (
    <SpotlightCard intensity={0.1} spotlightSize={220} borderGlow={0.35} className="h-full rounded-xl">
      <Card className="m3-outlined-card h-full py-0">
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
            <span className="inline-flex min-w-0 items-center gap-1">
              <ArrowUpDown className="size-3.5 shrink-0 text-metric-net-in" />
              <span>{t("overview.kpi.throughput")}</span>
            </span>
            <span className="whitespace-nowrap font-mono-num text-[11px] text-muted-foreground sm:text-xs">
              {isEn
                ? `${probeCount} ${probeCount === 1 ? "probe" : "probes"}`
                : `${probeCount} 探测`}
            </span>
          </div>
          <div className="mt-1.5 space-y-1 font-mono-num sm:mt-2">
            <div className="flex items-center justify-between gap-1 sm:gap-2">
              <ArrowDown className="size-3.5 shrink-0 text-metric-net-in" />
              <span className="truncate text-sm font-semibold text-foreground sm:text-lg">
                <span ref={inRateRef} className="inline-block">
                  {formattedInRate}
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 sm:gap-2">
              <ArrowUp className="size-3.5 shrink-0 text-metric-net-out" />
              <span className="truncate text-xs font-medium text-foreground sm:text-sm">
                <span ref={outRateRef} className="inline-block">
                  {formattedOutRate}
                </span>
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </SpotlightCard>
  );
});

interface OverviewBillingKpiCardProps {
  pricedNodeCount: number;
  monthlyCnyTotal: number;
  yearlyCnyTotal: number;
  expiringSoonCount: number;
  trafficWarningsCount: number;
  onOpenBilling: () => void;
}

const OverviewBillingKpiCard = memo(function OverviewBillingKpiCard({
  pricedNodeCount,
  monthlyCnyTotal,
  yearlyCnyTotal,
  expiringSoonCount,
  trafficWarningsCount,
  onOpenBilling,
}: OverviewBillingKpiCardProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en-US";

  return (
    <SpotlightCard intensity={0.1} spotlightSize={220} borderGlow={0.35} className="h-full rounded-xl">
      <InteractiveCard
        onClick={onOpenBilling}
        className="m3-outlined-card py-0 hover:border-primary/50"
      >
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground sm:text-xs">
            <span>{t("overview.kpi.billing")}</span>
            {expiringSoonCount > 0 ? (
              <span className="whitespace-nowrap rounded-full bg-error/10 px-1.5 py-0.5 text-[10px] font-medium text-error sm:px-2 sm:text-[11px]">
                {isEn
                  ? `${expiringSoonCount} due`
                  : `${expiringSoonCount} 临期`}
              </span>
            ) : (
              <Coins className="h-3.5 w-3.5 shrink-0 text-muted-foreground sm:h-4 sm:w-4" />
            )}
          </div>
          <div className="mt-1.5 flex items-baseline gap-1 sm:mt-2 sm:gap-1.5">
            {pricedNodeCount > 0 ? (
              <>
                <span className="inline-flex items-baseline font-mono-num text-xl font-semibold text-foreground sm:text-2xl">
                  <span>¥</span>
                  <SlidingNumber value={monthlyCnyTotal} decimalPlaces={2} />
                </span>
                <span className="whitespace-nowrap text-[11px] text-muted-foreground sm:text-xs">
                  {isEn ? "/mo" : "/月"}
                </span>
              </>
            ) : (
              <span className="text-sm font-semibold text-muted-foreground sm:text-lg">
                {isEn ? "Not set" : "未配置"}
              </span>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-1 text-[11px] sm:mt-2.5 sm:gap-2 sm:text-xs">
            <span className="truncate font-mono-num text-muted-foreground">
              {pricedNodeCount > 0
                ? isEn
                  ? `Yr ¥${yearlyCnyTotal.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                  : `年 ¥${yearlyCnyTotal.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`
                : isEn
                  ? `${trafficWarningsCount} warnings`
                  : `${trafficWarningsCount} 预警`}
            </span>
            <span className="shrink-0 whitespace-nowrap font-medium text-primary">
              {t("overview.kpi.viewDetail")}
            </span>
          </div>
        </CardContent>
      </InteractiveCard>
    </SpotlightCard>
  );
});

interface OverviewBillingKpiSectionProps {
  nodesProp?: NodeItem[];
  pricedNodeCount: number;
  monthlyCnyTotal: number;
  yearlyCnyTotal: number;
  expiringSoonCount: number;
  onOpenBilling: () => void;
}

const OverviewBillingKpiSection = memo(function OverviewBillingKpiSection({
  nodesProp,
  pricedNodeCount,
  monthlyCnyTotal,
  yearlyCnyTotal,
  expiringSoonCount,
  onOpenBilling,
}: OverviewBillingKpiSectionProps) {
  const trafficWarnings = useOverviewTrafficWarnings(nodesProp);
  return (
    <OverviewBillingKpiCard
      pricedNodeCount={pricedNodeCount}
      monthlyCnyTotal={monthlyCnyTotal}
      yearlyCnyTotal={yearlyCnyTotal}
      expiringSoonCount={expiringSoonCount}
      trafficWarningsCount={trafficWarnings.length}
      onOpenBilling={onOpenBilling}
    />
  );
});

interface OverviewTrafficWarningPillProps {
  nodesProp?: NodeItem[];
  onOpenBilling: () => void;
}

const OverviewTrafficWarningPill = memo(function OverviewTrafficWarningPill({
  nodesProp,
  onOpenBilling,
}: OverviewTrafficWarningPillProps) {
  const { locale } = useI18n();
  const isEn = locale === "en-US";
  const trafficWarnings = useOverviewTrafficWarnings(nodesProp);
  if (trafficWarnings.length === 0) return null;

  return (
    <button
      type="button"
      onClick={onOpenBilling}
      className="inline-flex items-center gap-1.5 rounded-full border border-error/35 bg-error/10 px-3 py-1 font-medium text-error transition-colors hover:bg-error/15"
    >
      <Flame className="size-3.5 shrink-0" />
      <span>
        {isEn
          ? `${trafficWarnings.length} traffic warnings`
          : `${trafficWarnings.length} 台流量预警`}
      </span>
    </button>
  );
});

interface OverviewLiveMetricsSectionProps {
  nodesProp?: NodeItem[];
  timeWindow: OverviewTimeWindow;
  histByNode: Record<string, HistSummary>;
  onlineCount: number;
  probeCount: number;
  prefersReducedMotion: boolean;
  onlineKpiSlot: ReactNode;
  billingKpiSlot: ReactNode;
  expiringPillSlot: ReactNode;
  trafficWarningPillSlot: ReactNode;
  onNavigateFleet: () => void;
}

const OverviewLiveMetricsSection = memo(function OverviewLiveMetricsSection({
  nodesProp,
  timeWindow,
  histByNode,
  onlineCount,
  probeCount,
  prefersReducedMotion,
  onlineKpiSlot,
  billingKpiSlot,
  expiringPillSlot,
  trafficWarningPillSlot,
  onNavigateFleet,
}: OverviewLiveMetricsSectionProps) {
  const { locale } = useI18n();
  const isEn = locale === "en-US";
  const storeNodes = useNodes();
  const nodes = nodesProp ?? storeNodes;

  const liveMetrics = useMemo(() => {
    let cpuSum = 0;
    let ramPctSum = 0;
    let totalInBps = 0;
    let totalOutBps = 0;

    for (const n of nodes) {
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

    return {
      avgCpu: nodes.length > 0 ? cpuSum / activeSampleCount : 0,
      avgRamPct: nodes.length > 0 ? ramPctSum / activeSampleCount : 0,
      totalInBps,
      totalOutBps,
    };
  }, [nodes, timeWindow, histByNode, onlineCount]);

  const formattedInRate = formatBytes(liveMetrics.totalInBps, true);
  const formattedOutRate = formatBytes(liveMetrics.totalOutBps, true);

  const gpuSummary = useMemo(() => {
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
    return { totalCards, gpuNodes, usedMB, totalMB, maxTemp, idleCards, pct };
  }, [nodes]);

  return (
    <>
      {/* 4 Material 3 Outlined KPI Summary Cards (auto-fit rem grid for 100% and 200% zoom) */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-2.5 sm:gap-4">
        {onlineKpiSlot}

        <OverviewLoadKpiCard
          avgCpu={liveMetrics.avgCpu}
          avgRamPct={liveMetrics.avgRamPct}
        />

        <OverviewThroughputKpiCard
          formattedInRate={formattedInRate}
          formattedOutRate={formattedOutRate}
          probeCount={probeCount}
          prefersReducedMotion={prefersReducedMotion}
        />

        {/* 4th KPI Summary Tile: Assets & Renewals (click to open detail modal) */}
        {billingKpiSlot}
      </div>

      {/* Merged Compact Capsule Bar: Renewal/Traffic Warnings + GPU Cluster Summary */}
      <div className="flex flex-wrap items-center gap-2 text-xs empty:hidden">
        {expiringPillSlot}
        {trafficWarningPillSlot}
        {gpuSummary && (
          <button
            type="button"
            onClick={onNavigateFleet}
            className="inline-flex flex-wrap items-center gap-2 rounded-full border border-primary/25 bg-primary/8 px-3 py-1 font-mono-num text-foreground transition-colors hover:bg-primary/12"
          >
            <span className="inline-flex items-center gap-1 font-medium text-primary">
              <Microchip className="size-3.5 shrink-0" />
              <span>
                {isEn
                  ? `GPU ${gpuSummary.gpuNodes}n/${gpuSummary.totalCards}c`
                  : `GPU ${gpuSummary.gpuNodes}台/${gpuSummary.totalCards}卡`}
              </span>
            </span>
            <span className="text-muted-foreground">
              {isEn ? "VRAM" : "显存"} {(gpuSummary.usedMB / 1024).toFixed(1)}/{(gpuSummary.totalMB / 1024).toFixed(1)}G ({gpuSummary.pct}%)
            </span>
            <span className="text-success">
              {isEn ? `Idle ${gpuSummary.idleCards}` : `空闲 ${gpuSummary.idleCards}`}
            </span>
            <span
              className={
                gpuSummary.maxTemp >= 80
                  ? "text-error"
                  : gpuSummary.maxTemp >= 65
                    ? "text-warning"
                    : "text-muted-foreground"
              }
            >
              {gpuSummary.maxTemp.toFixed(0)}°C
            </span>
          </button>
        )}
      </div>
    </>
  );
});

interface OverviewRecentAlertsCardProps {
  recentEvents: AlertEvent[];
  onSelectNode: (id: string) => void;
  onOpenAlerting: () => void;
}

const OverviewRecentAlertsCard = memo(function OverviewRecentAlertsCard({
  recentEvents,
  onSelectNode,
  onOpenAlerting,
}: OverviewRecentAlertsCardProps) {
  const { t, locale, documentLang } = useI18n();
  const isEn = locale === "en-US";

  return (
    <Card className="m3-outlined-card py-0">
      <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
        <CardTitle className="text-sm font-semibold">{t("overview.recentEvents")}</CardTitle>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenAlerting}
          className="h-7 whitespace-nowrap rounded-full text-xs text-primary"
        >
          {t("overview.allEvents")}
        </Button>
      </CardHeader>
      <CardContent className="p-4">
        {recentEvents.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
            <CheckCircle2 className="h-7 w-7 text-success" />
            <p className="text-sm font-medium text-foreground">{t("overview.noEvents")}</p>
            <p className="text-xs text-muted-foreground">
              {isEn
                ? "All monitoring rules and probe metrics are within normal thresholds"
                : "所有监控规则与探针指标均处于正常阈值内"}
            </p>
          </div>
        ) : (
          <div className="max-h-[340px] space-y-2.5 overflow-y-auto beacon-scroll pr-1">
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
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className="whitespace-normal break-words text-xs font-semibold text-foreground"
                            lang={getInlineLang(ev.rule_name, documentLang)}
                          >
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
                            {isFiring
                              ? isEn
                                ? "Firing"
                                : "告警中"
                              : isEn
                                ? "Resolved"
                                : "已恢复"}
                          </Badge>
                        </div>
                        <div className="mt-0.5 whitespace-normal break-words text-xs text-muted-foreground">
                          <span lang={getInlineLang(ev.node_name, documentLang)}>
                            {ev.node_name}
                          </span>
                          {" · "}
                          <span lang={getInlineLang(ev.message, documentLang)}>
                            {ev.message}
                          </span>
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
  );
});

interface OverviewTopologyBentoProps {
  nodes?: NodeItem[];
  searchFilteredNodes?: NodeItem[];
  searchQuery: string;
  serverVersion: string;
  isDesktop: boolean;
  onClearSearch: () => void;
  onSelectNode: (id: string) => void;
  onNavigateFleet: () => void;
  recentAlertsSlot: ReactNode;
}

const OverviewTopologyBento = memo(function OverviewTopologyBento({
  nodes: nodesProp,
  searchFilteredNodes: searchFilteredNodesProp,
  searchQuery,
  serverVersion,
  isDesktop,
  onClearSearch,
  onSelectNode,
  onNavigateFleet,
  recentAlertsSlot,
}: OverviewTopologyBentoProps) {
  const storeNodes = useNodes();
  const nodes = nodesProp ?? storeNodes;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchFilteredNodes = useMemo(
    () => searchFilteredNodesProp ?? filterNodesByQuery(nodes, normalizedQuery),
    [searchFilteredNodesProp, nodes, normalizedQuery],
  );
  const hasNodes = nodes.length > 0;
  const { t, locale } = useI18n();
  const isEn = locale === "en-US";
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [flyToNodeId, setFlyToNodeId] = useState<string | null>(null);
  const [mapHoveredNodeIds, setMapHoveredNodeIds] = useState<string[]>([]);
  const [mapExpanded, setMapExpanded] = useState(false);
  const mapSectionRef = useRef<HTMLDivElement | null>(null);
  const mapHoveredSet = useMemo(() => new Set(mapHoveredNodeIds), [mapHoveredNodeIds]);

  const handleHoverClusterNodes = useCallback((ids: string[] | null) => {
    setMapHoveredNodeIds(ids ?? []);
  }, []);

  const handleLocateOnMap = useCallback((nodeId: string) => {
    setFlyToNodeId(null);
    requestAnimationFrame(() => setFlyToNodeId(nodeId));
    mapSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  const handleHoverNodeLeave = useCallback((nodeId: string) => {
    setHoveredNodeId((prev) => (prev === nodeId ? null : prev));
  }, []);

  const collapseMapHeaderAction = useMemo(
    () => (
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => setMapExpanded(false)}
        className="h-6 gap-1 rounded-full px-2 text-[11px]"
      >
        <Minimize2 className="size-3" />
        <span>{isEn ? "Collapse" : "收起至侧栏"}</span>
      </Button>
    ),
    [isEn],
  );

  const expandMapHeaderAction = useMemo(
    () => (
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => setMapExpanded(true)}
        className="h-6 gap-1 rounded-full px-2 text-[11px]"
        title={isEn ? "Expand full-width map" : "展开全宽地图"}
      >
        <Maximize2 className="size-3" />
        <span>{isEn ? "Expand" : "全宽"}</span>
      </Button>
    ),
    [isEn],
  );

  return (
    <>
      {/* Full-Width Expanded World Map (when user toggles expand) */}
      {hasNodes && mapExpanded && (
        <div ref={mapSectionRef}>
          <ErrorBoundary label="全球拓扑地图" compact>
            <Suspense
              fallback={
                <Card className="m3-outlined-card overflow-hidden py-0">
                  <CardContent className="p-4">
                    <Skeleton className="h-[280px] w-full rounded-lg sm:h-[320px]" />
                  </CardContent>
                </Card>
              }
            >
              <WorldMapCard
                {...(nodesProp ? { nodes: nodesProp } : {})}
                onSelectNode={onSelectNode}
                highlightedNodeId={hoveredNodeId}
                flyToNodeId={flyToNodeId}
                onHoverClusterNodes={handleHoverClusterNodes}
                headerAction={collapseMapHeaderAction}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}

      {/* Asymmetric Bento Grid: Left Snapshot Table (natural scroll) + Right Compact Map & Recent Events */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        <Card className={`m3-outlined-card py-0 ${mapExpanded ? "xl:col-span-8" : "xl:col-span-7"}`}>
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <div>
              <CardTitle className="text-sm font-semibold">{t("overview.snapshot")}</CardTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {isEn
                  ? `Status and quota usage for ${searchFilteredNodes.length} hosts`
                  : `展示 ${searchFilteredNodes.length} 台主机运行与配额使用情况`}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onNavigateFleet}
              className="h-7 whitespace-nowrap rounded-full text-xs text-primary"
            >
              {t("overview.manageAll")}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {searchFilteredNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">
                  {searchQuery
                    ? isEn
                      ? `No nodes matching "${searchQuery}"`
                      : `未找到匹配 “${searchQuery}” 的节点`
                    : isEn
                      ? "No hosts enrolled yet"
                      : "暂未接入任何主机"}
                </p>
                {searchQuery && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onClearSearch}
                    className="h-7 rounded-full text-xs"
                  >
                    {isEn ? "Clear filter" : "清除筛选条件"}
                  </Button>
                )}
              </div>
            ) : !isDesktop ? (
              /* Mobile Compact Node Snapshot Cards (natural scroll) */
              <div className="divide-y divide-border">
                {searchFilteredNodes.map((n) => (
                  <OverviewMobileNodeCard
                    key={n.id}
                    node={n}
                    isMapHighlighted={mapHoveredSet.has(n.id)}
                    onSelect={onSelectNode}
                    onHover={setHoveredNodeId}
                    onHoverLeave={handleHoverNodeLeave}
                    onLocate={handleLocateOnMap}
                  />
                ))}
              </div>
            ) : (
              /* Desktop Snapshot Table (natural canvas scroll + sticky header) */
              <div>
                <Table containerClassName="overflow-x-auto beacon-scroll">
                  <TableCaption className="sr-only">{t("overview.tableCaption")}</TableCaption>
                  <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                    <TableRow className="bg-surface/80 hover:bg-surface/80">
                      <TableHead className="whitespace-nowrap pl-4 text-xs font-medium">
                        {t("overview.col.node")}
                      </TableHead>
                      <TableHead className="w-[74px] whitespace-nowrap text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <Cpu className="size-3.5 text-metric-cpu" />
                          <span>CPU</span>
                        </span>
                      </TableHead>
                      <TableHead className="w-[74px] whitespace-nowrap text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <MemoryStick className="size-3.5 text-metric-ram" />
                          <span>{t("overview.col.ram")}</span>
                        </span>
                      </TableHead>
                      <TableHead className="w-[108px] whitespace-nowrap text-right text-xs font-medium">
                        <span className="inline-flex items-center justify-end gap-1">
                          <ArrowUpDown className="size-3.5 text-metric-net-in" />
                          <span>{isEn ? "Live Rate" : "实时速率"}</span>
                        </span>
                      </TableHead>
                      <TableHead className="w-[138px] whitespace-nowrap pr-4 text-xs font-medium">
                        <span className="inline-flex items-center gap-1">
                          <Network className="size-3.5 text-metric-traffic" />
                          <span>{isEn ? "Monthly Traffic" : "月度流量"}</span>
                        </span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {searchFilteredNodes.map((n) => (
                      <OverviewNodeRow
                        key={n.id}
                        node={n}
                        serverVersion={serverVersion}
                        isMapHighlighted={mapHoveredSet.has(n.id)}
                        onSelect={onSelectNode}
                        onHover={setHoveredNodeId}
                        onLocate={handleLocateOnMap}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right Bento Column: Compact World Map + Recent Events */}
        <div className={`space-y-5 ${mapExpanded ? "xl:col-span-4" : "xl:col-span-5"}`}>
          {hasNodes && !mapExpanded && (
            <div ref={mapSectionRef}>
              <ErrorBoundary label="全球拓扑地图" compact>
                <Suspense
                  fallback={
                    <Card className="m3-outlined-card overflow-hidden py-0">
                      <CardContent className="p-4">
                        <Skeleton className="h-[220px] w-full rounded-lg" />
                      </CardContent>
                    </Card>
                  }
                >
                  <WorldMapCard
                    {...(nodesProp ? { nodes: nodesProp } : {})}
                    compact
                    onSelectNode={onSelectNode}
                    highlightedNodeId={hoveredNodeId}
                    flyToNodeId={flyToNodeId}
                    onHoverClusterNodes={handleHoverClusterNodes}
                    headerAction={expandMapHeaderAction}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}

          {recentAlertsSlot}
        </div>
      </div>
    </>
  );
});

interface OverviewBillingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  staticBilling: StaticBillingSummary;
  pricedOrExpiringNodes: NodeItem[];
  nodesProp?: NodeItem[];
  isSmUp: boolean;
  onSelectNode: (id: string) => void;
  onRenewNode?: (node: NodeItem) => Promise<void>;
}

const OverviewBillingDialog = memo(function OverviewBillingDialog({
  open,
  onOpenChange,
  staticBilling,
  pricedOrExpiringNodes,
  nodesProp,
  isSmUp,
  onSelectNode,
  onRenewNode,
}: OverviewBillingDialogProps) {
  const { t, locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const trafficWarnings = useOverviewTrafficWarnings(nodesProp);
  const billingSummary = useMemo(
    () => ({ ...staticBilling, trafficWarnings }),
    [staticBilling, trafficWarnings],
  );

  const handleRenew = async (node: NodeItem) => {
    if (!onRenewNode || renewingId) return;
    setRenewingId(node.id);
    try {
      await onRenewNode(node);
    } finally {
      setRenewingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Coins className="size-4 text-primary" />
              <span>
                {isEn ? "Assets, Renewals & Traffic Exhaustion" : "资产价值、到期与流量耗尽明细"}
              </span>
            </DialogTitle>
            <DialogDescription className="font-mono-num text-xs">
              {billingSummary.pricedNodeCount > 0
                ? isEn
                  ? `${billingSummary.pricedNodeCount} billed nodes · Est. ¥${billingSummary.monthlyCnyTotal.toFixed(2)}/mo · Est. ¥${billingSummary.yearlyCnyTotal.toFixed(0)}/yr`
                  : `已配置计费 ${billingSummary.pricedNodeCount} 台 · 月均估算 ¥${billingSummary.monthlyCnyTotal.toFixed(2)} · 年均估算 ¥${billingSummary.yearlyCnyTotal.toFixed(0)}`
                : isEn
                  ? "No node billing configured yet. Set pricing and expiry in node settings."
                  : "暂未配置节点计费信息，可在节点编辑中设置价格与到期时间"}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[65vh] space-y-4 overflow-y-auto beacon-scroll px-5 py-3 text-xs">
            {billingSummary.byCurrency.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">
                  {isEn ? "Monthly by currency:" : "分币种月均："}
                </span>
                {billingSummary.byCurrency.map((item) => (
                  <span
                    key={item.currency}
                    className="whitespace-nowrap rounded-full border border-border bg-surface px-2.5 py-0.5 font-mono-num text-foreground"
                  >
                    {currencySymbol(item.currency)}
                    {item.monthly.toFixed(2)}
                    {isEn ? "/mo" : "/月"}
                  </span>
                ))}
              </div>
            )}

            {/* 即将到期 / 已过期 */}
            {billingSummary.expiringSoon.length > 0 && (
              <div className="space-y-2 rounded-xl border border-border bg-surface/50 p-3">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <CalendarClock className="size-3.5 text-warning" />
                  <span>
                    {isEn
                      ? `Expiring within 30d / Expired (${billingSummary.expiringSoon.length})`
                      : `30 天内到期 / 已过期 (${billingSummary.expiringSoon.length})`}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {billingSummary.expiringSoon.map(({ node, expired }) => {
                    const exp = formatExpiry(node.expired_at, locale);
                    const canRenew = Boolean(onRenewNode) && (node.billing_cycle ?? 30) > 0;
                    return (
                      <div
                        key={node.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onSelectNode(node.id);
                          }}
                          className="min-w-0 flex-1 text-left hover:text-primary"
                        >
                          <div
                            className="truncate font-medium text-foreground"
                            lang={getInlineLang(node.name, documentLang)}
                          >
                            {node.name}
                          </div>
                          <div
                            className={`mt-0.5 font-mono-num text-[11px] ${
                              expired ? "text-error" : "text-warning"
                            }`}
                          >
                            {exp.dateStr} · {exp.label}
                          </div>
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
                            {isEn ? "Renewed" : "已续期"}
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
                  <span>
                    {isEn
                      ? `Traffic Exhaustion Warnings (${billingSummary.trafficWarnings.length})`
                      : `流量耗尽预警 (${billingSummary.trafficWarnings.length})`}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {billingSummary.trafficWarnings.map(({ node, forecast }) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onSelectNode(node.id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left transition-colors hover:border-primary/40"
                    >
                      <div className="min-w-0 truncate">
                        <span
                          className="font-medium text-foreground"
                          lang={getInlineLang(node.name, documentLang)}
                        >
                          {node.name}
                        </span>
                        <span className="ml-2 font-mono-num text-muted-foreground">
                          {isEn
                            ? `Avg ${formatBytes(forecast.dailyAvgBytes)}/d`
                            : `日均 ${formatBytes(forecast.dailyAvgBytes)}/天`}
                        </span>
                      </div>
                      <div className="shrink-0 whitespace-nowrap font-mono-num">
                        {forecast.daysUntilExhausted === 0 ? (
                          <span className="font-semibold text-error">
                            {isEn ? "Exhausted" : "已用尽"}
                          </span>
                        ) : forecast.daysUntilExhausted > 0 ? (
                          <span className="font-semibold text-warning">
                            {isEn
                              ? `~${forecast.daysUntilExhausted}d left (${forecast.projectedPct}%)`
                              : `约 ${forecast.daysUntilExhausted} 天耗尽 (${forecast.projectedPct}%)`}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            {isEn
                              ? `Est. ${forecast.projectedPct}%`
                              : `预计 ${forecast.projectedPct}%`}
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
                {isEn
                  ? `Per-Node Assets & Renewals (${pricedOrExpiringNodes.length})`
                  : `单机资产与续费明细 (${pricedOrExpiringNodes.length})`}
              </div>
              {pricedOrExpiringNodes.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface/40 px-4 py-6 text-center text-muted-foreground">
                  {isEn
                    ? "No nodes with pricing or expiry configured"
                    : "暂无已录入价格或到期时间的节点"}
                </div>
              ) : !isSmUp ? (
                /* Mobile stacked asset rows (zero horizontal overflow) */
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {pricedOrExpiringNodes.map((n) => {
                    const priceText = formatPrice(n.price, n.currency, n.billing_cycle, locale);
                    const exp = formatExpiry(n.expired_at, locale);
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          onSelectNode(n.id);
                        }}
                        className="flex w-full items-center justify-between gap-2 bg-card px-3 py-2.5 text-left transition-colors hover:bg-surface/60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-foreground">
                            <span lang={getInlineLang(n.name, documentLang)}>{n.name}</span>
                            {n.region ? (
                              <span
                                className="ml-1 text-muted-foreground"
                                lang={getInlineLang(n.region, documentLang)}
                              >
                                ({n.region})
                              </span>
                            ) : null}
                          </div>
                          <div
                            className={`mt-0.5 font-mono-num text-[11px] ${
                              exp.urgent ? "text-warning" : "text-muted-foreground"
                            }`}
                          >
                            {exp.dateStr
                              ? `${exp.dateStr} · ${exp.label}`
                              : isEn
                                ? "No expiry"
                                : "未设到期"}
                          </div>
                        </div>
                        <div className="shrink-0 text-right font-mono-num">
                          <div className="font-medium text-foreground">{priceText || "--"}</div>
                          {n.auto_renew ? (
                            <div className="text-[10px] text-muted-foreground">
                              {isEn ? "Auto-renew" : "自动续费"}
                            </div>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                /* Desktop asset table */
                <div className="overflow-x-auto rounded-xl border border-border">
                  <Table>
                    <TableCaption className="sr-only">
                      {isEn ? "Node billing and expiry asset details" : "节点计费与到期资产明细"}
                    </TableCaption>
                    <TableHeader>
                      <TableRow className="bg-surface/60 hover:bg-surface/60">
                        <TableHead className="whitespace-nowrap pl-3 text-xs">
                          {t("overview.col.node")}
                        </TableHead>
                        <TableHead className="whitespace-nowrap text-xs">
                          {isEn ? "Billing" : "计费金额"}
                        </TableHead>
                        <TableHead className="whitespace-nowrap pr-3 text-right text-xs">
                          {isEn ? "Expiry" : "到期时间"}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pricedOrExpiringNodes.map((n) => {
                        const priceText = formatPrice(n.price, n.currency, n.billing_cycle, locale);
                        const exp = formatExpiry(n.expired_at, locale);
                        return (
                          <TableRow
                            key={n.id}
                            onClick={(e) => {
                              if (isInteractiveTarget(e.target, e.currentTarget)) return;
                              onOpenChange(false);
                              onSelectNode(n.id);
                            }}
                            className="cursor-pointer hover:bg-surface/60"
                          >
                            <TableCell className="py-2 pl-3 font-medium">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenChange(false);
                                  onSelectNode(n.id);
                                }}
                                className="inline-flex min-h-6 min-w-6 max-w-full cursor-pointer items-center rounded-sm text-left font-medium text-foreground outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
                              >
                                <span
                                  className="truncate"
                                  lang={getInlineLang(n.name, documentLang)}
                                >
                                  {n.name}
                                </span>
                                {n.region ? (
                                  <span
                                    className="ml-1.5 shrink-0 text-muted-foreground"
                                    lang={getInlineLang(n.region, documentLang)}
                                  >
                                    ({n.region})
                                  </span>
                                ) : null}
                              </button>
                            </TableCell>
                            <TableCell className="whitespace-nowrap py-2 font-mono-num">
                              {priceText || "--"}
                              {n.auto_renew ? (
                                <span className="ml-1.5 rounded-full bg-surface px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {isEn ? "Auto-renew" : "自动续费"}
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
              onClick={() => onOpenChange(false)}
            >
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
});

export function OverviewView({
  active,
  nodes: nodesProp,
  searchFilteredNodes: searchFilteredNodesProp,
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
  const storeNodesMeta = useNodesMeta();
  const metaVersion = useTelemetryMetaVersion();
  const nodesMeta: readonly Pick<NodeMetaItem, "id" | "name" | "status">[] =
    nodesProp ?? storeNodesMeta;
  const { t, locale } = useI18n();
  const isEn = locale === "en-US";
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);
  const isSmUp = useMediaQuery(MEDIA_QUERY_SM);
  const prefersReducedMotion = useReducedMotion();
  const [histByNode, setHistByNode] = useState<Record<string, HistSummary>>({});
  const [loadingHist, setLoadingHist] = useState(false);
  const [billingDialogOpen, setBillingDialogOpen] = useState(false);

  const handleOpenAlerting = useCallback(() => {
    onNavigateDomain("alerting");
  }, [onNavigateDomain]);

  const handleOpenFleet = useCallback(() => {
    onNavigateDomain("fleet");
  }, [onNavigateDomain]);

  const handleOpenBilling = useCallback(() => {
    setBillingDialogOpen(true);
  }, []);

  const nodeIdsKey = useMemo(() => computeNodeIdsKey(nodesMeta), [nodesMeta]);

  useEffect(() => {
    if (!active || timeWindow === "Live" || !nodeIdsKey) {
      setLoadingHist(false);
      return;
    }

    return startHistoricalSummarySync({
      nodeIdsKey,
      timeWindow,
      fetchSummary: fetchNodesMetricsSummary,
      onData: setHistByNode,
      onLoadingChange: setLoadingHist,
    });
  }, [active, timeWindow, nodeIdsKey]);

  const statusMetrics = useMemo(() => {
    let onlineCount = 0;
    let offlineCount = 0;

    for (const n of nodesMeta) {
      if (n.status === "online" || n.status === "muted" || n.status === "grace") {
        onlineCount++;
      } else {
        offlineCount++;
      }
    }

    const firingCount = events.filter((e) => e.status === "firing").length;
    return {
      onlineCount,
      offlineCount,
      totalNodes: nodesMeta.length,
      firingCount,
    };
  }, [nodesMeta, events]);

  // Static billing reacts only to structural/metadata changes (never 2s live telemetry ticks)
  const nodes = useMemo(
    () => nodesProp ?? getTelemetryNodes(),
    [nodesProp, metaVersion],
  );
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const utcDay = Math.floor(Date.now() / 86_400_000);

  const staticBillingKey = useMemo(() => computeStaticBillingKey(nodes), [nodes]);
  const staticBilling = useMemo(
    () => computeStaticBillingSummary(nodesRef.current),
    [staticBillingKey, utcDay],
  );
  const pricedOrExpiringNodes = useMemo(
    () => nodesRef.current.filter((n) => (n.price ?? 0) > 0 || (n.expired_at ?? 0) > 0),
    [staticBillingKey],
  );
  const recentEvents = useMemo(() => events.slice(0, 30), [events]);

  const onlineKpiSlot = useMemo(
    () => (
      <OverviewOnlineKpiCard
        onlineCount={statusMetrics.onlineCount}
        totalNodes={statusMetrics.totalNodes}
        offlineCount={statusMetrics.offlineCount}
        firingCount={statusMetrics.firingCount}
        onOpenAlerting={handleOpenAlerting}
      />
    ),
    [
      statusMetrics.onlineCount,
      statusMetrics.totalNodes,
      statusMetrics.offlineCount,
      statusMetrics.firingCount,
      handleOpenAlerting,
    ],
  );

  const billingKpiSlot = useMemo(
    () => (
      <OverviewBillingKpiSection
        nodesProp={nodesProp}
        pricedNodeCount={staticBilling.pricedNodeCount}
        monthlyCnyTotal={staticBilling.monthlyCnyTotal}
        yearlyCnyTotal={staticBilling.yearlyCnyTotal}
        expiringSoonCount={staticBilling.expiringSoon.length}
        onOpenBilling={handleOpenBilling}
      />
    ),
    [
      nodesProp,
      staticBilling.pricedNodeCount,
      staticBilling.monthlyCnyTotal,
      staticBilling.yearlyCnyTotal,
      staticBilling.expiringSoon.length,
      handleOpenBilling,
    ],
  );

  const expiringPillSlot = useMemo(
    () =>
      staticBilling.expiringSoon.length > 0 ? (
        <button
          type="button"
          onClick={handleOpenBilling}
          className="inline-flex items-center gap-1.5 rounded-full border border-warning/35 bg-warning/10 px-3 py-1 font-medium text-warning transition-colors hover:bg-warning/15"
        >
          <CalendarClock className="size-3.5 shrink-0" />
          <span>
            {isEn
              ? `${staticBilling.expiringSoon.length} due: ${staticBilling.expiringSoon
                  .slice(0, 2)
                  .map((x) => x.node.name)
                  .join(", ")}${staticBilling.expiringSoon.length > 2 ? " …" : ""}`
              : `${staticBilling.expiringSoon.length} 台临期：${staticBilling.expiringSoon
                  .slice(0, 2)
                  .map((x) => x.node.name)
                  .join("、")}${staticBilling.expiringSoon.length > 2 ? " 等" : ""}`}
          </span>
        </button>
      ) : null,
    [staticBilling.expiringSoon, handleOpenBilling, isEn],
  );

  const trafficWarningPillSlot = useMemo(
    () => (
      <OverviewTrafficWarningPill
        nodesProp={nodesProp}
        onOpenBilling={handleOpenBilling}
      />
    ),
    [nodesProp, handleOpenBilling],
  );

  const recentAlertsSlot = useMemo(
    () => (
      <OverviewRecentAlertsCard
        recentEvents={recentEvents}
        onSelectNode={onSelectNode}
        onOpenAlerting={handleOpenAlerting}
      />
    ),
    [recentEvents, onSelectNode, handleOpenAlerting],
  );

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
              : isEn
                ? `Window average · Last ${timeWindow}`
                : `窗口均值统计 · 过去 ${timeWindow}`}
          </p>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            wrap
            value={timeWindow}
            onValueChange={(v) => {
              if (v) onTimeWindowChange(v as OverviewTimeWindow);
            }}
            className="flex max-w-full flex-wrap items-center gap-0.5 rounded-2xl border border-border bg-card p-0.5 sm:rounded-full"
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
              <span>{isEn ? "Sampling" : "采样中"}</span>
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

      {/* Live-Isolated KPI Grid & Capsule Bar */}
      <OverviewLiveMetricsSection
        nodesProp={nodesProp}
        timeWindow={timeWindow}
        histByNode={histByNode}
        onlineCount={statusMetrics.onlineCount}
        probeCount={probes.length}
        prefersReducedMotion={prefersReducedMotion}
        onlineKpiSlot={onlineKpiSlot}
        billingKpiSlot={billingKpiSlot}
        expiringPillSlot={expiringPillSlot}
        trafficWarningPillSlot={trafficWarningPillSlot}
        onNavigateFleet={handleOpenFleet}
      />

      {/* Hover-Isolated World Map + Snapshot Bento Section */}
      <OverviewTopologyBento
        nodes={nodesProp}
        searchFilteredNodes={searchFilteredNodesProp}
        searchQuery={searchQuery}
        serverVersion={serverVersion}
        isDesktop={isDesktop}
        onClearSearch={onClearSearch}
        onSelectNode={onSelectNode}
        onNavigateFleet={handleOpenFleet}
        recentAlertsSlot={recentAlertsSlot}
      />

      {/* Billing & Renewal Detail Modal (mounted only while open) */}
      {billingDialogOpen ? (
        <OverviewBillingDialog
          open={billingDialogOpen}
          onOpenChange={setBillingDialogOpen}
          staticBilling={staticBilling}
          pricedOrExpiringNodes={pricedOrExpiringNodes}
          nodesProp={nodesProp}
          isSmUp={isSmUp}
          onSelectNode={onSelectNode}
          onRenewNode={onRenewNode}
        />
      ) : null}
    </div>
  );
}

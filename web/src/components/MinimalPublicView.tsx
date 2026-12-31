import { Fragment, memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cable,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Globe,
  HardDrive,
  Layers,
  LayoutDashboard,
  MemoryStick,
  Microchip,
  Moon,
  Network,
  Pause,
  Play,
  Server,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { getInlineLang } from "@/components/ui/lang-region";
import { PageShell } from "@/components/ui/page-shell";
import { Progress } from "@/components/ui/progress";
import StaticStatusMark, {
  type MonitoringStatusMarkStatus,
} from "@/components/ui/react-bits/StaticStatusMark";
import {
  SortableTableHead,
  Table,
  TableBody,
  TableCaption,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isInteractiveTarget } from "@/lib/utils";
import { fetchIncidents, fetchNodesUptime } from "../api/client";
import { isSafeLogoUrl, usePublicBranding } from "../hooks/usePublicBranding";
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import { useI18n } from "../i18n";
import {
  useNodeGroupsAndTags,
  useNodes,
  useNodesMeta,
  type NodeMetaItem,
} from "../stores/telemetryStore";
import type {
  AlertEvent,
  IncidentItem,
  NodeItem,
  NodeUptimeSummary,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import {
  COLOR_PALETTES,
  getColorPaletteLabels,
  isValidColorPalette,
  type ColorPaletteId,
} from "../utils/colorPalette";
import {
  formatBandwidth,
  formatBytes,
  formatDateTime,
  formatUptime,
  trafficTypeLabel,
} from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";
import { BecaMascot } from "./BecaMascot";
import { summarizeNodeGPUs } from "./NodeGpuCard";
import { PaletteSwitcher } from "./PaletteSwitcher";
import { PublicBackgroundLayer } from "./PublicBackgroundLayer";
import { RegionFlag } from "./RegionFlag";
import {
  PublicFilterBar,
  type PublicDensityMode,
  type PublicSortMode,
} from "./PublicFilterBar";
import {
  PublicAnnouncementBanner,
  PublicUptimeBar,
} from "./PublicUptimeBar";

interface MinimalPublicViewProps {
  site: SiteSettings;
  themes?: ThemeInfo[];
  nodes?: NodeItem[];
  events: AlertEvent[];
  uptimeMap?: Record<string, NodeUptimeSummary>;
  incidents?: IncidentItem[];
  dark: boolean;
  designPref?: DesignPreference;
  resolvedDesign?: DesignSystem;
  browserLabel?: string;
  onCycleDesignPref?: () => void;
  colorPalette?: ColorPaletteId;
  onSelectColorPalette?: (next: ColorPaletteId) => void;
  onOpenThemeStudio?: () => void;
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onToggleDark: () => void;
  livePaused?: boolean;
  onToggleLivePaused?: () => void;
  onSwitchViewMode?: (mode: string) => void;
  onSelectNode: (id: string) => void;
  onOpenConsole?: () => void;
  topBanner?: ReactNode;
  topBannerLabel?: string;
}

interface MinimalPublicNodeCardProps {
  node: NodeItem;
  uptime?: NodeUptimeSummary;
  maskConns?: boolean;
  compact?: boolean;
  idx: number;
  onSelectNode: (id: string) => void;
  t: (key: string) => string;
}

const MinimalPublicNodeCard = memo(function MinimalPublicNodeCard({
  node: n,
  uptime,
  maskConns = false,
  compact = false,
  idx,
  onSelectNode,
  t,
}: MinimalPublicNodeCardProps) {
  const { locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const ramPct =
    n.mem_total > 0 ? Math.min(100, (n.live.ram_used / n.mem_total) * 100) : 0;
  const diskPct =
    n.disk_total > 0 ? Math.min(100, (n.live.disk_used / n.disk_total) * 100) : 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const unlimited = n.traffic_limit <= 0;
  const gpu = summarizeNodeGPUs(n.live.gpus);

  const statusColor =
    n.status === "online"
      ? "bg-success text-success"
      : n.status === "grace"
        ? "bg-warning text-warning"
        : n.status === "muted"
          ? "bg-muted-foreground text-muted-foreground"
          : "bg-error text-error";
  const statusLabel =
    n.status === "online"
      ? t("public.status.online")
      : n.status === "grace"
        ? t("public.status.grace")
        : n.status === "muted"
          ? t("public.status.muted")
          : t("public.status.offline");

  const showConns =
    !maskConns &&
    n.status !== "offline" &&
    (n.live.net_conns != null ||
      (n.live.tcp_conns ?? 0) > 0 ||
      (n.live.udp_conns ?? 0) > 0);
  const ctMax = n.live.net_conns?.conntrack_max ?? 0;
  const ctUsed = n.live.net_conns?.conntrack_used ?? 0;
  const ctPct = ctMax > 0 ? Math.round((ctUsed / ctMax) * 100) : 0;

  const hasUptimeDays = Boolean(uptime && uptime.days && uptime.days.length > 0);
  const animateEntrance = idx < 12;

  return (
    <Card
      onClick={(e) => {
        if (isInteractiveTarget(e.target, e.currentTarget)) return;
        onSelectNode(n.id);
      }}
      className={`m3-outlined-card cursor-pointer gap-0 py-0 transition-colors duration-150 hover:border-primary/45${
        animateEntrance ? " animate-beacon-enter" : ""
      }`}
      style={
        animateEntrance
          ? { animationDelay: `${Math.min(idx * 30, 240)}ms` }
          : undefined
      }
    >
        <div
          className={`w-full rounded-xl text-left ${
            compact ? "space-y-2 p-3" : "space-y-2.5 p-3.5 sm:p-4"
          }${hasUptimeDays ? (compact ? " pb-2" : " pb-2.5") : ""}`}
        >
          {/* Compact Editorial Header */}
          <div className={`flex flex-wrap items-center justify-between gap-2 border-b border-border/80 ${compact ? "pb-2" : "pb-2.5"}`}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectNode(n.id);
                }}
                className="inline-flex min-h-6 min-w-6 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span aria-hidden="true" className="inline-flex shrink-0">
                  <RegionFlag region={n.region} size="sm" />
                </span>
                <span className={`truncate font-semibold leading-tight text-foreground ${compact ? "text-sm" : "text-base"}`}>
                  {n.name}
                </span>
              </button>
              <Badge
                variant="outline"
                className="shrink-0 gap-1 whitespace-nowrap rounded-full border-border bg-surface/70 px-2 py-0 text-[11px] font-medium"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${statusColor}`} />
                <span>{statusLabel}</span>
              </Badge>
              {!compact && (
                <span
                  className="hidden truncate text-xs text-muted-foreground sm:inline"
                  lang={getInlineLang(`${n.region ?? ""} ${n.group ?? ""} ${n.isp ?? ""}`, documentLang)}
                >
                  {n.region || (isEn ? "Unknown region" : "未知地域")}
                  {n.group ? ` · ${n.group}` : ""}
                  {formatBandwidth(n.bandwidth_mbps) ? ` · ${formatBandwidth(n.bandwidth_mbps)}` : ""}
                  {n.isp ? ` · ${n.isp}` : n.asn ? ` · ${n.asn}` : ""}
                </span>
              )}
            </div>
            <span className="shrink-0 whitespace-nowrap font-mono-num text-xs text-muted-foreground">
              {compact
                ? formatUptime(n.live.uptime, locale)
                : `${t("public.uptime")} ${formatUptime(n.live.uptime, locale)}`}
            </span>
          </div>

          {/* Metrics Split (Single-Column in 3-col compact mode, Symmetric 50/50 in 2-col mode) */}
          <div className={compact ? "grid grid-cols-1 gap-2 py-0.5 font-mono-num" : "grid grid-cols-1 gap-3 py-0.5 font-mono-num sm:grid-cols-2 sm:gap-0"}>
            {/* Left Column: CPU → RAM → Disk (Single-Line Compact Meters) */}
            <div className={compact ? "flex min-w-0 flex-col justify-center space-y-1.5" : "flex min-w-0 flex-col justify-center space-y-2.5 sm:border-r sm:border-border/80 sm:pr-4"}>
              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-cpu">
                  <Cpu className="size-3.5 shrink-0" />
                  <span>{t("public.cpu")}</span>
                </span>
                <Progress
                  value={Math.min(100, n.live.cpu)}
                  variant="cpu"
                  aria-label={`${n.name} ${t("public.cpu")}`}
                  className="h-1.5 flex-1"
                />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {n.live.cpu.toFixed(0)}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-ram">
                  <MemoryStick className="size-3.5 shrink-0" />
                  <span>{t("public.ram")}</span>
                </span>
                <Progress
                  value={ramPct}
                  variant="ram"
                  aria-label={`${n.name} ${t("public.ram")}`}
                  className="h-1.5 flex-1"
                />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {ramPct.toFixed(0)}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-disk">
                  <HardDrive className="size-3.5 shrink-0" />
                  <span>{t("public.disk")}</span>
                </span>
                <Progress
                  value={diskPct}
                  variant="disk"
                  aria-label={`${n.name} ${t("public.disk")}`}
                  className="h-1.5 flex-1"
                />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {diskPct.toFixed(0)}%
                </span>
              </div>
            </div>

            {/* Right Column: Speed → Connections → Monthly Quota */}
            <div className={compact ? "flex min-w-0 flex-col justify-center space-y-1.5 border-t border-border/70 pt-2" : "flex min-w-0 flex-col justify-center space-y-2.5 border-t border-border/70 pt-2.5 sm:border-t-0 sm:pt-0 sm:pl-4"}>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="shrink-0 text-xs text-muted-foreground">
                  {isEn ? "Live Speed" : "实时速率"}
                </span>
                <span className="inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2.5 gap-y-0.5 text-sm font-semibold text-foreground">
                  <span className="inline-flex items-center gap-0.5">
                    <ArrowDown className="size-3.5 text-metric-net-in" />
                    <span>{formatBytes(n.live.net_in_bps, true)}</span>
                  </span>
                  <span className="inline-flex items-center gap-0.5">
                    <ArrowUp className="size-3.5 text-metric-net-out" />
                    <span>{formatBytes(n.live.net_out_bps, true)}</span>
                  </span>
                </span>
              </div>

              {showConns && (
                <div
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
                  title={
                    isEn
                      ? "Active network connections on this node (TCP ESTABLISHED / active UDP sessions)"
                      : "当前节点独立网络命名空间活跃连接数 (TCP ESTABLISHED / UDP 活跃会话)"
                  }
                >
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-metric-conns">
                    <Cable className="size-3.5 shrink-0" />
                    <span>{isEn ? "Active Conns" : "活跃连接"}</span>
                  </span>
                  <span className="inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-sm text-foreground">
                    <span>
                      TCP <strong>{n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0}</strong>
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span>
                      UDP <strong>{n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}</strong>
                    </span>
                    {ctMax > 0 && ctPct >= 80 && (
                      <span
                        title={
                          isEn
                            ? `Conntrack utilization ${ctPct}% (${ctUsed}/${ctMax})`
                            : `Conntrack 使用率 ${ctPct}% (${ctUsed}/${ctMax})`
                        }
                        className={`rounded px-1 py-0.5 text-[10px] font-semibold ${
                          ctPct >= 90 ? "bg-error/15 text-error" : "bg-warning/15 text-warning"
                        }`}
                      >
                        CT {ctPct}%
                      </span>
                    )}
                  </span>
                </div>
              )}

              {unlimited ? (
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-metric-traffic">
                    <Network className="size-3.5 shrink-0" />
                    <span>{t("public.monthlyTraffic")}</span>
                  </span>
                  <span className="min-w-0 whitespace-normal break-words text-sm font-medium text-foreground">
                    {formatBytes(periodUsed)} / {t("public.unlimited")}
                  </span>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                    <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-metric-traffic">
                      <Network className="size-3.5 shrink-0" />
                      <span>
                        {t("public.quota")} ({trafficTypeLabel(n.traffic_limit_type, locale)})
                      </span>
                    </span>
                    <span className="min-w-0 whitespace-normal break-words text-xs font-semibold text-foreground">
                      {formatBytes(n.quota_used)} / {formatBytes(n.traffic_limit)} ({n.quota_pct.toFixed(0)}%)
                    </span>
                  </div>
                  <Progress
                    value={Math.min(100, n.quota_pct)}
                    variant="traffic"
                    aria-label={`${n.name} ${t("public.quota")}`}
                    className="h-1.5"
                  />
                </div>
              )}
            </div>
          </div>

          {gpu && (
            <div className="flex items-center justify-between rounded-lg bg-surface/75 px-2.5 py-1 font-mono-num text-xs">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Microchip className="size-3 shrink-0 text-metric-ram" />
                <span>
                  GPU <strong className="text-foreground">{gpu.count}×</strong> ·{" "}
                  {isEn ? "VRAM" : "显存"} {gpu.vramPct}%
                </span>
              </span>
              <span className={gpu.maxTemp >= 80 ? "text-error" : gpu.maxTemp >= 65 ? "text-warning" : "text-success"}>
                {gpu.maxTemp.toFixed(0)}°C
              </span>
            </div>
          )}

        </div>

        {/* 30-Day Uptime Bar (interactive slider ignored by card click delegation via isInteractiveTarget) */}
        {hasUptimeDays && (
          <div className={compact ? "px-3 pb-3" : "px-3.5 pb-3.5 sm:px-4 sm:pb-4"}>
            <PublicUptimeBar uptime={uptime} />
          </div>
        )}
    </Card>
  );
});

const PUBLIC_DENSITY_KEY = "beacon_public_density";

function loadSavedPublicDensity(): PublicDensityMode {
  if (typeof window === "undefined") return "cards";
  try {
    const raw = window.localStorage.getItem(PUBLIC_DENSITY_KEY);
    if (raw === "compact-cards") return "compact-cards";
    if (raw === "table" || raw === "compact") return "table";
    return "cards";
  } catch {
    return "cards";
  }
}

interface MinimalPublicCompactListProps {
  nodes: NodeItem[];
  uptimeMap: Record<string, NodeUptimeSummary>;
  maskConns: boolean;
  sortBy: PublicSortMode;
  onSortChange: (sort: PublicSortMode) => void;
  onSelectNode: (id: string) => void;
  t: (key: string) => string;
}

export interface MinimalPublicCompactMobileRowProps {
  node: NodeItem;
  uptime?: NodeUptimeSummary;
  maskConns: boolean;
  onSelectNode: (id: string) => void;
}

function normalizePublicNodeStatus(
  status: NodeItem["status"],
): Extract<MonitoringStatusMarkStatus, "online" | "grace" | "muted" | "offline"> {
  if (status === "online" || status === "grace" || status === "muted") {
    return status;
  }
  return "offline";
}

function getPublicStatusBadgeClass(
  status: Extract<MonitoringStatusMarkStatus, "online" | "grace" | "muted" | "offline">,
): string {
  switch (status) {
    case "online":
      return "border-success/35 bg-success/10 text-success";
    case "grace":
      return "border-warning/40 bg-warning/10 text-warning";
    case "muted":
      return "border-border bg-surface/80 text-muted-foreground";
    case "offline":
      return "border-error/35 bg-error/10 text-error";
  }
}

export const MinimalPublicCompactMobileRow = memo(function MinimalPublicCompactMobileRow({
  node: n,
  uptime: up,
  maskConns,
  onSelectNode,
}: MinimalPublicCompactMobileRowProps) {
  const { locale, t } = useI18n();
  const ramPct =
    n.mem_total > 0 ? Math.min(100, (n.live.ram_used / n.mem_total) * 100) : 0;
  const diskPct =
    n.disk_total > 0 ? Math.min(100, (n.live.disk_used / n.disk_total) * 100) : 0;
  const nodeStatus = normalizePublicNodeStatus(n.status);
  const statusLabel = t(`public.status.${nodeStatus}`);
  const statusBadgeClass = getPublicStatusBadgeClass(nodeStatus);
  const upPct = up && up.uptime_30d > 0 ? `${up.uptime_30d.toFixed(1)}%` : null;
  const showConns =
    !maskConns &&
    n.status !== "offline" &&
    (n.live.net_conns != null ||
      (n.live.tcp_conns ?? 0) > 0 ||
      (n.live.udp_conns ?? 0) > 0);

  return (
    <button
      type="button"
      onClick={() => onSelectNode(n.id)}
      className="flex w-full flex-col gap-1.5 px-3.5 py-2.5 text-left transition-colors active:bg-surface/80"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <RegionFlag region={n.region} size="sm" />
          <span className="truncate text-sm font-semibold text-foreground">
            {n.name}
          </span>
          <Badge
            variant="outline"
            className={`shrink-0 gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none ${statusBadgeClass}`}
          >
            <StaticStatusMark
              status={nodeStatus}
              size={11}
              strokeWidth={2.2}
              color="currentColor"
              decorative={true}
            />
            <span>{statusLabel}</span>
          </Badge>
        </div>
        <span className="shrink-0 font-mono-num text-xs text-muted-foreground">
          {upPct ? (
            <span
              className={
                up!.uptime_30d >= 99
                  ? "text-success"
                  : up!.uptime_30d >= 95
                    ? "text-warning"
                    : "text-error"
              }
            >
              {upPct}
            </span>
          ) : (
            formatUptime(n.live.uptime, locale)
          )}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 font-mono-num text-[11px]">
        <div className="flex items-center gap-2.5">
          <span className="text-metric-cpu">
            CPU <strong className="text-foreground">{n.live.cpu.toFixed(0)}%</strong>
          </span>
          <span className="text-metric-ram">
            MEM <strong className="text-foreground">{ramPct.toFixed(0)}%</strong>
          </span>
          <span className="text-metric-disk">
            DSK <strong className="text-foreground">{diskPct.toFixed(0)}%</strong>
          </span>
        </div>
        <div className="flex items-center gap-2 text-foreground">
          <span className="inline-flex items-center gap-0.5">
            <ArrowDown className="size-3 text-metric-net-in" />
            <span>{formatBytes(n.live.net_in_bps, true)}</span>
          </span>
          <span className="inline-flex items-center gap-0.5">
            <ArrowUp className="size-3 text-metric-net-out" />
            <span>{formatBytes(n.live.net_out_bps, true)}</span>
          </span>
          {showConns && (
            <span className="text-metric-conns">
              {n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0}/
              {n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}
            </span>
          )}
        </div>
      </div>
    </button>
  );
});

export interface MinimalPublicCompactDesktopRowProps {
  node: NodeItem;
  uptime?: NodeUptimeSummary;
  maskConns: boolean;
  onSelectNode: (id: string) => void;
  cpuLabel: string;
  ramLabel: string;
  diskLabel: string;
}

export const MinimalPublicCompactDesktopRow = memo(function MinimalPublicCompactDesktopRow({
  node: n,
  uptime: up,
  maskConns,
  onSelectNode,
  cpuLabel,
  ramLabel,
  diskLabel,
}: MinimalPublicCompactDesktopRowProps) {
  const { t } = useI18n();
  const ramPct =
    n.mem_total > 0 ? Math.min(100, (n.live.ram_used / n.mem_total) * 100) : 0;
  const diskPct =
    n.disk_total > 0 ? Math.min(100, (n.live.disk_used / n.disk_total) * 100) : 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const unlimited = n.traffic_limit <= 0;
  const nodeStatus = normalizePublicNodeStatus(n.status);
  const statusLabel = t(`public.status.${nodeStatus}`);
  const statusBadgeClass = getPublicStatusBadgeClass(nodeStatus);
  const showConns =
    !maskConns &&
    n.status !== "offline" &&
    (n.live.net_conns != null ||
      (n.live.tcp_conns ?? 0) > 0 ||
      (n.live.udp_conns ?? 0) > 0);
  const ctMax = n.live.net_conns?.conntrack_max ?? 0;
  const ctUsed = n.live.net_conns?.conntrack_used ?? 0;
  const ctPct = ctMax > 0 ? Math.round((ctUsed / ctMax) * 100) : 0;

  return (
    <tr
      onClick={(e) => {
        if (isInteractiveTarget(e.target, e.currentTarget)) return;
        onSelectNode(n.id);
      }}
      className="cursor-pointer transition-colors hover:bg-surface/70"
    >
      <td className="py-2 pl-4 pr-3 font-sans">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectNode(n.id);
            }}
            className="inline-flex min-h-6 min-w-6 max-w-full cursor-pointer items-center gap-2 rounded-sm text-left outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <RegionFlag region={n.region} size="sm" />
            <span className="truncate text-sm font-semibold text-foreground">
              {n.name}
            </span>
          </button>
          {n.region && (
            <span className="hidden truncate text-[11px] text-muted-foreground xl:inline">
              {n.region}
            </span>
          )}
          <Badge
            variant="outline"
            className={`shrink-0 gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium leading-none ${statusBadgeClass}`}
          >
            <StaticStatusMark
              status={nodeStatus}
              size={12}
              strokeWidth={2.2}
              color="currentColor"
              decorative={true}
            />
            <span>{statusLabel}</span>
          </Badge>
        </div>
      </td>
      <td className="px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <Progress
            value={Math.min(100, n.live.cpu)}
            variant="cpu"
            aria-label={`${n.name} ${cpuLabel}`}
            className="h-1.5 flex-1"
          />
          <span className="w-8 text-right font-semibold text-foreground">
            {n.live.cpu.toFixed(0)}%
          </span>
        </div>
      </td>
      <td className="px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <Progress
            value={ramPct}
            variant="ram"
            aria-label={`${n.name} ${ramLabel}`}
            className="h-1.5 flex-1"
          />
          <span className="w-8 text-right font-semibold text-foreground">
            {ramPct.toFixed(0)}%
          </span>
        </div>
      </td>
      <td className="px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <Progress
            value={diskPct}
            variant="disk"
            aria-label={`${n.name} ${diskLabel}`}
            className="h-1.5 flex-1"
          />
          <span className="w-8 text-right font-semibold text-foreground">
            {diskPct.toFixed(0)}%
          </span>
        </div>
      </td>
      <td className="px-2.5 py-2 text-right whitespace-nowrap text-foreground">
        <span className="inline-flex items-center justify-end gap-2">
          <span className="inline-flex items-center gap-0.5">
            <ArrowDown className="size-3 text-metric-net-in" />
            <span>{formatBytes(n.live.net_in_bps, true)}</span>
          </span>
          <span className="inline-flex items-center gap-0.5">
            <ArrowUp className="size-3 text-metric-net-out" />
            <span>{formatBytes(n.live.net_out_bps, true)}</span>
          </span>
        </span>
      </td>
      {!maskConns && (
        <td className="px-2.5 py-2 text-right whitespace-nowrap text-foreground">
          {showConns ? (
            <span className="inline-flex items-center justify-end gap-1">
              <span>{n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0}</span>
              <span className="text-muted-foreground">/</span>
              <span>{n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}</span>
              {ctMax > 0 && ctPct >= 80 && (
                <span
                  className={`ml-0.5 rounded px-1 py-0.5 text-[10px] font-semibold ${
                    ctPct >= 90 ? "bg-error/15 text-error" : "bg-warning/15 text-warning"
                  }`}
                >
                  {ctPct}%
                </span>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">--</span>
          )}
        </td>
      )}
      <td className="px-2.5 py-2 text-right whitespace-nowrap">
        {unlimited ? (
          <span className="text-foreground">{formatBytes(periodUsed)}</span>
        ) : (
          <span className="inline-flex items-center justify-end gap-1.5">
            <span className="text-foreground">{formatBytes(n.quota_used)}</span>
            <span className="text-muted-foreground">/ {formatBytes(n.traffic_limit)}</span>
            <span className="text-[11px] font-semibold text-metric-traffic">
              ({n.quota_pct.toFixed(0)}%)
            </span>
          </span>
        )}
      </td>
      <td className="py-2 pl-2.5 pr-4 text-right whitespace-nowrap">
        {up && up.uptime_30d > 0 ? (
          <span
            className={`font-semibold ${
              up.uptime_30d >= 99
                ? "text-success"
                : up.uptime_30d >= 95
                  ? "text-warning"
                  : "text-error"
            }`}
          >
            {up.uptime_30d.toFixed(2)}%
          </span>
        ) : (
          <span className="text-muted-foreground">--</span>
        )}
      </td>
    </tr>
  );
});

const MinimalPublicCompactList = memo(function MinimalPublicCompactList({
  nodes,
  uptimeMap,
  maskConns,
  sortBy,
  onSortChange,
  onSelectNode,
  t,
}: MinimalPublicCompactListProps) {
  const { locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const ungroupedLabel = isEn ? "Ungrouped" : "未分组";
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const toggleColSort = (col: PublicSortMode) =>
    onSortChange(sortBy === col ? "default" : col);

  const groupedNodes = useMemo(() => {
    const map = new Map<string, NodeItem[]>();
    for (const n of nodes) {
      const key = n.group?.trim() || ungroupedLabel;
      const arr = map.get(key);
      if (arr) arr.push(n);
      else map.set(key, [n]);
    }
    return Array.from(map.entries()).map(([group, items]) => {
      const online = items.filter((n) => n.status !== "offline").length;
      return { group, items, online };
    });
  }, [nodes, ungroupedLabel]);

  const showGroupHeaders =
    groupedNodes.length > 1 || (groupedNodes.length === 1 && groupedNodes[0].group !== ungroupedLabel);
  const allCollapsed =
    groupedNodes.length > 0 && groupedNodes.every((g) => collapsedGroups[g.group]);

  const toggleGroup = (group: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }));

  const toggleAllGroups = () => {
    if (allCollapsed) {
      setCollapsedGroups({});
    } else {
      const next: Record<string, boolean> = {};
      for (const g of groupedNodes) next[g.group] = true;
      setCollapsedGroups(next);
    }
  };

  const colSpan = maskConns ? 7 : 8;
  const cpuLabel = t("public.cpu");
  const ramLabel = t("public.ram");
  const diskLabel = t("public.disk");

  return (
    <Card className="m3-outlined-card overflow-hidden py-0">
      {showGroupHeaders && groupedNodes.length > 1 && (
        <div className="flex items-center justify-between border-b border-border bg-surface/50 px-3.5 py-1.5 text-xs text-muted-foreground">
          <span>
            {isEn
              ? `${groupedNodes.length} groups · ${nodes.length} nodes`
              : `共 ${groupedNodes.length} 个分组 · ${nodes.length} 台节点`}
          </span>
          <button
            type="button"
            aria-expanded={!allCollapsed}
            onClick={toggleAllGroups}
            className="inline-flex min-h-6 min-w-6 items-center font-medium text-primary hover:underline"
          >
            {allCollapsed
              ? isEn ? "Expand All" : "全部展开"
              : isEn ? "Collapse All" : "全部折叠"}
          </button>
        </div>
      )}

      {!isDesktop ? (
        /* Mobile Ultra-Compact 2-Line List with Collapsible Groups */
        <div className="divide-y divide-border">
        {groupedNodes.map(({ group, items, online }) => {
          const collapsed = Boolean(collapsedGroups[group]);
          return (
            <Fragment key={group}>
              {showGroupHeaders && (
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => toggleGroup(group)}
                  className="flex w-full items-center justify-between bg-surface/65 px-3.5 py-2 text-left text-xs font-semibold text-foreground"
                >
                  <span className="flex items-center gap-1.5">
                    {collapsed ? (
                      <ChevronRight className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="size-3.5 text-muted-foreground" />
                    )}
                    <span lang={getInlineLang(group, documentLang)}>{group}</span>
                  </span>
                  <span className="font-mono-num text-[11px] font-normal text-muted-foreground">
                    {online}/{items.length} {t("public.online")}
                  </span>
                </button>
              )}
              {!collapsed &&
                items.map((n) => (
                  <MinimalPublicCompactMobileRow
                    key={n.id}
                    node={n}
                    uptime={uptimeMap[n.id]}
                    maskConns={maskConns}
                    onSelectNode={onSelectNode}
                  />
                ))}
            </Fragment>
          );
        })}
        </div>
      ) : (
        /* Desktop High-Density Terminal Table with Collapsible Groups */
        <Table
          containerClassName="beacon-scroll"
          className="border-collapse text-left text-xs"
        >
          <TableCaption className="sr-only">
            {t("public.tableCaption")}
          </TableCaption>
          <TableHeader className="[&_tr]:border-border">
            <TableRow className="border-b border-border bg-surface/80 text-[11px] font-medium text-muted-foreground hover:bg-surface/80">
              <TableHead className="h-auto py-2.5 pl-4 pr-3 text-muted-foreground">
                {t("public.table.node")}
              </TableHead>
              <SortableTableHead
                className="h-auto w-[96px] px-2.5 py-2.5 text-muted-foreground"
                sortDirection={sortBy === "cpu" ? "descending" : "none"}
                onSort={() => toggleColSort("cpu")}
                icon={<Cpu className="size-3" aria-hidden="true" />}
                buttonClassName={sortBy === "cpu" ? undefined : "text-metric-cpu"}
              >
                {t("public.cpu")}
              </SortableTableHead>
              <SortableTableHead
                className="h-auto w-[96px] px-2.5 py-2.5 text-muted-foreground"
                sortDirection={sortBy === "ram" ? "descending" : "none"}
                onSort={() => toggleColSort("ram")}
                icon={<MemoryStick className="size-3" aria-hidden="true" />}
                buttonClassName={sortBy === "ram" ? undefined : "text-metric-ram"}
              >
                {t("public.ram")}
              </SortableTableHead>
              <TableHead className="h-auto w-[96px] px-2.5 py-2.5 text-muted-foreground">
                <span className="inline-flex items-center gap-1 text-metric-disk">
                  <HardDrive className="size-3" aria-hidden="true" />
                  <span>{t("public.disk")}</span>
                </span>
              </TableHead>
              <TableHead className="h-auto px-2.5 py-2.5 text-right text-muted-foreground">
                {isEn ? "Live Speed" : "实时速率"}
              </TableHead>
              {!maskConns && (
                <SortableTableHead
                  className="h-auto px-2.5 py-2.5 text-muted-foreground"
                  align="right"
                  sortDirection={sortBy === "conns" ? "descending" : "none"}
                  onSort={() => toggleColSort("conns")}
                  icon={<Cable className="size-3" aria-hidden="true" />}
                  buttonClassName={sortBy === "conns" ? undefined : "text-metric-conns"}
                >
                  {isEn ? "Active Conns" : "活跃连接"}
                </SortableTableHead>
              )}
              <SortableTableHead
                className="h-auto px-2.5 py-2.5 text-muted-foreground"
                align="right"
                sortDirection={sortBy === "traffic" ? "descending" : "none"}
                onSort={() => toggleColSort("traffic")}
                icon={<Network className="size-3" aria-hidden="true" />}
                buttonClassName={sortBy === "traffic" ? undefined : "text-metric-traffic"}
              >
                {isEn ? "Monthly Quota" : "月度配额"}
              </SortableTableHead>
              <SortableTableHead
                className="h-auto py-2.5 pl-2.5 pr-4 text-muted-foreground"
                align="right"
                sortDirection={sortBy === "uptime" ? "descending" : "none"}
                onSort={() => toggleColSort("uptime")}
              >
                {isEn ? "30d Uptime" : "30日可用"}
              </SortableTableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-border/80 font-mono-num">
            {groupedNodes.map(({ group, items, online }) => {
              const collapsed = Boolean(collapsedGroups[group]);
              return (
                <Fragment key={group}>
                  {showGroupHeaders && (
                    <tr
                      onClick={(e) => {
                        if (isInteractiveTarget(e.target, e.currentTarget)) return;
                        toggleGroup(group);
                      }}
                      className="cursor-pointer bg-surface/60 transition-colors hover:bg-surface"
                    >
                      <td colSpan={colSpan} className="py-2 pl-4 pr-4 font-sans">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleGroup(group);
                            }}
                            className="inline-flex min-h-6 min-w-6 cursor-pointer items-center gap-1.5 rounded-sm text-left text-xs font-semibold text-foreground outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
                          >
                            {collapsed ? (
                              <ChevronRight className="size-3.5 text-muted-foreground" />
                            ) : (
                              <ChevronDown className="size-3.5 text-muted-foreground" />
                            )}
                            <span lang={getInlineLang(group, documentLang)}>{group}</span>
                          </button>
                          <span className="font-mono-num text-[11px] text-muted-foreground">
                            <strong className={online === items.length ? "text-success" : "text-warning"}>
                              {online}
                            </strong>
                            /{items.length} {t("public.online")}
                          </span>
                        </div>
                      </td>
                    </tr>
                  )}
                  {!collapsed &&
                    items.map((n) => (
                      <MinimalPublicCompactDesktopRow
                        key={n.id}
                        node={n}
                        uptime={uptimeMap[n.id]}
                        maskConns={maskConns}
                        onSelectNode={onSelectNode}
                        cpuLabel={cpuLabel}
                        ramLabel={ramLabel}
                        diskLabel={diskLabel}
                      />
                    ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Card>
  );
});

function matchesPublicNodeFilter(
  n: Pick<NodeMetaItem, "name" | "region" | "group" | "ipv4" | "tags">,
  selectedGroup: string,
  normalizedQuery: string,
): boolean {
  if (selectedGroup !== "__all__" && n.group !== selectedGroup) return false;
  if (!normalizedQuery) return true;
  return (
    n.name.toLowerCase().includes(normalizedQuery) ||
    n.region.toLowerCase().includes(normalizedQuery) ||
    n.group.toLowerCase().includes(normalizedQuery) ||
    (n.ipv4 ?? "").toLowerCase().includes(normalizedQuery) ||
    n.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery))
  );
}

interface MinimalPublicStatusSummaryBarProps {
  nodesProp?: NodeItem[];
  firingCount: number;
  description?: string;
  livePaused?: boolean;
  onToggleLivePaused?: () => void;
}

const MinimalPublicStatusSummaryBar = memo(function MinimalPublicStatusSummaryBar({
  nodesProp,
  firingCount,
  description,
  livePaused = false,
  onToggleLivePaused,
}: MinimalPublicStatusSummaryBarProps) {
  const storeNodes = useNodes();
  const nodes = nodesProp ?? storeNodes;
  const { locale, documentLang, t } = useI18n();
  const isEn = locale === "en-US";

  const summary = useMemo(() => {
    let online = 0;
    let offline = 0;
    let totalIn = 0;
    let totalOut = 0;
    let latestSeen = 0;

    for (const n of nodes) {
      if (n.last_seen_at > latestSeen) latestSeen = n.last_seen_at;
      if (n.status === "online" || n.status === "muted" || n.status === "grace") {
        online++;
      } else {
        offline++;
      }
      if (n.status !== "offline") {
        totalIn += n.live.net_in_bps;
        totalOut += n.live.net_out_bps;
      }
    }
    return { online, offline, totalIn, totalOut, latestSeen };
  }, [nodes]);

  const allHealthy = summary.offline === 0 && firingCount === 0;

  return (
    <section className="public-surface-bar flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-surface px-3 py-1 text-xs font-medium">
          {allHealthy ? (
            <>
              <span className="beacon-live-dot h-2 w-2 rounded-full bg-success text-success" />
              <span className="text-success">{t("public.allHealthy")}</span>
            </>
          ) : (
            <>
              <AlertTriangle className="h-3.5 w-3.5 text-warning" />
              <span className="text-warning">
                {summary.offline > 0
                  ? isEn
                    ? `${summary.offline} node${summary.offline > 1 ? "s" : ""} offline`
                    : `${summary.offline} 台节点离线`
                  : isEn
                    ? `${firingCount} active alert${firingCount > 1 ? "s" : ""}`
                    : `${firingCount} 项告警触发中`}
              </span>
            </>
          )}
        </div>
        {description && (
          <span
            className="whitespace-normal break-words text-xs text-muted-foreground"
            lang={getInlineLang(description, documentLang)}
          >
            {description}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs text-muted-foreground">
        <div className="whitespace-nowrap rounded-full border border-border bg-surface/60 px-3 py-1">
          {t("public.online")} <span className="font-semibold text-foreground">{summary.online}</span> /{" "}
          {nodes.length}
        </div>
        <div className="whitespace-nowrap rounded-full border border-border bg-surface/60 px-3 py-1">
          ↓ {formatBytes(summary.totalIn, true)} · ↑ {formatBytes(summary.totalOut, true)}
        </div>
        <div className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-surface/60 px-3 py-1">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>
            {livePaused
              ? t("topbar.live.paused")
              : `${t("public.sync")}: ${
                  summary.latestSeen > 0
                    ? formatDateTime(summary.latestSeen)
                    : t("public.waiting")
                }`}
          </span>
        </div>
        {onToggleLivePaused && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onToggleLivePaused}
            aria-pressed={livePaused}
            aria-label={livePaused ? t("topbar.live.resume") : t("topbar.live.pause")}
            title={livePaused ? t("topbar.live.resume") : t("topbar.live.pause")}
            data-live-pause-toggle=""
            className={`min-h-9 h-auto gap-1.5 whitespace-nowrap rounded-full px-3 py-1 font-sans text-xs sm:min-h-8 ${
              livePaused
                ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/15 hover:text-warning"
                : "border-border bg-surface/60 text-foreground hover:bg-surface"
            }`}
          >
            {livePaused ? (
              <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Pause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>
              {livePaused ? t("topbar.live.resumeShort") : t("topbar.live.pauseShort")}
            </span>
          </Button>
        )}
      </div>
    </section>
  );
});

interface MinimalPublicNodeListSectionProps {
  nodesProp?: NodeItem[];
  selectedGroup: string;
  searchQuery: string;
  sortBy: PublicSortMode;
  onSortChange: (sort: PublicSortMode) => void;
  density: PublicDensityMode;
  maskConns: boolean;
  uptimeMap: Record<string, NodeUptimeSummary>;
  onSelectNode: (id: string) => void;
}

const MinimalPublicNodeListSection = memo(function MinimalPublicNodeListSection({
  nodesProp,
  selectedGroup,
  searchQuery,
  sortBy,
  onSortChange,
  density,
  maskConns,
  uptimeMap,
  onSelectNode,
}: MinimalPublicNodeListSectionProps) {
  const storeNodes = useNodes();
  const nodes = nodesProp ?? storeNodes;
  const { t } = useI18n();

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = nodes.filter((n) => matchesPublicNodeFilter(n, selectedGroup, q));
    if (sortBy === "default") return list;
    return [...list].sort((a, b) => {
      if (sortBy === "cpu") {
        const ca = a.status === "offline" ? -1 : a.live.cpu;
        const cb = b.status === "offline" ? -1 : b.live.cpu;
        return cb - ca;
      }
      if (sortBy === "ram") {
        const ra = a.status === "offline" || a.mem_total <= 0 ? -1 : a.live.ram_used / a.mem_total;
        const rb = b.status === "offline" || b.mem_total <= 0 ? -1 : b.live.ram_used / b.mem_total;
        return rb - ra;
      }
      if (sortBy === "traffic") {
        const ta = a.traffic_limit > 0 ? a.quota_pct : -1;
        const tb = b.traffic_limit > 0 ? b.quota_pct : -1;
        if (tb !== ta) return tb - ta;
        return ((b.period_in ?? 0) + (b.period_out ?? 0)) - ((a.period_in ?? 0) + (a.period_out ?? 0));
      }
      if (sortBy === "conns" && !maskConns) {
        const ca =
          a.status === "offline"
            ? -1
            : (a.live.net_conns?.tcp_established ?? a.live.tcp_conns ?? 0) +
              (a.live.net_conns?.udp_active ?? a.live.udp_conns ?? 0);
        const cb =
          b.status === "offline"
            ? -1
            : (b.live.net_conns?.tcp_established ?? b.live.tcp_conns ?? 0) +
              (b.live.net_conns?.udp_active ?? b.live.udp_conns ?? 0);
        return cb - ca;
      }
      if (sortBy === "uptime") {
        const ua = uptimeMap[a.id]?.uptime_30d ?? -1;
        const ub = uptimeMap[b.id]?.uptime_30d ?? -1;
        return ub - ua;
      }
      return 0;
    });
  }, [nodes, selectedGroup, searchQuery, sortBy, maskConns, uptimeMap]);

  if (filteredNodes.length === 0) {
    return (
      <Card className="apple-card border-0">
        <CardContent className="p-0">
          <Empty className="py-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Server className="size-4" />
              </EmptyMedia>
              <EmptyTitle className="text-sm">{t("public.empty.noMatchTitle")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    );
  }

  if (density === "table") {
    return (
      <MinimalPublicCompactList
        nodes={filteredNodes}
        uptimeMap={uptimeMap}
        maskConns={maskConns}
        sortBy={sortBy}
        onSortChange={onSortChange}
        onSelectNode={onSelectNode}
        t={t}
      />
    );
  }

  return (
    <div
      className={
        density === "compact-cards"
          ? "grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3"
          : "grid grid-cols-1 gap-3.5 lg:grid-cols-2"
      }
    >
      {filteredNodes.map((n, idx) => (
        <MinimalPublicNodeCard
          key={n.id}
          node={n}
          uptime={uptimeMap[n.id]}
          maskConns={maskConns}
          compact={density === "compact-cards"}
          idx={idx}
          onSelectNode={onSelectNode}
          t={t}
        />
      ))}
    </div>
  );
});

export function MinimalPublicView({
  site,
  nodes: nodesProp,
  events,
  uptimeMap: preloadedUptimeMap,
  incidents: preloadedIncidents,
  dark,
  designPref = "auto",
  resolvedDesign = "material",
  browserLabel = "",
  onCycleDesignPref,
  colorPalette = "rainbow",
  onSelectColorPalette,
  onOpenThemeStudio,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onToggleDark,
  livePaused = false,
  onToggleLivePaused,
  onSelectNode,
  onOpenConsole,
  topBanner,
  topBannerLabel,
}: MinimalPublicViewProps) {
  const storeGroupsAndTags = useNodeGroupsAndTags();
  const storeNodesMeta = useNodesMeta();
  const nodesMeta: readonly Pick<
    NodeMetaItem,
    "id" | "name" | "group" | "tags" | "region" | "ipv4" | "status"
  >[] = nodesProp ?? storeNodesMeta;
  usePublicBranding(site);
  const { locale, documentLang, toggleLocale, t } = useI18n();
  const isEn = locale === "en-US";
  const [fallbackUptimeMap, setFallbackUptimeMap] = useState<Record<string, NodeUptimeSummary>>({});
  const [fallbackIncidents, setFallbackIncidents] = useState<IncidentItem[]>([]);
  const uptimeMap = preloadedUptimeMap ?? fallbackUptimeMap;
  const incidents = preloadedIncidents ?? fallbackIncidents;
  const hasPreloadedUptime = preloadedUptimeMap !== undefined;
  const hasPreloadedIncidents = preloadedIncidents !== undefined;
  const [sortBy, setSortBy] = useState<PublicSortMode>("default");
  const [density, setDensity] = useState<PublicDensityMode>(loadSavedPublicDensity);

  const handleDensityChange = useCallback((next: PublicDensityMode) => {
    setDensity(next);
    try {
      window.localStorage.setItem(PUBLIC_DENSITY_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (hasPreloadedUptime && hasPreloadedIncidents) return;
    const controller = new AbortController();
    if (!hasPreloadedUptime) {
      fetchNodesUptime(30, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && res) setFallbackUptimeMap(res);
        })
        .catch(() => {});
    }
    if (!hasPreloadedIncidents) {
      fetchIncidents(10, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && res) setFallbackIncidents(res);
        })
        .catch(() => {});
    }
    return () => {
      controller.abort();
    };
  }, [hasPreloadedUptime, hasPreloadedIncidents]);

  const propGroupsKey = useMemo(() => {
    if (!nodesProp) return "";
    const s = new Set<string>();
    for (const n of nodesProp) {
      if (n.group) s.add(n.group);
    }
    return Array.from(s).sort().join("\0");
  }, [nodesProp]);
  const propGroups = useMemo(
    () => (propGroupsKey ? propGroupsKey.split("\0") : []),
    [propGroupsKey],
  );
  const groups = nodesProp ? propGroups : storeGroupsAndTags.groups;

  const totalCount = nodesMeta.length;
  const filteredCount = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (selectedGroup === "__all__" && !q) return nodesMeta.length;
    let count = 0;
    for (const n of nodesMeta) {
      if (matchesPublicNodeFilter(n, selectedGroup, q)) count++;
    }
    return count;
  }, [nodesMeta, selectedGroup, searchQuery]);

  const firingCount = useMemo(() => {
    let count = 0;
    for (const e of events) {
      if (e.status === "firing") count++;
    }
    return count;
  }, [events]);

  const offlineCount = useMemo(() => {
    let offline = 0;
    for (const n of nodesMeta) {
      if (n.status !== "online" && n.status !== "muted" && n.status !== "grace") {
        offline++;
      }
    }
    return offline;
  }, [nodesMeta]);

  const allHealthy = offlineCount === 0 && firingCount === 0;
  const recentEvents = useMemo(() => events.slice(0, 6), [events]);
  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.status !== "resolved"),
    [incidents],
  );

  const isApple = resolvedDesign === "apple";
  const hasMediaBg = Boolean(site.bg_type && site.bg_type !== "none" && site.bg_url);

  return (
    <PageShell
      scrollChrome="public"
      className={`beacon-public-root relative min-h-dvh bg-background text-foreground ${hasMediaBg ? "has-media-bg" : ""}`}
      background={<PublicBackgroundLayer site={site} dark={dark} />}
      topBanner={topBanner}
      topBannerLabel={topBannerLabel}
      header={
        /* Top App Bar (M3 Sticky or Apple Floating Liquid Glass Pill) */
        <header
        className={
          isApple
            ? "sticky top-3 z-30 mx-auto max-w-7xl px-3 pt-3 sm:px-6"
            : "apple-glass sticky top-0 z-30 border-b border-border"
        }
      >
        <div
          className={
            isApple
              ? "apple-glass flex min-h-14 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-[28px] border border-white/65 px-3 py-2 dark:border-white/15 sm:gap-x-4 sm:px-5"
              : "mx-auto flex min-h-14 max-w-7xl flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 py-2 sm:gap-x-4 sm:px-6"
          }
        >
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            {site.logo_url && isSafeLogoUrl(site.logo_url) ? (
              <img
                src={site.logo_url}
                alt={site.site_name}
                className="h-7 w-7 shrink-0 rounded-lg object-cover"
              />
            ) : (
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                <BeaconLogo className="h-4 w-4" />
              </div>
            )}
            <h1 className="whitespace-normal break-words text-sm font-semibold text-foreground">
              {site.site_name || "Beacon Service Status"}
            </h1>
            <span
              className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none sm:hidden ${
                allHealthy
                  ? "border-success/35 bg-success/10 text-success"
                  : "border-warning/40 bg-warning/10 text-warning"
              }`}
              title={allHealthy ? t("public.allHealthy") : t("public.health.degraded")}
            >
              <StaticStatusMark
                status={allHealthy ? "online" : "warning"}
                size={12}
                strokeWidth={2.2}
                fontSize={11}
                color="currentColor"
                decorative={false}
                live={true}
                ariaLabel={allHealthy ? t("public.allHealthy") : t("public.health.degraded")}
                label={
                  <span aria-hidden="true">
                    {allHealthy ? t("public.health.ok") : t("public.health.alert")}
                  </span>
                }
              />
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Desktop inline appearance controls */}
            <div className="hidden items-center gap-2 sm:flex">
              {onSelectColorPalette && (
                <PaletteSwitcher
                  palette={colorPalette}
                  onSelectPalette={onSelectColorPalette}
                  onOpenThemeStudio={onOpenThemeStudio}
                />
              )}
              {onCycleDesignPref && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onCycleDesignPref}
                  className="h-8 gap-1.5 whitespace-nowrap rounded-full border-border bg-card px-3 text-xs"
                  title={
                    isEn
                      ? `Browser engine: ${browserLabel || "Auto"} · Click to cycle (Auto / Material 3 / LiquidGlass)`
                      : `浏览器内核: ${browserLabel || "自动"} · 点击切换（自动 / Material 3 极简 / LiquidGlass）`
                  }
                >
                  <Layers className="h-3.5 w-3.5 text-primary" />
                  <span>
                    {designPref === "auto"
                      ? `${isEn ? "Auto" : "自动"} · ${resolvedDesign === "apple" ? "LiquidGlass" : "Material 3"}`
                      : designPref === "apple"
                        ? "LiquidGlass"
                        : "Material 3"}
                  </span>
                </Button>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={toggleLocale}
                className="h-8 rounded-full border-border bg-card px-2.5 font-mono-num text-xs"
                title={locale === "zh-CN" ? "Switch to English" : "Switch to Simplified Chinese"}
              >
                {locale === "zh-CN" ? (
                  <>
                    <span lang="en-US">EN</span>
                    <span className="sr-only" lang="en-US"> — Switch to English</span>
                  </>
                ) : (
                  <>
                    <span lang="zh-CN">中</span>
                    <span className="sr-only"> — Switch to Chinese</span>
                  </>
                )}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={onToggleDark}
                className="h-8 w-8 rounded-full border-border bg-card"
                aria-label={dark ? t("public.theme.toLightAria") : t("public.theme.toDarkAria")}
              >
                {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </Button>
            </div>

            {/* Mobile consolidated appearance popover */}
            <div className="sm:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 rounded-full border-border bg-card"
                    title={isEn ? "Appearance & Language" : "外观与语言"}
                    aria-label={isEn ? "Appearance & Language" : "外观与语言"}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 text-xs">
                  <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                    {isEn ? "Appearance & Language" : "外观与语言"}
                  </DropdownMenuLabel>
                  {onSelectColorPalette && (
                    <>
                      <DropdownMenuRadioGroup
                        value={colorPalette}
                        onValueChange={(next) => {
                          if (isValidColorPalette(next)) {
                            onSelectColorPalette(next);
                          }
                        }}
                      >
                        {COLOR_PALETTES.map((p) => {
                          const active = p.id === colorPalette;
                          const labels = getColorPaletteLabels(p, locale);
                          return (
                            <DropdownMenuRadioItem
                              key={p.id}
                              value={p.id}
                              title={labels.name}
                              className={`cursor-pointer justify-between py-1.5 pr-2 pl-8 text-xs [&>span:first-child]:text-primary ${
                                active ? "bg-primary/10 font-medium text-primary" : ""
                              }`}
                            >
                              <span>{labels.shortName}</span>
                              <span
                                className="size-2.5 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                                style={{
                                  background: p.prismGradient || p.swatches[0],
                                }}
                                aria-hidden="true"
                              />
                            </DropdownMenuRadioItem>
                          );
                        })}
                      </DropdownMenuRadioGroup>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  {onOpenThemeStudio && (
                    <DropdownMenuItem onClick={onOpenThemeStudio}>
                      <Sparkles className="size-3.5 text-primary" />
                      <span>{t("sidebar.themeStudio")}</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={onToggleDark}>
                    {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                    <span>
                      {dark ? t("topbar.theme.switchToLight") : t("topbar.theme.switchToDark")}
                    </span>
                  </DropdownMenuItem>
                  {onCycleDesignPref && (
                    <DropdownMenuItem onClick={onCycleDesignPref}>
                      <Layers className="size-3.5 text-primary" />
                      <span>
                        {isEn ? "Style: " : "风格："}
                        {designPref === "auto"
                          ? `${isEn ? "Auto" : "自动"} (${resolvedDesign === "apple" ? "LiquidGlass" : "M3"})`
                          : designPref === "apple"
                            ? "LiquidGlass"
                            : "Material 3"}
                      </span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={toggleLocale}>
                    <Globe className="size-3.5" />
                    <span>
                      {locale === "zh-CN" ? (
                        <>
                          语言：简体中文 → <span lang="en-US">EN</span>
                        </>
                      ) : (
                        <>
                          Language: English → <span lang="zh-CN">中</span>
                        </>
                      )}
                    </span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {onOpenConsole && (
              <Button
                type="button"
                size="sm"
                onClick={onOpenConsole}
                className="h-8 gap-1.5 whitespace-nowrap rounded-full bg-primary px-3 text-xs font-medium text-on-primary hover:bg-primary-hover sm:px-3.5"
              >
                <LayoutDashboard className="h-3.5 w-3.5" />
                <span>{t("public.console")}</span>
              </Button>
            )}
          </div>
        </div>
      </header>
      }
      mainClassName="relative z-10 mx-auto max-w-7xl space-y-4 px-4 pt-5 pb-[calc(var(--beacon-scroll-bottom-offset,6rem)+1rem)] sm:px-6"
      afterMain={
        <BecaMascot site={site} dark={dark} nodes={nodesMeta} events={events} onSelectNode={onSelectNode} />
      }
    >
        <PublicAnnouncementBanner site={site} />
        {activeIncidents.length > 0 && (
          <section className="space-y-2">
            {activeIncidents.map((inc) => (
                <div
                  key={inc.id}
                  className={`rounded-xl border px-4 py-3 text-xs ${
                    inc.severity === "critical"
                      ? "border-error/40 bg-error/10 text-error"
                      : inc.severity === "warning"
                        ? "border-warning/40 bg-warning/10 text-warning"
                        : "border-primary/40 bg-primary/10 text-primary"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                    <span lang={getInlineLang(inc.title, documentLang)}>{inc.title}</span>
                    <span className="font-mono-num text-[11px] font-normal uppercase">
                      {inc.status} · {formatDateTime(inc.updated_at)}
                    </span>
                  </div>
                  {inc.body && (
                    <p
                      className="mt-1 whitespace-pre-wrap text-foreground/85"
                      lang={getInlineLang(inc.body, documentLang)}
                    >
                      {inc.body}
                    </p>
                  )}
                </div>
              ))}
          </section>
        )}
        {/* Compact Single-Row Status Summary Bar */}
        <MinimalPublicStatusSummaryBar
          nodesProp={nodesProp}
          firingCount={firingCount}
          description={site.description}
          livePaused={livePaused}
          onToggleLivePaused={onToggleLivePaused}
        />

        {/* Filter Bar */}
        <PublicFilterBar
          variant="minimal"
          groups={groups}
          selectedGroup={selectedGroup}
          onSelectGroup={onSelectGroup}
          searchQuery={searchQuery}
          onSearchChange={onSearchChange}
          totalCount={totalCount}
          filteredCount={filteredCount}
          sortBy={sortBy}
          onSortChange={setSortBy}
          showConnSort={!site.mask_conns_on_public}
          density={density}
          onDensityChange={handleDensityChange}
        />

        {/* Node List: 2-Col Cards / 3-Col Compact Cards / Grouped Collapsible Table */}
        <MinimalPublicNodeListSection
          nodesProp={nodesProp}
          selectedGroup={selectedGroup}
          searchQuery={searchQuery}
          sortBy={sortBy}
          onSortChange={setSortBy}
          density={density}
          maskConns={Boolean(site.mask_conns_on_public)}
          uptimeMap={uptimeMap}
          onSelectNode={onSelectNode}
        />

        {/* Recent Incidents Section */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">{t("public.recentEvents")}</h2>
          {recentEvents.length === 0 ? (
            <Card className="apple-card border-0">
              <CardContent className="flex items-center gap-2.5 px-4 py-4 text-xs text-muted-foreground">
                <CheckCircle2 className="h-4 w-4 text-success" />
                <span>{t("public.noEvents")}</span>
              </CardContent>
            </Card>
          ) : (
            <Card className="apple-card border-0">
              <CardContent className="divide-y divide-border p-0">
                {recentEvents.map((ev) => {
                  const firing = ev.status === "firing";
                  return (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            firing ? "bg-error" : "bg-success"
                          }`}
                        />
                        <span className="font-medium text-foreground">{ev.node_name}</span>
                        <span
                          className="text-muted-foreground"
                          lang={getInlineLang(ev.message, documentLang)}
                        >
                          {ev.message}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono-num text-muted-foreground">
                        <span className={firing ? "text-error" : "text-success"}>
                          {firing ? t("public.incident.firing") : t("public.incident.resolved")}
                        </span>
                        <span>·</span>
                        <span>{formatDateTime(ev.resolved_at || ev.started_at)}</span>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </section>
    </PageShell>
  );
}

import { memo, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cable,
  CheckCircle2,
  Clock,
  Cpu,
  HardDrive,
  Layers,
  LayoutDashboard,
  MemoryStick,
  Microchip,
  Moon,
  Network,
  Server,
  Sun,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BlurFade } from "@/components/ui/blur-fade";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { fetchIncidents, fetchNodesUptime } from "../api/client";
import { isSafeLogoUrl, usePublicBranding } from "../hooks/usePublicBranding";
import { useI18n } from "../i18n";
import type {
  AlertEvent,
  IncidentItem,
  NodeItem,
  NodeUptimeSummary,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import type { ColorPaletteId } from "../utils/colorPalette";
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
import { PublicFilterBar, type PublicSortMode } from "./PublicFilterBar";
import {
  PublicAnnouncementBanner,
  PublicUptimeBar,
} from "./PublicUptimeBar";

interface MinimalPublicViewProps {
  site: SiteSettings;
  themes?: ThemeInfo[];
  nodes: NodeItem[];
  events: AlertEvent[];
  dark: boolean;
  designPref?: DesignPreference;
  resolvedDesign?: DesignSystem;
  browserLabel?: string;
  onCycleDesignPref?: () => void;
  colorPalette?: ColorPaletteId;
  onSelectColorPalette?: (next: ColorPaletteId) => void;
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onToggleDark: () => void;
  onSwitchViewMode?: (mode: string) => void;
  onSelectNode: (id: string) => void;
  onOpenConsole?: () => void;
}

interface MinimalPublicNodeCardProps {
  node: NodeItem;
  uptime?: NodeUptimeSummary;
  maskConns?: boolean;
  idx: number;
  onSelectNode: (id: string) => void;
  t: (key: string) => string;
}

const MinimalPublicNodeCard = memo(function MinimalPublicNodeCard({
  node: n,
  uptime,
  maskConns = false,
  idx,
  onSelectNode,
  t,
}: MinimalPublicNodeCardProps) {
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

  return (
    <BlurFade delay={Math.min(idx * 0.03, 0.24)} duration={0.24}>
      <Card
        onClick={() => onSelectNode(n.id)}
        className="m3-outlined-card cursor-pointer py-0 transition-colors duration-150 hover:border-primary/45"
      >
        <CardContent className="space-y-2.5 p-3.5 sm:p-4">
          {/* Compact Editorial Header */}
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <RegionFlag region={n.region} size="sm" />
              <span className="truncate text-base font-semibold leading-tight text-foreground">
                {n.name}
              </span>
              <Badge
                variant="outline"
                className="shrink-0 gap-1 whitespace-nowrap rounded-full border-border bg-surface/70 px-2 py-0 text-[11px] font-medium"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${statusColor}`} />
                <span>{statusLabel}</span>
              </Badge>
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {n.region || "未知地域"}
                {n.group ? ` · ${n.group}` : ""}
                {formatBandwidth(n.bandwidth_mbps) ? ` · ${formatBandwidth(n.bandwidth_mbps)}` : ""}
                {n.isp ? ` · ${n.isp}` : n.asn ? ` · ${n.asn}` : ""}
              </span>
            </div>
            <span className="shrink-0 whitespace-nowrap font-mono-num text-xs text-muted-foreground">
              {t("public.uptime")} {formatUptime(n.live.uptime)}
            </span>
          </div>

          {/* Plan A: Symmetric 50/50 Two-Column Editorial Split */}
          <div className="grid grid-cols-1 gap-3 py-0.5 font-mono-num sm:grid-cols-2 sm:gap-0">
            {/* Left Column: CPU → RAM → Disk (Single-Line Compact Meters) */}
            <div className="flex flex-col justify-center space-y-2.5 sm:border-r sm:border-border/80 sm:pr-4">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-cpu">
                  <Cpu className="size-3.5 shrink-0" />
                  <span>{t("public.cpu")}</span>
                </span>
                <Progress value={Math.min(100, n.live.cpu)} variant="cpu" className="h-1.5 flex-1" />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {n.live.cpu.toFixed(0)}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-ram">
                  <MemoryStick className="size-3.5 shrink-0" />
                  <span>{t("public.ram")}</span>
                </span>
                <Progress value={ramPct} variant="ram" className="h-1.5 flex-1" />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {ramPct.toFixed(0)}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="inline-flex w-13 shrink-0 items-center gap-1.5 text-xs font-medium text-metric-disk">
                  <HardDrive className="size-3.5 shrink-0" />
                  <span>{t("public.disk")}</span>
                </span>
                <Progress value={diskPct} variant="disk" className="h-1.5 flex-1" />
                <span className="w-10 shrink-0 text-right text-sm font-semibold leading-none text-foreground">
                  {diskPct.toFixed(0)}%
                </span>
              </div>
            </div>

            {/* Right Column: Speed → Connections → Monthly Quota */}
            <div className="flex flex-col justify-center space-y-2.5 border-t border-border/70 pt-2.5 sm:border-t-0 sm:pt-0 sm:pl-4">
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-xs text-muted-foreground">实时速率</span>
                <span className="inline-flex items-center gap-2.5 text-sm font-semibold text-foreground">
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
                  className="flex items-center justify-between gap-2"
                  title="当前节点独立网络命名空间活跃连接数 (TCP ESTABLISHED / UDP 活跃会话)"
                >
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-metric-conns">
                    <Cable className="size-3.5 shrink-0" />
                    <span>活跃连接</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-sm text-foreground">
                    <span>
                      TCP <strong>{n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0}</strong>
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span>
                      UDP <strong>{n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}</strong>
                    </span>
                    {ctMax > 0 && ctPct >= 80 && (
                      <span
                        title={`Conntrack 使用率 ${ctPct}% (${ctUsed}/${ctMax})`}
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
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-metric-traffic">
                    <Network className="size-3.5 shrink-0" />
                    <span>{t("public.monthlyTraffic")}</span>
                  </span>
                  <span className="truncate text-sm font-medium text-foreground">
                    {formatBytes(periodUsed)} / {t("public.unlimited")}
                  </span>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-metric-traffic">
                      <Network className="size-3.5 shrink-0" />
                      <span>
                        {t("public.quota")} ({trafficTypeLabel(n.traffic_limit_type)})
                      </span>
                    </span>
                    <span className="truncate text-xs font-semibold text-foreground">
                      {formatBytes(n.quota_used)} / {formatBytes(n.traffic_limit)} ({n.quota_pct.toFixed(0)}%)
                    </span>
                  </div>
                  <Progress value={Math.min(100, n.quota_pct)} variant="traffic" className="h-1.5" />
                </div>
              )}
            </div>
          </div>

          {gpu && (
            <div className="flex items-center justify-between rounded-lg bg-surface/75 px-2.5 py-1 font-mono-num text-xs">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Microchip className="size-3 shrink-0 text-metric-ram" />
                <span>GPU <strong className="text-foreground">{gpu.count}×</strong> · 显存 {gpu.vramPct}%</span>
              </span>
              <span className={gpu.maxTemp >= 80 ? "text-error" : gpu.maxTemp >= 65 ? "text-warning" : "text-success"}>
                {gpu.maxTemp.toFixed(0)}°C
              </span>
            </div>
          )}

          {/* 30-Day Uptime Bar (Unchanged) */}
          <PublicUptimeBar uptime={uptime} />
        </CardContent>
      </Card>
    </BlurFade>
  );
});

export function MinimalPublicView({
  site,
  nodes,
  events,
  dark,
  designPref = "auto",
  resolvedDesign = "material",
  browserLabel = "",
  onCycleDesignPref,
  colorPalette = "swiss",
  onSelectColorPalette,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onToggleDark,
  onSelectNode,
  onOpenConsole,
}: MinimalPublicViewProps) {
  usePublicBranding(site);
  const { locale, toggleLocale, t } = useI18n();
  const [uptimeMap, setUptimeMap] = useState<Record<string, NodeUptimeSummary>>({});
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [sortBy, setSortBy] = useState<PublicSortMode>("default");

  useEffect(() => {
    let cancelled = false;
    fetchNodesUptime(30)
      .then((res) => {
        if (!cancelled && res) setUptimeMap(res);
      })
      .catch(() => {});
    fetchIncidents(10)
      .then((res) => {
        if (!cancelled && res) setIncidents(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const groupsKey = useMemo(() => {
    const s = new Set<string>();
    for (const n of nodes) {
      if (n.group) s.add(n.group);
    }
    return Array.from(s).sort().join("\0");
  }, [nodes]);
  const groups = useMemo(() => (groupsKey ? groupsKey.split("\0") : []), [groupsKey]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = nodes.filter((n) => {
      if (selectedGroup !== "__all__" && n.group !== selectedGroup) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q) ||
        n.group.toLowerCase().includes(q) ||
        (n.ipv4 ?? "").toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    if (sortBy === "conns" && !site.mask_conns_on_public) {
      return [...list].sort((a, b) => {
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
      });
    }
    return list;
  }, [nodes, selectedGroup, searchQuery, sortBy, site.mask_conns_on_public]);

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
    const firing = events.filter((e) => e.status === "firing").length;
    return { online, offline, totalIn, totalOut, latestSeen, firing };
  }, [nodes, events]);

  const allHealthy = summary.offline === 0 && summary.firing === 0;
  const recentEvents = useMemo(() => events.slice(0, 6), [events]);
  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.status !== "resolved"),
    [incidents],
  );

  const isApple = resolvedDesign === "apple";
  const hasMediaBg = Boolean(site.bg_type && site.bg_type !== "none" && site.bg_url);

  return (
    <div className={`beacon-public-root relative min-h-dvh bg-background text-foreground ${hasMediaBg ? "has-media-bg" : ""}`}>
      <PublicBackgroundLayer site={site} dark={dark} />
      {/* Top App Bar (M3 Sticky or Apple Floating Liquid Glass Pill) */}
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
              ? "apple-glass flex h-14 items-center justify-between gap-2 rounded-full border border-white/65 px-3.5 dark:border-white/15 sm:gap-4 sm:px-5"
              : "mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3.5 sm:gap-4 sm:px-6"
          }
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {site.logo_url && isSafeLogoUrl(site.logo_url) ? (
              <img
                src={site.logo_url}
                alt={site.site_name}
                className="h-7 w-7 rounded-lg object-cover"
              />
            ) : (
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                <BeaconLogo className="h-4 w-4" />
              </div>
            )}
            <span className="truncate text-sm font-semibold text-foreground">
              {site.site_name || "Beacon Service Status"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {onSelectColorPalette && (
              <PaletteSwitcher
                palette={colorPalette}
                onSelectPalette={onSelectColorPalette}
              />
            )}
            {onCycleDesignPref && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onCycleDesignPref}
                className="h-8 gap-1.5 whitespace-nowrap rounded-full border-border bg-card px-3 text-xs"
                title={`浏览器内核: ${browserLabel || "自动"} · 点击切换（自动 / Material 3 极简 / Apple 空间玻璃）`}
              >
                <Layers className="h-3.5 w-3.5 text-primary" />
                <span className="hidden sm:inline">
                  {designPref === "auto"
                    ? `自动 · ${resolvedDesign === "apple" ? "Apple 空间玻璃" : "Material 3"}`
                    : designPref === "apple"
                      ? "Apple 空间玻璃"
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
              title={locale === "zh-CN" ? "Switch to English" : "切换为简体中文"}
            >
              {locale === "zh-CN" ? "EN" : "中"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={onToggleDark}
              className="h-8 w-8 rounded-full border-border bg-card"
              aria-label="切换明暗主题"
            >
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>

            {onOpenConsole && (
              <Button
                type="button"
                size="sm"
                onClick={onOpenConsole}
                className="h-8 gap-1.5 whitespace-nowrap rounded-full bg-primary px-3.5 text-xs font-medium text-on-primary hover:bg-primary-hover"
              >
                <LayoutDashboard className="h-3.5 w-3.5" />
                <span>{t("public.console")}</span>
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6">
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
                    <span>{inc.title}</span>
                    <span className="font-mono-num text-[11px] uppercase opacity-80">
                      {inc.status} · {formatDateTime(inc.updated_at)}
                    </span>
                  </div>
                  {inc.body && (
                    <p className="mt-1 whitespace-pre-wrap text-foreground/85">{inc.body}</p>
                  )}
                </div>
              ))}
          </section>
        )}
        {/* Compact Single-Row Status Summary Bar */}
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
                      ? `${summary.offline} 台节点离线`
                      : `${summary.firing} 项告警触发中`}
                  </span>
                </>
              )}
            </div>
            {site.description && (
              <span className="truncate text-xs text-muted-foreground">
                {site.description}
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
                {t("public.sync")}:{" "}
                {summary.latestSeen > 0
                  ? formatDateTime(summary.latestSeen)
                  : t("public.waiting")}
              </span>
            </div>
          </div>
        </section>

        {/* Filter Bar */}
        <PublicFilterBar
          variant="minimal"
          groups={groups}
          selectedGroup={selectedGroup}
          onSelectGroup={onSelectGroup}
          searchQuery={searchQuery}
          onSearchChange={onSearchChange}
          totalCount={nodes.length}
          filteredCount={filteredNodes.length}
          sortBy={sortBy}
          onSortChange={setSortBy}
          showConnSort={!site.mask_conns_on_public}
        />

        {/* 3-Column Precision Node Cards */}
        {filteredNodes.length === 0 ? (
          <Card className="apple-card border-0">
            <CardContent className="p-0">
              <Empty className="py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Server className="size-4" />
                  </EmptyMedia>
                  <EmptyTitle className="text-sm">当前筛选条件下暂无匹配节点</EmptyTitle>
                </EmptyHeader>
              </Empty>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {filteredNodes.map((n, idx) => (
              <MinimalPublicNodeCard
                key={n.id}
                node={n}
                uptime={uptimeMap[n.id]}
                maskConns={Boolean(site.mask_conns_on_public)}
                idx={idx}
                onSelectNode={onSelectNode}
                t={t}
              />
            ))}
          </div>
        )}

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
                        <span className="text-muted-foreground">{ev.message}</span>
                      </div>
                      <div className="flex items-center gap-2 font-mono-num text-muted-foreground">
                        <span className={firing ? "text-error" : "text-success"}>
                          {firing ? "告警中" : "已恢复"}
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
      </main>

      <footer className="relative z-10 mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-xs text-muted-foreground sm:px-6">
        <span className="font-mono-num">
          © {site.site_name || "Beacon Status"} ·{" "}
          {summary.latestSeen > 0
            ? `${t("public.sync")} ${formatDateTime(summary.latestSeen)}`
            : t("public.waiting")}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          {(site.custom_links ?? []).map((lnk, idx) => (
            <a
              key={idx}
              href={lnk.url}
              target="_blank"
              rel="noreferrer"
              className="transition-colors hover:text-primary"
            >
              {lnk.label}
            </a>
          ))}
          <span>{t("public.footerTagline")}</span>
        </div>
      </footer>
      <BecaMascot site={site} dark={dark} nodes={nodes} events={events} onSelectNode={onSelectNode} />
    </div>
  );
}

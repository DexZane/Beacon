import { memo, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cable,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  HardDrive,
  Layers,
  LayoutDashboard,
  MemoryStick,
  Microchip,
  Moon,
  Network,
  Server,
  Sparkles,
  Sun,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { fetchNodesUptime, fetchThemes } from "../api/client";
import { isSafeLogoUrl, usePublicBranding } from "../hooks/usePublicBranding";
import type {
  AlertEvent,
  NodeItem,
  NodeUptimeSummary,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";
import {
  formatBandwidth,
  formatBytes,
  formatDateTime,
  formatExpiry,
  formatPrice,
  formatUptime,
  trafficTypeLabel,
} from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";
import { BecaMascot } from "./BecaMascot";
import { summarizeNodeGPUs } from "./NodeGpuCard";
import { PublicBackgroundLayer } from "./PublicBackgroundLayer";
import { RegionFlag } from "./RegionFlag";
import { PublicFilterBar, type PublicSortMode } from "./PublicFilterBar";
import {
  PublicAnnouncementBanner,
  PublicUptimeBar,
} from "./PublicUptimeBar";

interface SpatialPublicViewProps {
  site: SiteSettings;
  themes?: ThemeInfo[];
  nodes: NodeItem[];
  events?: AlertEvent[];
  uptimeMap?: Record<string, NodeUptimeSummary>;
  dark: boolean;
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onToggleDark: () => void;
  onSwitchViewMode: (mode: string) => void;
  onSelectNode: (id: string) => void;
  onOpenConsole?: () => void;
}

interface SpatialPublicNodeCardProps {
  node: NodeItem;
  uptime?: NodeUptimeSummary;
  maskIp?: boolean;
  maskConns?: boolean;
  nowMinute: number;
  idx: number;
  onSelectNode: (id: string) => void;
}

const SpatialPublicNodeCard = memo(function SpatialPublicNodeCard({
  node,
  uptime,
  maskIp,
  maskConns = false,
  nowMinute,
  idx,
  onSelectNode,
}: SpatialPublicNodeCardProps) {
  const ramPct =
    node.mem_total > 0
      ? Math.min(100, (node.live.ram_used / node.mem_total) * 100)
      : 0;
  const diskPct =
    node.disk_total > 0
      ? Math.min(100, (node.live.disk_used / node.disk_total) * 100)
      : 0;
  const periodUsed = (node.period_in ?? 0) + (node.period_out ?? 0);
  const unlimited = node.traffic_limit <= 0;
  const maskedIp = node.ipv4
    ? maskIp
      ? node.ipv4.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)/, "$1.xx.xx.$4")
      : node.ipv4
    : "";
  const isMuted = node.status === "muted" || node.muted_until > nowMinute;
  const exp = formatExpiry(node.expired_at);
  const priceText = formatPrice(node.price, node.currency, node.billing_cycle);
  const gpu = summarizeNodeGPUs(node.live.gpus);

  const showConns =
    !maskConns &&
    node.status !== "offline" &&
    (node.live.net_conns != null ||
      (node.live.tcp_conns ?? 0) > 0 ||
      (node.live.udp_conns ?? 0) > 0);
  const ctMax = node.live.net_conns?.conntrack_max ?? 0;
  const ctUsed = node.live.net_conns?.conntrack_used ?? 0;
  const ctPct = ctMax > 0 ? Math.round((ctUsed / ctMax) * 100) : 0;

  const animateEntrance = idx < 12;

  return (
    <div
      className={`h-full${animateEntrance ? " animate-beacon-enter" : ""}`}
      style={
        animateEntrance
          ? { animationDelay: `${Math.min(idx * 30, 240)}ms` }
          : undefined
      }
    >
      <button
        type="button"
        onClick={() => onSelectNode(node.id)}
        className="spatial-light-card group flex h-full w-full flex-col justify-between gap-2.5 rounded-2xl p-3.5 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-primary/35 sm:p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span
                className={`size-2 shrink-0 rounded-full ${
                  isMuted
                    ? "bg-muted-foreground"
                    : node.status === "online"
                      ? "beacon-live-dot bg-success text-success"
                      : node.status === "grace"
                        ? "bg-warning"
                        : "bg-error"
                }`}
              />
              <RegionFlag region={node.region} size="sm" />
              <span className="truncate text-base font-semibold leading-tight text-foreground">
                {node.name}
              </span>
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {node.region || "默认区"} · {node.cpu_cores}核 · {formatBytes(node.mem_total)}
                {formatBandwidth(node.bandwidth_mbps) ? ` · ${formatBandwidth(node.bandwidth_mbps)}` : ""}
                {maskedIp ? ` · ${maskedIp}` : ""}
              </span>
            </div>
            {(node.tags.length > 0 || priceText || exp.dateStr) && (
              <div className="mt-1 flex flex-wrap items-center gap-1 font-mono-num text-[11px]">
                {node.tags.slice(0, 3).map((t) => (
                  <span
                    key={t}
                    className="rounded-md bg-surface px-1.5 py-0.5 font-sans text-muted-foreground"
                  >
                    #{t}
                  </span>
                ))}
                {priceText && (
                  <span className="rounded-md bg-success/10 px-1.5 py-0.5 text-success">
                    {priceText}
                  </span>
                )}
                {exp.dateStr && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 ${
                      exp.urgent
                        ? "bg-warning/15 text-warning"
                        : "bg-surface text-muted-foreground"
                    }`}
                  >
                    {exp.label}
                  </span>
                )}
              </div>
            )}
          </div>
          <span className="shrink-0 rounded-full bg-surface px-2.5 py-0.5 font-mono-num text-xs text-muted-foreground">
            {formatUptime(node.live.uptime)}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-3 rounded-xl bg-surface/75 px-3 py-2 font-mono-num">
          {([
            ["CPU", node.live.cpu, Cpu, "text-metric-cpu", "cpu"],
            ["内存", ramPct, MemoryStick, "text-metric-ram", "ram"],
            ["磁盘", diskPct, HardDrive, "text-metric-disk", "disk"],
          ] as const).map(([lbl, val, MetricIcon, iconTone, barVariant]) => (
            <div key={lbl} className="space-y-1">
              <div className="flex items-baseline justify-between gap-1">
                <span className={`inline-flex items-center gap-1 font-sans text-xs font-medium ${iconTone}`}>
                  <MetricIcon className="size-3 shrink-0" />
                  <span>{lbl}</span>
                </span>
                <span className="text-base font-semibold leading-none text-foreground">
                  {Math.round(val)}%
                </span>
              </div>
              <Progress
                value={Math.min(100, val)}
                variant={barVariant}
                aria-label={`${node.name} ${lbl}`}
                className="h-1.5"
              />
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div
            className={`flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/75 px-2.5 py-1.5 font-mono-num ${
              showConns ? "" : "sm:col-span-2"
            }`}
          >
            <span className="shrink-0 font-sans text-[11px] text-muted-foreground">实时速率</span>
            <span className="inline-flex items-center gap-2.5 text-sm text-foreground">
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="size-3.5 text-metric-net-in" />
                <span>{formatBytes(node.live.net_in_bps, true)}</span>
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="size-3.5 text-metric-net-out" />
                <span>{formatBytes(node.live.net_out_bps, true)}</span>
              </span>
            </span>
          </div>

          {showConns && (
            <div
              className="flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/75 px-2.5 py-1.5 font-mono-num"
              title="当前节点独立网络命名空间活跃连接数 (TCP ESTABLISHED / UDP 活跃会话)"
            >
              <span className="inline-flex shrink-0 items-center gap-1 font-sans text-[11px] font-medium text-metric-conns">
                <Cable className="size-3 shrink-0" />
                <span>活跃连接</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-sm text-foreground">
                <span>
                  TCP <strong>{node.live.net_conns?.tcp_established ?? node.live.tcp_conns ?? 0}</strong> · UDP <strong>{node.live.net_conns?.udp_active ?? node.live.udp_conns ?? 0}</strong>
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
        </div>

        {gpu && (
          <div className="flex items-center justify-between rounded-xl bg-surface/75 px-3 py-1 font-mono-num text-xs">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Microchip className="size-3.5 shrink-0 text-metric-ram" />
              <span>
                GPU <strong className="text-foreground">{gpu.count}×</strong> · 显存{" "}
                {(gpu.usedMB / 1024).toFixed(1)}/{(gpu.totalMB / 1024).toFixed(1)}G ({gpu.vramPct}%)
              </span>
            </span>
            <span className={gpu.maxTemp >= 80 ? "text-error" : gpu.maxTemp >= 65 ? "text-warning" : "text-success"}>
              {gpu.maxTemp.toFixed(0)}°C
            </span>
          </div>
        )}

        <div className="space-y-1.5 border-t border-border/70 pt-2 font-mono-num text-xs">
          {unlimited ? (
            <div className="flex items-center justify-between text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-sans font-medium text-metric-traffic">
                <Network className="size-3 shrink-0" />
                <span>月度流量</span>
              </span>
              <span className="font-semibold text-foreground">
                {formatBytes(periodUsed)} / 不限
              </span>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-muted-foreground">
                <span className="inline-flex items-center gap-1 font-sans font-medium text-metric-traffic">
                  <Network className="size-3 shrink-0" />
                  <span>配额 ({trafficTypeLabel(node.traffic_limit_type)})</span>
                </span>
                <span className="font-semibold text-foreground">
                  {formatBytes(node.quota_used)} / {formatBytes(node.traffic_limit)} ({node.quota_pct.toFixed(0)}%)
                </span>
              </div>
              <Progress
                value={Math.min(100, node.quota_pct)}
                variant="traffic"
                aria-label={`${node.name} 配额`}
                className="h-1.5"
              />
            </div>
          )}
          <PublicUptimeBar uptime={uptime} />
        </div>
      </button>
    </div>
  );
});

export function SpatialPublicView({
  site,
  themes: preloadedThemes,
  nodes,
  events = [],
  uptimeMap: preloadedUptimeMap,
  dark,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onToggleDark,
  onSwitchViewMode,
  onSelectNode,
  onOpenConsole,
}: SpatialPublicViewProps) {
  usePublicBranding(site);
  const [logoFailed, setLogoFailed] = useState(false);
  const [fallbackThemes, setFallbackThemes] = useState<ThemeInfo[]>([]);
  const [fallbackUptimeMap, setFallbackUptimeMap] = useState<Record<string, NodeUptimeSummary>>({});
  const themes = preloadedThemes ?? fallbackThemes;
  const uptimeMap = preloadedUptimeMap ?? fallbackUptimeMap;
  const hasPreloadedThemes = preloadedThemes !== undefined;
  const hasPreloadedUptime = preloadedUptimeMap !== undefined;
  const [sortBy, setSortBy] = useState<PublicSortMode>("default");

  useEffect(() => {
    if (hasPreloadedThemes) return;
    let cancelled = false;
    fetchThemes()
      .then((res) => {
        if (!cancelled && res) setFallbackThemes(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasPreloadedThemes]);

  useEffect(() => {
    if (hasPreloadedUptime) return;
    const controller = new AbortController();
    fetchNodesUptime(30, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res) setFallbackUptimeMap(res);
      })
      .catch(() => {});
    return () => {
      controller.abort();
    };
  }, [hasPreloadedUptime]);

  const externalThemes = useMemo(() => themes.filter((t) => !t.builtin), [themes]);
  const groupsKey = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.group).filter(Boolean))).sort().join("\0"),
    [nodes],
  );
  const groups = useMemo(() => (groupsKey ? groupsKey.split("\0") : []), [groupsKey]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = nodes.filter((n) => {
      if (selectedGroup !== "__all__" && n.group !== selectedGroup) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.group.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q) ||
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
    let cpuSum = 0;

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
        cpuSum += n.live.cpu;
      }
    }
    const firing = events.filter((e) => e.status === "firing").length;
    const avgCpu = online > 0 ? cpuSum / online : 0;
    return { online, offline, totalIn, totalOut, latestSeen, firing, avgCpu };
  }, [nodes, events]);

  const allHealthy = summary.offline === 0 && summary.firing === 0;
  const recentEvents = useMemo(() => events.slice(0, 6), [events]);
  const nowMinute = Math.floor(Date.now() / 60000) * 60;

  return (
    <div className="beacon-public-root spatial-light-bg relative min-h-dvh w-full overflow-x-hidden px-3 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-4 text-foreground sm:px-6 sm:pb-12 sm:pt-5">
      <PublicBackgroundLayer site={site} dark={dark} />
      {/* Top Floating Pill Bar (HAVEN Spatial Light style) */}
      <header className="relative z-10 mx-auto mb-4 flex max-w-7xl flex-wrap items-center justify-center sm:mb-5">
        <div className="spatial-light-glass flex w-full flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2 sm:w-auto sm:rounded-full sm:px-4 sm:py-1.5">
          <div className="flex items-center gap-2 pr-2">
            <div className="grid size-8 place-items-center overflow-hidden rounded-full bg-card/90 shadow-xs">
              {isSafeLogoUrl(site.logo_url) && !logoFailed ? (
                <img
                  src={site.logo_url!.trim()}
                  alt={site.site_name}
                  onError={() => setLogoFailed(true)}
                  className="size-full object-contain p-1"
                />
              ) : (
                <BeaconLogo size={18} />
              )}
            </div>
            <span className="text-sm font-semibold text-foreground">
              {site.site_name || "Beacon 观测台"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-full bg-surface/65 p-1">
            <button
              type="button"
              onClick={() => onSwitchViewMode("minimal")}
              className="rounded-full px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              极简风
            </button>
            <button
              type="button"
              className="rounded-full bg-card px-3 py-1 text-xs font-semibold text-foreground shadow-xs"
            >
              空间浅色
            </button>
            {externalThemes.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onSwitchViewMode(t.id)}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                title={t.description || `切换到外部主题 ${t.name}`}
              >
                <span>{t.name}</span>
                <ExternalLink className="size-3" />
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 pl-1">
            <button
              type="button"
              onClick={onToggleDark}
              aria-label="切换明暗主题"
              title={dark ? "切换浅色模式" : "切换暗色模式"}
              className="flex size-8 items-center justify-center rounded-full border border-border bg-card/85 text-foreground transition-colors hover:bg-card"
            >
              {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
            {onOpenConsole && (
              <button
                type="button"
                onClick={onOpenConsole}
                className="spatial-mint-grad inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold shadow-xs transition-transform hover:scale-[1.02]"
              >
                <LayoutDashboard className="size-3.5" />
                <span>控制台</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Spatial Stage: Left Floating Rail + Centered Frosted Window */}
      <div className="relative z-10 mx-auto flex max-w-7xl items-start gap-4">
        <aside
          aria-label="节点分组快捷栏"
          className="spatial-light-glass sticky top-6 hidden shrink-0 flex-col items-center gap-2 rounded-full p-2 lg:flex"
        >
          <button
            type="button"
            title={`全部节点 (${nodes.length})`}
            onClick={() => onSelectGroup("__all__")}
            className={`flex size-10 items-center justify-center rounded-full transition-all ${
              selectedGroup === "__all__"
                ? "spatial-mint-grad shadow-xs"
                : "text-muted-foreground hover:bg-card/70 hover:text-foreground"
            }`}
          >
            <Layers className="size-4" />
          </button>
          {groups.slice(0, 6).map((g) => {
            const active = selectedGroup === g;
            return (
              <button
                key={g}
                type="button"
                title={g}
                onClick={() => onSelectGroup(g)}
                className={`flex size-10 items-center justify-center rounded-full text-xs font-semibold transition-all ${
                  active
                    ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                    : "text-muted-foreground hover:bg-card/70 hover:text-foreground"
                }`}
              >
                {g.slice(0, 2).toUpperCase()}
              </button>
            );
          })}
        </aside>

        {/* Main Frosted Glass Window */}
        <main className="spatial-light-glass min-w-0 flex-1 space-y-4 rounded-3xl p-4 sm:p-5">
          <PublicAnnouncementBanner site={site} />
          {/* Top Mint-Gradient Health Hero + Summary Tiles */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="spatial-mint-grad flex flex-col justify-between gap-4 rounded-2xl p-5 shadow-xs lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/60 px-2.5 py-1 text-xs font-semibold">
                  {allHealthy ? (
                    <>
                      <span className="beacon-live-dot size-2 rounded-full bg-success text-success" />
                      <span>全网运行正常</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3.5 text-warning" />
                      <span>
                        {summary.offline > 0
                          ? `${summary.offline} 台节点离线`
                          : `${summary.firing} 项告警触发中`}
                      </span>
                    </>
                  )}
                </span>
                <Sparkles className="size-4 opacity-75" />
              </div>

              <div>
                <h1 className="text-xl font-bold tracking-tight">
                  {site.site_name || "Beacon 空间状态面板"}
                </h1>
                {site.description && (
                  <p className="mt-1 text-xs opacity-85">{site.description}</p>
                )}
              </div>

              <div className="flex items-center gap-1.5 font-mono-num text-xs opacity-85">
                <Clock className="size-3.5 shrink-0" />
                <span>
                  同步:{" "}
                  {summary.latestSeen > 0
                    ? formatDateTime(summary.latestSeen)
                    : "等待探针上报"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:col-span-7">
              <div className="spatial-light-card col-span-2 flex flex-col justify-between rounded-2xl p-4 sm:col-span-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>在线节点</span>
                  <Server className="size-4 text-primary" />
                </div>
                <div className="mt-3 font-mono-num">
                  <div className="text-2xl font-semibold text-foreground">
                    {summary.online}
                    <span className="text-sm font-normal text-muted-foreground">
                      {" "}
                      / {nodes.length}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    平均 CPU {summary.avgCpu.toFixed(1)}%
                  </div>
                </div>
              </div>

              <div className="spatial-light-card flex flex-col justify-between rounded-2xl p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>实时下行</span>
                  <ArrowDown className="size-4 text-success" />
                </div>
                <div className="mt-3 font-mono-num">
                  <div className="text-xl font-semibold text-foreground">
                    {formatBytes(summary.totalIn, true)}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">全网入站汇聚</div>
                </div>
              </div>

              <div className="spatial-light-card flex flex-col justify-between rounded-2xl p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>实时上行</span>
                  <ArrowUp className="size-4 text-primary" />
                </div>
                <div className="mt-3 font-mono-num">
                  <div className="text-xl font-semibold text-foreground">
                    {formatBytes(summary.totalOut, true)}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {summary.firing === 0 ? "无活跃告警" : `${summary.firing} 项告警`}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {nodes.length > 0 && (
            <PublicFilterBar
              variant="spatial"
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
          )}

          {nodes.length === 0 ? (
            <Empty className="spatial-light-card rounded-2xl px-6 py-12">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Activity className="size-5" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">暂无已接入节点</EmptyTitle>
                <EmptyDescription className="text-xs">
                  控制面已就绪，运行{" "}
                  <code className="rounded bg-surface px-1.5 py-0.5 font-mono-num">
                    beacon-agent enroll
                  </code>{" "}
                  后节点将实时出现在此空间看板。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : filteredNodes.length === 0 ? (
            <Empty className="spatial-light-card rounded-2xl px-6 py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Server className="size-5" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">当前筛选条件下没有匹配的节点</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onSelectGroup("__all__");
                    onSearchChange("");
                  }}
                  className="rounded-full"
                >
                  清空筛选
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              {filteredNodes.map((node, idx) => (
                <SpatialPublicNodeCard
                  key={node.id}
                  node={node}
                  uptime={uptimeMap[node.id]}
                  maskIp={site.mask_ip_on_public}
                  maskConns={Boolean(site.mask_conns_on_public)}
                  nowMinute={nowMinute}
                  idx={idx}
                  onSelectNode={onSelectNode}
                />
              ))}
            </div>
          )}

          {/* Recent Events */}
          <section className="space-y-2.5 pt-1">
            <h2 className="text-sm font-semibold text-foreground">近期事件通告</h2>
            {recentEvents.length === 0 ? (
              <div className="spatial-light-card flex items-center gap-2 rounded-2xl px-4 py-3.5 text-xs text-muted-foreground">
                <CheckCircle2 className="size-4 text-success" />
                <span>近期暂无告警或故障中断记录</span>
              </div>
            ) : (
              <div className="spatial-light-card divide-y divide-border rounded-2xl">
                {recentEvents.map((ev) => {
                  const firing = ev.status === "firing";
                  return (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`size-2 rounded-full ${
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
              </div>
            )}
          </section>
        </main>
      </div>
      <BecaMascot site={site} dark={dark} nodes={nodes} events={events} />
    </div>
  );
}

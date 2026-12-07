import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, LayoutDashboard, Moon, Sparkles, Sun } from "lucide-react";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { AnimatedGroup } from "@/components/ui/animated-group";
import { Badge } from "@/components/ui/badge";
import { BlurFade } from "@/components/ui/blur-fade";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MagicCard } from "@/components/ui/magic-card";
import { NumberTicker } from "@/components/ui/number-ticker";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { isSafeLogoUrl, isValidHexColor, usePublicBranding } from "../hooks/usePublicBranding";
import type { AlertEvent, NodeItem, SiteSettings, ThemeInfo } from "../types/contract";
import {
  formatBytes,
  formatDateTime,
  formatExpiry,
  formatPrice,
  formatUptime,
  trafficTypeLabel,
} from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";
import { PublicFilterBar } from "./PublicFilterBar";

interface MinimalPublicViewProps {
  site: SiteSettings;
  themes?: ThemeInfo[];
  nodes: NodeItem[];
  events: AlertEvent[];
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

export function MinimalPublicView({
  site,
  themes = [],
  nodes,
  events,
  dark,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  onToggleDark,
  onSwitchViewMode,
  onSelectNode,
  onOpenConsole,
}: MinimalPublicViewProps) {
  usePublicBranding(site);
  const [logoFailed, setLogoFailed] = useState(false);
  const externalThemes = useMemo(() => themes.filter((t) => !t.builtin), [themes]);
  const accentFrom = isValidHexColor(site.primary_color)
    ? site.primary_color!.trim()
    : "#097fe8";
  const groups = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.group).filter(Boolean))),
    [nodes],
  );
  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return nodes.filter((n) => {
      if (selectedGroup !== "__all__" && n.group !== selectedGroup) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.group.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [nodes, selectedGroup, searchQuery]);
  const onlineCount = nodes.filter(
    (n) => n.status === "online" || n.status === "muted",
  ).length;
  const degradedCount = nodes.filter(
    (n) => n.status === "grace" || n.status === "offline",
  ).length;
  const totalUp = nodes.reduce((s, n) => s + n.live.net_out_bps, 0);
  const totalDown = nodes.reduce((s, n) => s + n.live.net_in_bps, 0);

  return (
    <div className="beacon-public-root min-h-screen bg-surface text-foreground">
      <div className="mx-auto max-w-[1160px] space-y-6 px-4 py-6 sm:px-6">
        {/* 顶部公开状态栏 */}
        <BlurFade delay={0.02} duration={0.3} offset={6}>
          <Card className="rounded-xl py-4 shadow-none">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 px-6">
              <div className="flex items-center gap-3">
                <div className="grid size-9 place-items-center overflow-hidden rounded-lg bg-foreground text-background">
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
                <div>
                  <h1 className="text-base font-bold tracking-tight">
                    {site.site_name} · 公开状态看板
                  </h1>
                  <p className="text-xs text-text-secondary">
                    实时共享控制面脱敏遥测数据 · 每 {(site.report_interval_ms / 1000).toFixed(0)} 秒自动刷新
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="rounded-full bg-surface px-3 py-1 font-mono-num">
                  <span className="beacon-live-dot mr-1.5 size-2 rounded-full bg-success text-success" />
                  在线{" "}
                  <NumberTicker
                    value={onlineCount}
                    className="mx-0.5 text-xs font-semibold text-foreground"
                  />
                  /{nodes.length}
                </Badge>
                <Badge
                  variant="outline"
                  className="rounded-full bg-surface px-3 py-1 font-mono-num text-primary"
                >
                  ↑ {formatBytes(totalUp, true)}
                </Badge>
                <Badge
                  variant="outline"
                  className="rounded-full bg-surface px-3 py-1 font-mono-num text-accent"
                >
                  ↓ {formatBytes(totalDown, true)}
                </Badge>

                <Separator orientation="vertical" className="mx-1 hidden h-4 sm:block" />

                <div className="inline-flex rounded border border-border bg-surface p-0.5 text-xs">
                  <AnimatedBackground
                    defaultValue="minimal"
                    onValueChange={(val) => {
                      if (val === "minimal" || val === "spatial") {
                        onSwitchViewMode(val);
                      }
                    }}
                    transition={{ type: "spring", stiffness: 460, damping: 36 }}
                    className="rounded-sm border border-border bg-card shadow-2xs"
                  >
                    <button
                      type="button"
                      data-id="minimal"
                      className="rounded-sm px-2.5 py-1 font-medium text-primary"
                    >
                      极简风
                    </button>
                    <button
                      type="button"
                      data-id="spatial"
                      className="rounded-sm px-2.5 py-1 font-medium text-text-secondary transition-colors hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="size-3" />
                        空间玻璃风
                      </span>
                    </button>
                  </AnimatedBackground>
                  {externalThemes.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onSwitchViewMode(t.id)}
                      className="inline-flex items-center gap-1 rounded-sm px-2.5 py-1 font-medium text-text-secondary transition-colors hover:text-foreground"
                      title={t.description || `切换到外部主题 ${t.name}`}
                    >
                      <span>{t.name}</span>
                      <ExternalLink className="size-2.5" />
                    </button>
                  ))}
                </div>

                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  onClick={onToggleDark}
                  aria-label="切换明暗主题"
                >
                  {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
                </Button>

                {onOpenConsole && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onOpenConsole}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <LayoutDashboard className="size-3.5" />
                    <span>控制台</span>
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </BlurFade>

        {/* 全局健康横幅 */}
        <BlurFade delay={0.06} duration={0.3} offset={6}>
          <Card
            className={`border-l-4 py-4 shadow-none ${
              degradedCount > 0 ? "border-l-warning" : "border-l-success"
            }`}
          >
            <CardContent className="flex flex-wrap items-center justify-between gap-3 px-6">
              <div className="flex items-center gap-3">
                {degradedCount > 0 ? (
                  <AlertTriangle className="size-5 shrink-0 text-warning" />
                ) : (
                  <CheckCircle2 className="size-5 shrink-0 text-success" />
                )}
                <div>
                  <div className="text-sm font-bold">
                    {degradedCount > 0
                      ? `当前有 ${degradedCount} 台节点处于宽限期或离线状态`
                      : "全部节点运行状态正常"}
                  </div>
                  <div className="text-xs text-text-secondary">
                    {degradedCount > 0
                      ? "核心区域服务保持可用，点击任意节点卡片可查看实时与历史遥测曲线"
                      : "所有接入节点心跳与网络探测均处于健康区间，点击任意卡片可下钻查看图表"}
                  </div>
                </div>
              </div>
              <span className="font-mono-num text-xs text-text-muted">最近更新: 刚刚</span>
            </CardContent>
          </Card>
        </BlurFade>

        {/* 分组筛选胶囊与搜索栏 */}
        {nodes.length > 0 && (
          <BlurFade delay={0.08} duration={0.3} offset={6}>
            <PublicFilterBar
              variant="minimal"
              groups={groups}
              selectedGroup={selectedGroup}
              onSelectGroup={onSelectGroup}
              searchQuery={searchQuery}
              onSearchChange={onSearchChange}
              totalCount={nodes.length}
              filteredCount={filteredNodes.length}
            />
          </BlurFade>
        )}

        {/* 2 列公开节点卡片网格 */}
        {nodes.length === 0 ? (
          <Card className="rounded-xl py-12 shadow-none">
            <CardContent className="flex flex-col items-center justify-center gap-2 text-center">
              <div className="text-sm font-semibold">暂无已接入节点</div>
              <p className="max-w-md text-xs text-text-secondary">
                控制面已就绪。请在目标服务器运行 <code className="rounded bg-surface px-1.5 py-0.5 font-mono-num">beacon-agent enroll</code> 或登录管理控制台获取一键接入命令。
              </p>
            </CardContent>
          </Card>
        ) : filteredNodes.length === 0 ? (
          <Card className="rounded-xl py-10 shadow-none">
            <CardContent className="flex flex-col items-center justify-center gap-2 text-center text-xs text-text-secondary">
              <div>当前筛选条件下没有匹配的节点</div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  onSelectGroup("__all__");
                  onSearchChange("");
                }}
              >
                清空筛选
              </Button>
            </CardContent>
          </Card>
        ) : (
        <AnimatedGroup
          preset="blur-slide"
          className="grid grid-cols-1 gap-4 md:grid-cols-2"
        >
          {filteredNodes.map((node) => {
            const ramPct =
              node.mem_total > 0 ? (node.live.ram_used / node.mem_total) * 100 : 0;
            const isMuted = node.muted_until > Math.floor(Date.now() / 1000);
            const maskedIp = node.ipv4
              ? site.mask_ip_on_public
                ? node.ipv4.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)/, "$1.xx.xx.$4")
                : node.ipv4
              : "--";

            return (
              <MagicCard
                key={node.id}
                gradientSize={240}
                gradientColor={dark ? "#1f242c" : "#eef5fc"}
                gradientOpacity={0.55}
                gradientFrom={accentFrom}
                gradientTo="#9c7054"
                className={`rounded-xl ${isMuted ? "opacity-80" : ""}`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectNode(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectNode(node.id);
                    }
                  }}
                  className="group h-full cursor-pointer px-6 py-5"
                >
                  <div className="space-y-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h2 className="text-base font-bold group-hover:text-primary">
                            {node.name}
                          </h2>
                          <Badge variant="outline" className="bg-surface font-mono-num text-[11px]">
                            {node.region}
                          </Badge>
                        </div>
                        <p className="mt-0.5 font-mono-num text-xs text-text-muted">
                          {node.group} · {maskedIp} · {node.cpu_cores}核 {formatBytes(node.mem_total)}
                          {node.provider ? ` · ${node.provider}` : ""}
                        </p>
                        {(node.tags.length > 0 ||
                          (node.price && node.price > 0) ||
                          (node.expired_at && node.expired_at > 0)) && (() => {
                          const exp = formatExpiry(node.expired_at);
                          const priceText = formatPrice(
                            node.price,
                            node.currency,
                            node.billing_cycle,
                          );
                          return (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1">
                              {node.tags.map((t) => (
                                <Badge
                                  key={t}
                                  variant="secondary"
                                  className="rounded-sm bg-surface px-1.5 py-0 text-[10px] font-normal text-text-secondary"
                                >
                                  #{t}
                                </Badge>
                              ))}
                              {priceText && (
                                <Badge
                                  variant="outline"
                                  className="rounded-sm bg-surface px-1.5 py-0 font-mono-num text-[10px] text-primary"
                                >
                                  {priceText}
                                  {node.auto_renew ? " · 自动续费" : ""}
                                </Badge>
                              )}
                              {exp.dateStr && (
                                <Badge
                                  variant="outline"
                                  className={`rounded-sm bg-surface px-1.5 py-0 font-mono-num text-[10px] ${
                                    exp.urgent ? "text-warning" : "text-text-secondary"
                                  }`}
                                >
                                  {exp.label}
                                </Badge>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono-num text-xs text-text-secondary">
                          {formatUptime(node.live.uptime)}
                        </span>
                        <Badge
                          variant="secondary"
                          className={`rounded-full ${
                            isMuted
                              ? "bg-surface-dim text-text-secondary"
                              : node.status === "online"
                                ? "bg-success/10 text-success"
                                : node.status === "grace"
                                  ? "bg-warning/10 text-warning"
                                  : "bg-error/10 text-error"
                          }`}
                        >
                          <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                          {isMuted
                            ? "计划维护"
                            : node.status === "online"
                              ? "正常在线"
                              : node.status === "grace"
                                ? "高负载宽限"
                                : "离线"}
                        </Badge>
                      </div>
                    </div>

                    <div className="space-y-2.5 border-t border-border-subtle pt-3 font-mono-num">
                      <div>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="font-sans text-text-secondary">CPU</span>
                          <span
                            className={`font-semibold ${
                              node.status === "grace" ? "text-warning" : "text-foreground"
                            }`}
                          >
                            {node.live.cpu.toFixed(1)}%
                          </span>
                        </div>
                        <Progress
                          value={Math.min(100, node.live.cpu)}
                          className="h-1.5 bg-surface-container"
                        />
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="font-sans text-text-secondary">内存</span>
                          <span
                            className={`font-semibold ${
                              ramPct >= 85 ? "text-warning" : "text-foreground"
                            }`}
                          >
                            {ramPct.toFixed(1)}%
                          </span>
                        </div>
                        <Progress
                          value={Math.min(100, ramPct)}
                          className="h-1.5 bg-surface-container [&_[data-slot=progress-indicator]]:bg-accent"
                        />
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-xs">
                          <span className="font-sans text-text-secondary">
                            流量占用（{trafficTypeLabel(node.traffic_limit_type)}）
                          </span>
                          <span>
                            <span className="font-semibold">
                              {node.traffic_limit > 0 ? `${node.quota_pct.toFixed(1)}%` : "不限"}
                            </span>{" "}
                            <span className="text-text-muted">
                              ({formatBytes(node.quota_used)}
                              {node.traffic_limit > 0
                                ? ` / ${formatBytes(node.traffic_limit)}`
                                : ""}
                              )
                            </span>
                          </span>
                        </div>
                        <Progress
                          value={
                            node.traffic_limit > 0 ? Math.min(100, node.quota_pct) : 14
                          }
                          className="h-1.5 bg-surface-container"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </MagicCard>
            );
          })}
        </AnimatedGroup>
        )}

        {/* 近期状态事件记录 */}
        <BlurFade delay={0.14} duration={0.35} offset={6}>
          <Card className="py-5 shadow-none">
            <CardContent className="space-y-3 px-6">
              <div className="flex items-center justify-between border-b border-border pb-2.5">
                <h2 className="text-base font-bold">近期状态事件记录</h2>
                <span className="text-xs text-text-muted">过去 24 小时</span>
              </div>
              <div className="divide-y divide-border-subtle text-[13px]">
                {events.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onSelectNode(ev.node_id)}
                    className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-surface/60"
                  >
                    <div className="flex items-center gap-3">
                      <Badge
                        variant="secondary"
                        className={`rounded-sm ${
                          ev.status === "firing"
                            ? "bg-warning/10 text-warning"
                            : "bg-accent/10 text-accent"
                        }`}
                      >
                        {ev.status === "firing" ? "触发中" : "已恢复"}
                      </Badge>
                      <span>
                        {ev.node_name} · {ev.message}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono-num text-xs text-text-muted">
                      {formatDateTime(ev.started_at)}
                    </span>
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>
        </BlurFade>
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import { Activity, ArrowDown, ArrowUp, ExternalLink, LayoutDashboard, Moon, Sun } from "lucide-react";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { AnimatedGroup } from "@/components/ui/animated-group";
import { BlurFade } from "@/components/ui/blur-fade";
import { BorderBeam } from "@/components/ui/border-beam";
import { NumberTicker } from "@/components/ui/number-ticker";
import { isSafeLogoUrl, isValidHexColor, usePublicBranding } from "../hooks/usePublicBranding";
import type { NodeItem, SiteSettings, ThemeInfo } from "../types/contract";
import {
  formatBytes,
  formatExpiry,
  formatPrice,
  formatUptime,
  trafficTypeLabel,
} from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";
import { PublicFilterBar } from "./PublicFilterBar";

interface SpatialPublicViewProps {
  site: SiteSettings;
  themes?: ThemeInfo[];
  nodes: NodeItem[];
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

export function SpatialPublicView({
  site,
  themes = [],
  nodes,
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
  const externalThemes = useMemo(() => themes.filter((t) => !t.builtin), [themes]);
  const beamColorFrom = isValidHexColor(site.primary_color)
    ? site.primary_color!.trim()
    : "#3cc4b4";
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
  const totalUp = nodes.reduce((s, n) => s + n.live.net_out_bps, 0);
  const totalDown = nodes.reduce((s, n) => s + n.live.net_in_bps, 0);
  const nowUnix = Math.floor(Date.now() / 1000);

  return (
    <div className="beacon-public-root relative min-h-screen overflow-hidden bg-[#0c1110] p-4 text-white sm:p-6">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 82% 62% at 18% 12%, rgba(60,196,180,0.28), transparent 62%), radial-gradient(ellipse 68% 54% at 84% 18%, rgba(227,251,176,0.12), transparent 58%), radial-gradient(ellipse 75% 55% at 80% 88%, rgba(156,112,84,0.22), transparent 65%), linear-gradient(180deg, #101715 0%, #0a0d0c 100%)",
        }}
      />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            "radial-gradient(rgba(255,255,255,0.9) 1px, transparent 0)",
          backgroundSize: "24px 24px",
        }}
      />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/65" />

      <div className="relative z-10 mx-auto max-w-6xl space-y-5">
        <BlurFade delay={0.02} duration={0.3} offset={6}>
          <div className="spatial-glass relative flex flex-wrap items-center justify-between gap-4 overflow-hidden rounded-2xl px-5 py-4">
            <BorderBeam
              size={120}
              duration={12}
              borderWidth={1.2}
              colorFrom={beamColorFrom}
              colorTo="#e3fbb0"
            />
            <div className="flex items-center gap-3">
              <div className="grid size-10 place-items-center overflow-hidden rounded-xl border border-white/20 bg-white/10 text-white backdrop-blur-md">
                {isSafeLogoUrl(site.logo_url) && !logoFailed ? (
                  <img
                    src={site.logo_url!.trim()}
                    alt={site.site_name}
                    onError={() => setLogoFailed(true)}
                    className="size-full object-contain p-1"
                  />
                ) : (
                  <BeaconLogo size={22} />
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold">{site.site_name}</h2>
                <p className="text-xs text-white/65">
                  空间玻璃公开视图 · 实时共享同一控制面数据
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs font-mono-num">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5">
                <Activity className="size-3.5 text-[#8ef0d6]" />
                在线{" "}
                <NumberTicker
                  value={onlineCount}
                  className="text-xs font-semibold text-white"
                />
                /{nodes.length}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5">
                <ArrowUp className="size-3.5 text-[#e3fbb0]" />
                {formatBytes(totalUp, true)}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5">
                <ArrowDown className="size-3.5 text-[#7ee8d0]" />
                {formatBytes(totalDown, true)}
              </span>

              <div className="inline-flex rounded-full border border-white/15 bg-black/25 p-0.5 font-sans">
                <AnimatedBackground
                  defaultValue="spatial"
                  onValueChange={(val) => {
                    if (val === "minimal" || val === "spatial") {
                      onSwitchViewMode(val);
                    }
                  }}
                  transition={{ type: "spring", stiffness: 460, damping: 36 }}
                  className="rounded-full bg-white/18"
                >
                  <button
                    type="button"
                    data-id="minimal"
                    className="rounded-full px-2.5 py-1 text-white/70 transition-colors hover:text-white"
                  >
                    极简风
                  </button>
                  <button
                    type="button"
                    data-id="spatial"
                    className="rounded-full px-2.5 py-1 font-medium text-white"
                  >
                    空间玻璃风
                  </button>
                </AnimatedBackground>
                {externalThemes.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSwitchViewMode(t.id)}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-white/75 transition-colors hover:text-white"
                    title={t.description || `切换到外部主题 ${t.name}`}
                  >
                    <span>{t.name}</span>
                    <ExternalLink className="size-2.5" />
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={onToggleDark}
                aria-label="切换明暗主题"
                className="flex size-8 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white/80 hover:bg-white/20"
              >
                {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
              </button>

              {onOpenConsole && (
                <button
                  type="button"
                  onClick={onOpenConsole}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 font-sans text-xs font-medium text-white/85 transition-colors hover:bg-white/20 hover:text-white"
                >
                  <LayoutDashboard className="size-3.5" />
                  <span>控制台</span>
                </button>
              )}
            </div>
          </div>
        </BlurFade>

        {nodes.length > 0 && (
          <BlurFade delay={0.05} duration={0.3} offset={6}>
            <PublicFilterBar
              variant="spatial"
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

        {nodes.length === 0 ? (
          <div className="spatial-glass rounded-2xl px-6 py-14 text-center">
            <div className="text-sm font-semibold text-white">暂无已接入节点</div>
            <p className="mt-1.5 text-xs text-white/70">
              控制面已就绪，运行 <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono-num">beacon-agent enroll</code> 后节点将实时出现在此看板。
            </p>
          </div>
        ) : filteredNodes.length === 0 ? (
          <div className="spatial-glass rounded-2xl px-6 py-12 text-center text-xs text-white/75">
            <div>当前筛选条件下没有匹配的节点</div>
            <button
              type="button"
              onClick={() => {
                onSelectGroup("__all__");
                onSearchChange("");
              }}
              className="mt-3 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-white hover:bg-white/20"
            >
              清空筛选
            </button>
          </div>
        ) : (
        <AnimatedGroup
          preset="blur-slide"
          className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
        >
          {filteredNodes.map((node) => {
            const ramPct =
              node.mem_total > 0
                ? (node.live.ram_used / node.mem_total) * 100
                : 0;
            const diskPct =
              node.disk_total > 0
                ? (node.live.disk_used / node.disk_total) * 100
                : 0;
            const maskedIp = node.ipv4
              ? site.mask_ip_on_public
                ? node.ipv4.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)/, "$1.xx.xx.$4")
                : node.ipv4
              : "";
            const isMuted = node.status === "muted" || node.muted_until > nowUnix;
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNode(node.id)}
                className="spatial-glass group flex h-full w-full flex-col justify-between gap-3.5 rounded-2xl p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-white/30"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`size-2 rounded-full ${
                          isMuted
                            ? "bg-slate-300"
                            : node.status === "online"
                              ? "beacon-live-dot bg-[#7ee8d0] text-[#7ee8d0] shadow-[0_0_8px_#7ee8d0]"
                              : node.status === "grace"
                                ? "bg-amber-400"
                                : "bg-rose-400"
                        }`}
                      />
                      <span className="truncate font-semibold">{node.name}</span>
                    </div>
                    <div className="mt-1 text-xs text-white/65">
                      {node.region} · {node.cpu_cores}核 · {formatBytes(node.mem_total)}
                      {maskedIp ? ` · ${maskedIp}` : ""}
                    </div>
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
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono-num text-[10px]">
                          {node.tags.slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="rounded bg-white/10 px-1.5 py-0.5 font-sans text-white/80"
                            >
                              #{t}
                            </span>
                          ))}
                          {priceText && (
                            <span className="rounded bg-[#8ef0d6]/15 px-1.5 py-0.5 text-[#8ef0d6]">
                              {priceText}
                            </span>
                          )}
                          {exp.dateStr && (
                            <span
                              className={`rounded px-1.5 py-0.5 ${
                                exp.urgent
                                  ? "bg-amber-400/20 text-amber-300"
                                  : "bg-white/10 text-white/75"
                              }`}
                            >
                              {exp.label}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                  <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono-num text-[11px] text-white/80">
                    {formatUptime(node.live.uptime)}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono-num text-[11px]">
                  {[
                    ["CPU", node.live.cpu],
                    ["内存", ramPct],
                    ["磁盘", diskPct],
                  ].map(([lbl, val]) => (
                    <div key={String(lbl)}>
                      <div className="mb-1 flex justify-between font-sans text-white/70">
                        <span>{lbl}</span>
                        <span>{Math.round(Number(val))}%</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#3cc4b4] via-[#8ef0d6] to-[#e3fbb0]"
                          style={{ width: `${Math.min(100, Number(val))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2 font-mono-num text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-sans text-white/65">
                      已用/总流量
                      {node.traffic_limit > 0
                        ? ` (${trafficTypeLabel(node.traffic_limit_type)})`
                        : ""}
                    </span>
                    <span className="font-semibold">
                      {formatBytes(node.quota_used)} /{" "}
                      {node.traffic_limit > 0
                        ? formatBytes(node.traffic_limit)
                        : "无限制"}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-white/60">
                    <span>
                      ↑{formatBytes(node.live.net_out_bps, true)} · ↓
                      {formatBytes(node.live.net_in_bps, true)}
                    </span>
                    <span className="font-sans text-[#8ef0d6] group-hover:underline">
                      详情与图表 →
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </AnimatedGroup>
        )}
      </div>
    </div>
  );
}

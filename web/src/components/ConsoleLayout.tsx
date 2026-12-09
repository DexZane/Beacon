import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Activity,
  BellRing,
  Check,
  Copy,
  ExternalLink,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Sun,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { fetchBootstrap, fetchLatestRelease, upgradeServer } from "../api/client";
import { useI18n } from "../i18n";
import type { LatestReleaseInfo, SiteSettings } from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import { copyToClipboard } from "../utils/clipboard";
import { isAgentOutdated } from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";

export type Domain = "overview" | "fleet" | "probes" | "alerting" | "enroll" | "security" | "audit" | "system";
export type SurfaceMode = "console" | "public";

interface ConsoleLayoutProps {
  site: SiteSettings;
  domain: Domain;
  onDomainChange: (d: Domain) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  designPref?: DesignPreference;
  resolvedDesign?: DesignSystem;
  browserLabel?: string;
  onCycleDesignPref?: () => void;
  dark: boolean;
  onToggleDark: () => void;
  wsConnected: boolean;
  appVer: string;
  adminUsername: string;
  nodeCount: number;
  probeCount: number;
  firingCount: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onOpenCommandPalette?: () => void;
  onNavigateSurface: (next: SurfaceMode) => void;
  onLogout: () => void;
  children: ReactNode;
}

interface NavItem {
  id: Domain;
  labelKey: string;
  shortLabelKey: string;
  groupKey: "nav.group.observe" | "nav.group.respond" | "nav.group.config";
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: "overview", labelKey: "nav.overview", shortLabelKey: "nav.overview.short", groupKey: "nav.group.observe", icon: LayoutDashboard },
  { id: "fleet", labelKey: "nav.fleet", shortLabelKey: "nav.fleet.short", groupKey: "nav.group.observe", icon: Server },
  { id: "probes", labelKey: "nav.probes", shortLabelKey: "nav.probes.short", groupKey: "nav.group.observe", icon: Activity },
  { id: "alerting", labelKey: "nav.alerting", shortLabelKey: "nav.alerting.short", groupKey: "nav.group.respond", icon: BellRing },
  { id: "enroll", labelKey: "nav.enroll", shortLabelKey: "nav.enroll.short", groupKey: "nav.group.config", icon: Terminal },
  { id: "security", labelKey: "nav.security", shortLabelKey: "nav.security.short", groupKey: "nav.group.config", icon: KeyRound },
  { id: "audit", labelKey: "nav.audit", shortLabelKey: "nav.audit.short", groupKey: "nav.group.config", icon: History },
  { id: "system", labelKey: "nav.system", shortLabelKey: "nav.system.short", groupKey: "nav.group.config", icon: Settings2 },
];

const NAV_GROUPS: Array<"nav.group.observe" | "nav.group.respond" | "nav.group.config"> = [
  "nav.group.observe",
  "nav.group.respond",
  "nav.group.config",
];

export function ConsoleLayout({
  site,
  domain,
  onDomainChange,
  sidebarCollapsed,
  onToggleSidebar,
  designPref = "auto",
  resolvedDesign = "material",
  browserLabel = "",
  onCycleDesignPref,
  dark,
  onToggleDark,
  wsConnected,
  appVer,
  adminUsername,
  nodeCount,
  probeCount,
  firingCount,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onOpenCommandPalette,
  onNavigateSurface,
  onLogout,
  children,
}: ConsoleLayoutProps) {
  const { locale, toggleLocale, t } = useI18n();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [upgradePhase, setUpgradePhase] = useState<"idle" | "downloading" | "restarting" | "error">("idle");
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<LatestReleaseInfo | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [copiedUpgradeCmd, setCopiedUpgradeCmd] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const currentNav = NAV_ITEMS.find((n) => n.id === domain) ?? NAV_ITEMS[0];

  const pollUntilRestarted = async (targetVersion: string) => {
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 24; i++) {
      try {
        await fetchBootstrap();
        toast.success(`已升级至 ${targetVersion}，即将刷新页面`);
        window.location.reload();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    setUpgradePhase("error");
    setUpgradeError("服务端重启超时，请手动刷新页面确认版本");
  };

  const handleCheckUpdate = async () => {
    if (checkingUpdate || upgradePhase === "downloading" || upgradePhase === "restarting") return;
    setCheckingUpdate(true);
    setUpgradeError(null);
    try {
      const rel = await fetchLatestRelease(true);
      setLatestRelease(rel);
      if (!isAgentOutdated(appVer, rel.version)) {
        toast.success(`当前 ${appVer} 已是最新版本`);
        return;
      }
      setUpdateDialogOpen(true);
      setUpgradePhase("downloading");
      try {
        const res = await upgradeServer();
        if (res.status === "up_to_date") {
          setUpdateDialogOpen(false);
          setUpgradePhase("idle");
          toast.success(`当前 ${appVer} 已是最新版本`);
          return;
        }
        setUpgradePhase("restarting");
        void pollUntilRestarted(res.version || rel.version);
      } catch (upErr) {
        setUpgradePhase("error");
        const msg = upErr instanceof Error ? upErr.message : "自动更新失败";
        setUpgradeError(msg);
        toast.error(msg);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "检查更新失败");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const getNavBadge = (id: Domain): number | null => {
    if (id === "overview" && nodeCount > 0) return nodeCount;
    if (id === "probes" && probeCount > 0) return probeCount;
    if (id === "alerting" && firingCount > 0) return firingCount;
    return null;
  };

  // Unified Console Layout (Material Design 3 or Apple visionOS Spatial Liquid Glass)
  const isApple = resolvedDesign === "apple";
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    if (!isApple) {
      el.style.transform = "";
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || window.innerWidth < 1024) {
      el.style.transform = "";
      return;
    }

    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let rafId = 0;

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      targetX = (e.clientX / window.innerWidth - 0.5) * 2;
      targetY = (e.clientY / window.innerHeight - 0.5) * 2;
    };

    const onLeave = () => {
      targetX = 0;
      targetY = 0;
    };

    const tick = () => {
      curX += (targetX - curX) * 0.05;
      curY += (targetY - curY) * 0.05;
      el.style.transform = `rotateY(${(curX * 1.1).toFixed(3)}deg) rotateX(${(-curY * 0.85).toFixed(3)}deg) translate3d(${(-curX * 4).toFixed(2)}px, ${(-curY * 3).toFixed(2)}px, 0)`;
      rafId = requestAnimationFrame(tick);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("mouseleave", onLeave);
      el.style.transform = "";
    };
  }, [isApple]);

  return (
    <div
      className="min-h-dvh w-full bg-background text-foreground"
      style={isApple ? { perspective: "1800px" } : undefined}
    >
      <div
        ref={stageRef}
        className="flex min-h-dvh w-full will-change-transform"
      >
      {/* Desktop Navigation Drawer (M3 Tonal or Apple Floating Liquid Glass) */}
      <aside
        className={`hidden shrink-0 flex-col transition-[width] duration-200 lg:flex ${
          isApple
            ? "apple-glass sticky top-4 my-4 ml-4 h-[calc(100vh-2rem)] rounded-2xl border border-white/65 dark:border-white/15"
            : "border-r border-border bg-[var(--md-sys-color-surface-container)]"
        } ${sidebarCollapsed ? "w-16" : "w-60"}`}
      >
        <div className="flex h-12 items-center justify-between border-b border-border px-3">
          {!sidebarCollapsed ? (
            <button
              type="button"
              onClick={() => onDomainChange("overview")}
              className="flex min-w-0 items-center gap-2.5 text-left"
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-card shadow-xs ring-1 ring-border">
                <BeaconLogo className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-foreground">
                  {site.site_name || "Beacon"}
                </div>
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onDomainChange("overview")}
              className="mx-auto flex h-7 w-7 items-center justify-center rounded-md bg-card shadow-xs ring-1 ring-border"
              title={site.site_name || "Beacon 观测台"}
            >
              <BeaconLogo className="h-4 w-4" />
            </button>
          )}
          {!sidebarCollapsed && (
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={checkingUpdate}
                onClick={() => void handleCheckUpdate()}
                className="relative h-7 w-7 text-muted-foreground hover:text-foreground"
                title={latestRelease && isAgentOutdated(appVer, latestRelease.version) ? `发现新版本 ${latestRelease.version}，点击查看` : "检查更新"}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
                {latestRelease && isAgentOutdated(appVer, latestRelease.version) && (
                  <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary" />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onToggleSidebar}
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                title="收起侧边栏"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>

        {sidebarCollapsed && (
          <div className="flex flex-col items-center gap-1 border-b border-border py-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onToggleSidebar}
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              title="展开侧边栏"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
              className="relative h-7 w-7 text-muted-foreground hover:text-foreground"
              title="检查更新"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
              {latestRelease && isAgentOutdated(appVer, latestRelease.version) && (
                <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary" />
              )}
            </Button>
          </div>
        )}

        <nav className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3" aria-label="控制台导航">
          {NAV_GROUPS.map((groupKey) => {
            const items = NAV_ITEMS.filter((i) => i.groupKey === groupKey);
            return (
              <div key={groupKey} className="space-y-1">
                {!sidebarCollapsed && (
                  <div className="px-2 pb-1 text-xs font-medium text-text-muted">
                    {t(groupKey)}
                  </div>
                )}
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = domain === item.id;
                  const badgeVal = getNavBadge(item.id);
                  const itemLabel = t(item.labelKey);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={sidebarCollapsed ? itemLabel : undefined}
                      onClick={() => onDomainChange(item.id)}
                      className={`group flex w-full items-center justify-between whitespace-nowrap rounded-full px-3 py-2 text-sm transition-colors duration-150 ${
                        active
                          ? isApple
                            ? "bg-white/90 font-semibold text-primary shadow-sm dark:bg-white/15"
                            : "bg-primary-container font-semibold text-on-primary-container"
                          : "text-muted-foreground hover:bg-[var(--md-sys-color-surface-container-high)] hover:text-foreground"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? "text-on-primary-container" : "text-muted-foreground group-hover:text-foreground"
                          }`}
                        />
                        {!sidebarCollapsed && (
                          <span className="truncate">{itemLabel}</span>
                        )}
                      </span>
                      {!sidebarCollapsed && badgeVal !== null && (
                        <Badge
                          variant={
                            item.id === "alerting" && firingCount > 0
                              ? "destructive"
                              : "secondary"
                          }
                          className={`h-5 shrink-0 rounded-full px-2 font-mono-num text-xs font-medium ${
                            active && !(item.id === "alerting" && firingCount > 0)
                              ? "bg-card/80 text-on-primary-container"
                              : ""
                          }`}
                        >
                          {badgeVal}
                        </Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Footer: Public Status Link + Admin & Version */}
        <div className="space-y-2 border-t border-border p-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onNavigateSurface("public")}
            className={`w-full justify-between whitespace-nowrap rounded-full border-border bg-card text-xs text-foreground hover:bg-surface ${
              sidebarCollapsed ? "px-0 justify-center" : "px-3"
            }`}
            title="查看公开状态页"
          >
            {!sidebarCollapsed && <span>查看公开状态页</span>}
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </Button>

          {!sidebarCollapsed ? (
            <div className="flex items-center justify-between rounded-md px-2 py-1 text-xs text-muted-foreground">
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">
                  {adminUsername || "admin"}
                </div>
                <div className="font-mono-num text-xs text-text-muted">
                  {appVer
                    ? appVer.startsWith("v") || appVer === "dev"
                      ? appVer
                      : `v${appVer}`
                    : "dev"}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onLogout}
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-error"
                title="退出登录"
              >
                <LogOut className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onLogout}
              className="mx-auto flex h-8 w-8 text-muted-foreground hover:text-error"
              title="退出登录"
            >
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top App Bar (M3 Sticky or Apple Floating Liquid Glass Pill) */}
        <header
          className={`apple-glass sticky z-30 flex h-14 shrink-0 items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 ${
            isApple
              ? "top-3 mx-3 mt-3 rounded-full border border-white/65 dark:border-white/15 sm:top-4 sm:mx-6 sm:mt-4"
              : "top-0 border-b border-border"
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border lg:hidden">
              <BeaconLogo className="h-4 w-4" />
            </div>
            <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-sm">
              <span className="hidden text-muted-foreground sm:inline">{t("topbar.console")}</span>
              <span className="hidden text-text-muted sm:inline">/</span>
              <span className="truncate font-semibold text-foreground">{t(currentNav.labelKey)}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {onOpenCommandPalette && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={onOpenCommandPalette}
                className="h-9 w-9 rounded-full border-border bg-card sm:hidden"
                title="搜索节点或命令"
                aria-label="搜索节点或命令"
              >
                <Search className="h-4 w-4" />
              </Button>
            )}

            <div className="relative hidden w-48 sm:block md:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t("topbar.search")}
                className="h-8 rounded-full border-transparent bg-[var(--md-sys-color-surface-container-high)]/75 pl-8 pr-11 text-xs focus:border-primary/40 focus:bg-card"
              />
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title="打开全局命令面板 (⌘K)"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full border border-border bg-card px-1.5 py-0.5 font-mono-num text-[11px] text-muted-foreground transition-colors hover:bg-surface-dim hover:text-foreground"
              >
                ⌘K
              </button>
            </div>

            {/* Single WS Status Pill */}
            <div
              className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-2.5 text-xs sm:h-8 sm:px-3"
              title={wsConnected ? "WebSocket 实时推送正常" : "实时通道重连中"}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  wsConnected ? "beacon-live-dot bg-success text-success" : "bg-error"
                }`}
              />
              <span className="hidden text-muted-foreground sm:inline">
                {wsConnected ? "实时连接" : "重连中"}
              </span>
            </div>

            {onCycleDesignPref && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onCycleDesignPref}
                className="h-9 gap-1.5 whitespace-nowrap rounded-full border-border bg-card px-2.5 text-xs sm:h-8 sm:px-3"
                title={`浏览器内核: ${browserLabel || "自动"} · 点击切换（自动 / Material 3 极简 / Apple 空间玻璃）`}
              >
                <Layers className="h-3.5 w-3.5 text-primary" />
                <span className="hidden md:inline">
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
              className="h-9 rounded-full border-border bg-card px-2.5 font-mono-num text-xs sm:h-8"
              title={locale === "zh-CN" ? "Switch to English" : "切换为简体中文"}
            >
              {locale === "zh-CN" ? "EN" : "中"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={onToggleDark}
              className="h-9 w-9 rounded-full border-border bg-card sm:h-8 sm:w-8"
              title={dark ? "切换浅色模式" : "切换暗色模式"}
              aria-label={dark ? "切换浅色模式" : "切换暗色模式"}
            >
              {dark ? <Sun className="h-4 w-4 sm:h-3.5 sm:w-3.5" /> : <Moon className="h-4 w-4 sm:h-3.5 sm:w-3.5" />}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => onNavigateSurface("public")}
              className="hidden h-8 w-8 rounded-full border-border bg-card sm:inline-flex lg:hidden"
              title="查看公开状态页"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={() => onDomainChange("enroll")}
              className="h-9 gap-1 whitespace-nowrap rounded-full bg-primary px-3 text-xs font-medium text-on-primary hover:bg-primary-hover sm:h-8 sm:px-3.5"
              title="接入节点"
            >
              <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              <span className="hidden sm:inline">接入节点</span>
            </Button>
          </div>
        </header>

        {/* Main Scroll Canvas */}
        <main className="flex-1 p-3.5 pb-[calc(5.25rem+env(safe-area-inset-bottom))] sm:p-6 lg:pb-6">
          <div className="mx-auto max-w-[1600px]">{children}</div>
        </main>

        {/* Mobile Bottom Navigation Bar */}
        <nav
          aria-label="移动端主导航"
          className={`fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t px-1 pt-1.5 pb-[max(0.45rem,env(safe-area-inset-bottom))] lg:hidden ${
            isApple
              ? "apple-glass border-white/50 dark:border-white/15"
              : "border-border bg-[var(--md-sys-color-surface-container)]"
          }`}
        >
          {(["overview", "fleet", "probes", "alerting"] as const).map((id) => {
            const item = NAV_ITEMS.find((n) => n.id === id)!;
            const Icon = item.icon;
            const active = domain === id;
            const showFiringBadge = id === "alerting" && firingCount > 0;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onDomainChange(id)}
                className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[11px] transition-colors"
              >
                <span
                  className={`relative flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                    active
                      ? isApple
                        ? "bg-white/90 text-primary shadow-xs dark:bg-white/15"
                        : "bg-primary-container text-on-primary-container"
                      : "text-muted-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {showFiringBadge && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-error px-1 font-mono-num text-[10px] font-semibold text-white">
                      {firingCount > 99 ? "99+" : firingCount}
                    </span>
                  )}
                </span>
                <span
                  className={
                    active
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {t(item.shortLabelKey)}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[11px] transition-colors"
          >
            <span
              className={`relative flex h-7 w-12 items-center justify-center rounded-full transition-colors ${
                (["enroll", "security", "audit", "system"] as Domain[]).includes(domain)
                  ? isApple
                    ? "bg-white/90 text-primary shadow-xs dark:bg-white/15"
                    : "bg-primary-container text-on-primary-container"
                  : "text-muted-foreground"
              }`}
            >
              <Menu className="h-4 w-4" />
              {latestRelease && isAgentOutdated(appVer, latestRelease.version) && (
                <span className="absolute right-2.5 top-1 h-2 w-2 rounded-full bg-primary" />
              )}
            </span>
            <span
              className={
                (["enroll", "security", "audit", "system"] as Domain[]).includes(domain)
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground"
              }
            >
              更多
            </span>
          </button>
        </nav>

        {/* Mobile More Navigation Sheet */}
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent
            side="bottom"
            className="max-h-[85dvh] rounded-t-3xl border-t border-border p-0 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <SheetHeader className="border-b border-border px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                  <BeaconLogo className="h-4 w-4" />
                </div>
                <div className="min-w-0 text-left">
                  <SheetTitle className="truncate text-sm font-semibold">
                    {site.site_name || "Beacon 观测台"}
                  </SheetTitle>
                  <SheetDescription className="font-mono-num text-xs">
                    {adminUsername || "admin"} ·{" "}
                    {appVer
                      ? appVer.startsWith("v") || appVer === "dev"
                        ? appVer
                        : `v${appVer}`
                      : "dev"}
                  </SheetDescription>
                </div>
              </div>
            </SheetHeader>

            <div className="space-y-4 overflow-y-auto px-4 py-4">
              {NAV_GROUPS.map((groupKey) => {
                const items = NAV_ITEMS.filter((i) => i.groupKey === groupKey);
                return (
                  <div key={groupKey} className="space-y-1.5">
                    <div className="px-1 text-xs font-medium text-text-muted">{t(groupKey)}</div>
                    <div className="grid grid-cols-2 gap-2">
                      {items.map((item) => {
                        const Icon = item.icon;
                        const active = domain === item.id;
                        const badgeVal = getNavBadge(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              onDomainChange(item.id);
                              setMobileNavOpen(false);
                            }}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                              active
                                ? "border-primary/40 bg-primary-container font-semibold text-on-primary-container"
                                : "border-border bg-surface/60 text-foreground hover:bg-surface"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Icon className="h-4 w-4 shrink-0" />
                              <span className="truncate">{t(item.labelKey)}</span>
                            </span>
                            {badgeVal !== null && (
                              <Badge
                                variant={
                                  item.id === "alerting" && firingCount > 0
                                    ? "destructive"
                                    : "secondary"
                                }
                                className="h-5 rounded-full px-1.5 font-mono-num text-[11px]"
                              >
                                {badgeVal}
                              </Badge>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              <div className="grid grid-cols-3 gap-2 border-t border-border pt-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMobileNavOpen(false);
                    onNavigateSurface("public");
                  }}
                  className="h-9 gap-1.5 rounded-xl text-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>公开页</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={checkingUpdate}
                  onClick={() => {
                    setMobileNavOpen(false);
                    void handleCheckUpdate();
                  }}
                  className="relative h-9 gap-1.5 rounded-xl text-xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
                  <span>检查更新</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMobileNavOpen(false);
                    onLogout();
                  }}
                  className="h-9 gap-1.5 rounded-xl border-error/30 text-xs text-error hover:bg-error/10"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>退出</span>
                </Button>
              </div>
            </div>
          </SheetContent>
        </Sheet>
      </div>

      <Dialog open={updateDialogOpen} onOpenChange={setUpdateDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span>
                {upgradePhase === "restarting"
                  ? "正在重启服务端"
                  : upgradePhase === "downloading"
                    ? "正在自动更新"
                    : "发现新版本"}
              </span>
              {latestRelease && (
                <Badge variant="secondary" className="font-mono-num text-xs bg-primary/15 text-primary">
                  {latestRelease.version}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="font-mono-num text-xs">
              当前服务端版本 {appVer}
              {latestRelease?.published_at
                ? ` · 发布于 ${new Date(latestRelease.published_at).toLocaleString("zh-CN")}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {latestRelease && (
            <div className="space-y-3 px-5 py-3 text-xs">
              {upgradePhase === "downloading" && (
                <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-foreground">
                  <RefreshCw className="size-4 shrink-0 animate-spin text-primary" />
                  <span>正在自动下载并校验最新版二进制文件，请稍候…</span>
                </div>
              )}
              {upgradePhase === "restarting" && (
                <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success/5 px-3 py-2.5 text-foreground">
                  <RefreshCw className="size-4 shrink-0 animate-spin text-success" />
                  <span>新版二进制已安装，服务端正在重启，即将自动刷新页面…</span>
                </div>
              )}
              {upgradePhase === "error" && (
                <>
                  <div className="rounded-md border border-error/30 bg-error/5 px-3 py-2 text-error">
                    自动升级失败：{upgradeError || "未知错误"}
                  </div>
                  <div className="text-muted-foreground">
                    可在控制面服务器手动执行以下命令完成升级：
                  </div>
                  <div className="flex items-center gap-2 rounded border border-border bg-surface/60 px-2.5 py-2">
                    <code className="min-w-0 flex-1 overflow-x-auto font-mono-num text-xs">
                      {`sh install.sh server --version ${latestRelease.version}`}
                    </code>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const cmd = `sh install.sh server --version ${latestRelease.version}`;
                        void copyToClipboard(cmd).then((ok) => {
                          if (!ok) {
                            toast.error("复制失败，请手动选中命令复制");
                            return;
                          }
                          setCopiedUpgradeCmd(true);
                          toast.success("升级命令已复制到剪贴板");
                          setTimeout(() => setCopiedUpgradeCmd(false), 1800);
                        });
                      }}
                    >
                      {copiedUpgradeCmd ? (
                        <Check className="size-3.5 text-success" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      <span>{copiedUpgradeCmd ? "已复制" : "复制"}</span>
                    </Button>
                  </div>
                </>
              )}
              {latestRelease.html_url && (
                <a
                  href={latestRelease.html_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  <span>查看 GitHub Release 详情</span>
                  <ExternalLink className="size-3" />
                </a>
              )}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={upgradePhase === "downloading" || upgradePhase === "restarting"}
              onClick={() => setUpdateDialogOpen(false)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </div>
  );
}

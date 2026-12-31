import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Activity,
  AlertTriangle,
  BellRing,
  Check,
  Copy,
  ExternalLink,
  Globe,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";
import { MotionConfig, motion } from "motion/react";
import { toast } from "@/components/ui/sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { BorderBeam } from "@/components/ui/border-beam";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LangRegion } from "@/components/ui/lang-region";
import { PageShell } from "@/components/ui/page-shell";
import StatusMark from "@/components/ui/react-bits/StatusMark";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { fetchBootstrap, fetchLatestRelease, upgradeServer } from "../api/client";
import { useI18n } from "../i18n";
import type { LatestReleaseInfo, SiteSettings } from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import type { ColorPaletteId } from "../utils/colorPalette";
import { copyToClipboard } from "../utils/clipboard";
import { isAgentOutdated } from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";
import { PaletteSwitcher } from "./PaletteSwitcher";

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
  colorPalette?: ColorPaletteId;
  onSelectColorPalette?: (next: ColorPaletteId) => void;
  onOpenThemeStudio?: () => void;
  dark: boolean;
  onToggleDark: () => void;
  wsConnected: boolean;
  livePaused?: boolean;
  onToggleLivePaused?: () => void;
  appVer: string;
  adminUsername: string;
  nodeCount: number;
  probeCount: number;
  firingCount: number;
  searchQuery?: string;
  onSearchChange?: (q: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onOpenCommandPalette?: () => void;
  onNavigateSurface: (next: SurfaceMode) => void;
  onLogout: () => void;
  topBanner?: ReactNode;
  topBannerLabel?: string;
  rightPanel?: ReactNode;
  children: ReactNode;
}

interface NavItem {
  id: Domain;
  labelKey: string;
  shortLabelKey: string;
  groupKey: "nav.group.monitor" | "nav.group.manage";
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: "overview", labelKey: "nav.overview", shortLabelKey: "nav.overview.short", groupKey: "nav.group.monitor", icon: LayoutDashboard },
  { id: "fleet", labelKey: "nav.fleet", shortLabelKey: "nav.fleet.short", groupKey: "nav.group.monitor", icon: Server },
  { id: "probes", labelKey: "nav.probes", shortLabelKey: "nav.probes.short", groupKey: "nav.group.monitor", icon: Activity },
  { id: "alerting", labelKey: "nav.alerting", shortLabelKey: "nav.alerting.short", groupKey: "nav.group.monitor", icon: BellRing },
  { id: "enroll", labelKey: "nav.enroll", shortLabelKey: "nav.enroll.short", groupKey: "nav.group.manage", icon: Terminal },
  { id: "security", labelKey: "nav.security", shortLabelKey: "nav.security.short", groupKey: "nav.group.manage", icon: KeyRound },
  { id: "audit", labelKey: "nav.audit", shortLabelKey: "nav.audit.short", groupKey: "nav.group.manage", icon: History },
  { id: "system", labelKey: "nav.system", shortLabelKey: "nav.system.short", groupKey: "nav.group.manage", icon: Settings2 },
];

const NAV_GROUPS: Array<"nav.group.monitor" | "nav.group.manage"> = [
  "nav.group.monitor",
  "nav.group.manage",
];

function formatAppVersion(appVer: string): string {
  if (!appVer) return "dev";
  return appVer.startsWith("v") || appVer === "dev" ? appVer : `v${appVer}`;
}

interface SidebarContentProps {
  compact: boolean;
  pillLayoutId: string;
  showCollapseToggle: boolean;
  isApple: boolean;
  siteName: string;
  domain: Domain;
  firingCount: number;
  adminUsername: string;
  appVer: string;
  hasUpdate: boolean;
  latestVersion?: string;
  checkingUpdate: boolean;
  autoCollapsedByDock?: boolean;
  getNavBadge: (id: Domain) => number | null;
  onDomainChange: (d: Domain) => void;
  onToggleCollapse?: () => void;
  onCheckUpdate: () => void;
  onOpenPublic: () => void;
  onLogout: () => void;
  t: (key: string) => string;
}

function SidebarContent({
  compact,
  pillLayoutId,
  showCollapseToggle,
  isApple,
  siteName,
  domain,
  firingCount,
  adminUsername,
  appVer,
  hasUpdate,
  latestVersion,
  checkingUpdate,
  autoCollapsedByDock = false,
  getNavBadge,
  onDomainChange,
  onToggleCollapse,
  onCheckUpdate,
  onOpenPublic,
  onLogout,
  t,
}: SidebarContentProps) {
  const dividerClass = isApple
    ? "border-white/40 dark:border-white/10"
    : "border-border";
  const versionLabel = formatAppVersion(appVer);
  const updateTooltip = hasUpdate && latestVersion
    ? `${t("topbar.updateNewTitle")} ${latestVersion}${t("topbar.updateNewTitleSuffix")}`
    : `${t("sidebar.checkUpdate")} (${versionLabel})`;

  return (
    <>
      {/* Fixed h-14 header in both expanded & collapsed modes to prevent nav jump */}
      <div
        className={`flex min-h-14 shrink-0 items-center border-b py-1.5 ${dividerClass} ${
          compact ? "justify-center px-2" : "justify-between gap-2 px-3"
        }`}
      >
        {!compact ? (
          <button
            type="button"
            onClick={() => onDomainChange("overview")}
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-card shadow-xs ring-1 ring-border">
              <BeaconLogo className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="whitespace-normal break-words text-sm font-semibold text-foreground">
                {siteName || "Beacon"}
              </div>
            </div>
          </button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onDomainChange("overview")}
                aria-label={siteName || "Beacon"}
                className="flex h-8 w-8 items-center justify-center rounded-lg bg-card shadow-xs ring-1 ring-border transition-transform hover:scale-105"
              >
                <BeaconLogo className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{siteName || "Beacon"}</TooltipContent>
          </Tooltip>
        )}

        {!compact && showCollapseToggle && onToggleCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onToggleCollapse}
                aria-label={t("sidebar.collapse")}
                aria-expanded={!compact}
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{t("sidebar.collapse")}</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Unified Navigation Groups (4 / 4 balanced) */}
      <nav
        className={`flex flex-1 flex-col overflow-y-auto py-3 ${
          compact ? "items-center gap-2 px-2" : "gap-4 px-2.5"
        }`}
        aria-label={t("sidebar.navAria")}
      >
        {NAV_GROUPS.map((groupKey, groupIdx) => {
          const items = NAV_ITEMS.filter((i) => i.groupKey === groupKey);
          return (
            <div
              key={groupKey}
              className={`flex flex-col ${compact ? "w-full items-center gap-1.5" : "gap-1"}`}
            >
              {!compact ? (
                <div
                  className={`px-2.5 pb-1 ${
                    isApple
                      ? "text-[11px] font-semibold text-muted-foreground"
                      : "text-[11px] font-semibold uppercase tracking-wider text-text-muted"
                  }`}
                >
                  {t(groupKey)}
                </div>
              ) : (
                groupIdx > 0 && (
                  <div className={`my-1 w-6 border-t ${dividerClass}`} aria-hidden="true" />
                )
              )}

              {items.map((item) => {
                const Icon = item.icon;
                const active = domain === item.id;
                const badgeVal = getNavBadge(item.id);
                const isFiringAlert = item.id === "alerting" && firingCount > 0;
                const itemLabel = t(item.labelKey);

                const buttonEl = (
                  <button
                    key={compact ? undefined : item.id}
                    type="button"
                    aria-label={compact ? itemLabel : undefined}
                    aria-current={active ? "page" : undefined}
                    onClick={() => onDomainChange(item.id)}
                    className={`group relative flex items-center whitespace-nowrap text-sm transition-colors duration-150 ${
                      compact
                        ? "h-9 w-11 justify-center px-0"
                        : "w-full justify-between px-3 py-2"
                    } ${
                      compact
                        ? "rounded-full"
                        : isApple
                          ? "rounded-xl"
                          : "rounded-full"
                    } ${
                      active
                        ? isApple
                          ? "font-semibold text-primary"
                          : "font-semibold text-on-primary-container"
                        : isApple
                          ? "text-muted-foreground hover:bg-white/45 hover:text-foreground dark:hover:bg-white/10"
                          : "text-muted-foreground hover:bg-[var(--md-sys-color-surface-container-high)] hover:text-foreground"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId={pillLayoutId}
                        transition={{ type: "spring", stiffness: 420, damping: 32 }}
                        className={`pointer-events-none absolute inset-0 ${
                          compact
                            ? isApple
                              ? "rounded-full bg-white/90 shadow-sm ring-1 ring-black/5 dark:bg-white/15 dark:ring-white/10"
                              : "rounded-full bg-primary-container"
                            : isApple
                              ? "rounded-xl bg-white/90 shadow-[0_2px_8px_-2px_rgba(15,23,42,0.12)] ring-1 ring-black/5 dark:bg-white/14 dark:ring-white/10"
                              : "rounded-full bg-primary-container"
                        }`}
                      />
                    )}
                    <span className="relative z-10 flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active
                            ? isApple
                              ? "text-primary"
                              : "text-on-primary-container"
                            : "text-muted-foreground group-hover:text-foreground"
                        }`}
                      />
                      {!compact && <span className="whitespace-normal break-words text-left">{itemLabel}</span>}
                    </span>

                    {compact && isFiringAlert && (
                      <span
                        className="absolute right-1.5 top-1.5 z-20 flex h-2 w-2 rounded-full bg-error ring-2 ring-background/80"
                        aria-hidden="true"
                      />
                    )}

                    {!compact && badgeVal !== null && (
                      isFiringAlert ? (
                        <Badge
                          variant="destructive"
                          className="relative z-10 h-5 shrink-0 rounded-full px-1.5 font-mono-num text-[11px] font-semibold"
                        >
                          {badgeVal > 99 ? "99+" : badgeVal}
                        </Badge>
                      ) : (
                        <span
                          className={`relative z-10 shrink-0 font-mono-num text-[11px] font-medium tabular-nums ${
                            active
                              ? isApple
                                ? "text-primary/80"
                                : "text-on-primary-container/80"
                              : "text-muted-foreground"
                          }`}
                        >
                          {badgeVal}
                        </span>
                      )
                    )}
                  </button>
                );

                if (!compact) return buttonEl;

                return (
                  <Tooltip key={item.id}>
                    <TooltipTrigger asChild>{buttonEl}</TooltipTrigger>
                    <TooltipContent side="right" className="flex items-center gap-1.5 font-medium">
                      <span>{itemLabel}</span>
                      {badgeVal !== null && (
                        <span
                          className={`font-mono-num text-[11px] ${
                            isFiringAlert ? "font-semibold text-error" : "text-muted-foreground"
                          }`}
                        >
                          {badgeVal > 99 ? "99+" : badgeVal}
                        </span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Footer: Public Status + Version/Update + (Expand on desktop rail) + Logout */}
      <div
        className={`flex shrink-0 flex-col border-t ${dividerClass} ${
          compact ? "w-full items-center gap-1.5 py-2.5" : "gap-1.5 p-2.5"
        }`}
      >
        {!compact ? (
          <>
            <button
              type="button"
              onClick={onOpenPublic}
              className={`flex h-8 w-full items-center justify-between whitespace-nowrap px-2.5 text-xs font-medium text-foreground transition-colors ${
                isApple
                  ? "rounded-xl hover:bg-white/45 dark:hover:bg-white/10"
                  : "rounded-full border border-border bg-card hover:bg-surface"
              }`}
            >
              <span className="truncate">{t("sidebar.publicStatus")}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>

            <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-muted-foreground">
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">
                  {adminUsername || "admin"}
                </div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={onCheckUpdate}
                      className="mt-0.5 inline-flex items-center gap-1.5 rounded-full font-mono-num text-[11px] text-text-muted transition-colors hover:text-foreground disabled:opacity-60"
                    >
                      <span>{versionLabel}</span>
                      {checkingUpdate ? (
                        <RefreshCw className="h-3 w-3 animate-spin text-primary" />
                      ) : hasUpdate ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-1.5 py-0 text-[10px] font-semibold text-primary">
                          <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                          {t("sidebar.updateAvailable")}
                        </span>
                      ) : null}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right">{updateTooltip}</TooltipContent>
                </Tooltip>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={onLogout}
                    aria-label={t("sidebar.logout")}
                    className="h-7 w-7 shrink-0 text-muted-foreground hover:text-error"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{t("sidebar.logout")}</TooltipContent>
              </Tooltip>
            </div>
          </>
        ) : (
          <>
            {showCollapseToggle && onToggleCollapse && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={onToggleCollapse}
                    aria-label={t("sidebar.expand")}
                    aria-expanded={!compact}
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {autoCollapsedByDock ? t("sidebar.autoCollapsedHint") : t("sidebar.expand")}
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={checkingUpdate}
                  onClick={onCheckUpdate}
                  aria-label={updateTooltip}
                  className="relative h-8 w-8 text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
                  {hasUpdate && (
                    <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{updateTooltip}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onOpenPublic}
                  aria-label={t("sidebar.publicStatus")}
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t("sidebar.publicStatus")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onLogout}
                  aria-label={t("sidebar.logout")}
                  className="h-8 w-8 text-muted-foreground hover:text-error"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t("sidebar.logout")}</TooltipContent>
            </Tooltip>
          </>
        )}
      </div>
    </>
  );
}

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
  colorPalette = "rainbow",
  onSelectColorPalette,
  onOpenThemeStudio,
  dark,
  onToggleDark,
  wsConnected,
  livePaused = false,
  onToggleLivePaused,
  appVer,
  adminUsername,
  nodeCount,
  probeCount,
  firingCount,
  onOpenCommandPalette,
  onNavigateSurface,
  onLogout,
  topBanner,
  topBannerLabel,
  rightPanel,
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
  const mobileMoreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [showWsOfflineBanner, setShowWsOfflineBanner] = useState(false);
  const [isNarrowDesktop, setIsNarrowDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 1599px)").matches : false,
  );
  const [manualExpandDuringDock, setManualExpandDuringDock] = useState(false);
  const currentNav = NAV_ITEMS.find((n) => n.id === domain) ?? NAV_ITEMS[0];
  const hasRightPanel = Boolean(rightPanel);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 1599px)");
    const onChange = (e: MediaQueryListEvent) => setIsNarrowDesktop(e.matches);
    setIsNarrowDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!hasRightPanel) {
      setManualExpandDuringDock(false);
    }
  }, [hasRightPanel]);

  const autoCollapsedByDock = hasRightPanel && isNarrowDesktop && !sidebarCollapsed && !manualExpandDuringDock;
  const effectiveDesktopCollapsed = sidebarCollapsed || autoCollapsedByDock;

  const handleDesktopSidebarToggle = () => {
    if (autoCollapsedByDock) {
      setManualExpandDuringDock(true);
      return;
    }
    if (hasRightPanel && isNarrowDesktop && manualExpandDuringDock) {
      setManualExpandDuringDock(false);
      return;
    }
    onToggleSidebar();
  };

  useEffect(() => {
    if (wsConnected) {
      setShowWsOfflineBanner(false);
      return;
    }
    const timer = window.setTimeout(() => setShowWsOfflineBanner(true), 5000);
    return () => window.clearTimeout(timer);
  }, [wsConnected]);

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
    if (id === "fleet" && nodeCount > 0) return nodeCount;
    if (id === "probes" && probeCount > 0) return probeCount;
    if (id === "alerting" && firingCount > 0) return firingCount;
    return null;
  };

  const hasUpdate = Boolean(latestRelease && isAgentOutdated(appVer, latestRelease.version));

  // Unified Console Layout (Material Design 3 or Apple visionOS Spatial Liquid Glass)
  const isApple = resolvedDesign === "apple";

  return (
    <MotionConfig
      reducedMotion="user"
      transition={{ type: "spring", stiffness: 320, damping: 30, mass: 0.9 }}
    >
    <TooltipProvider delayDuration={120}>
    <div className="min-h-dvh w-full bg-background text-foreground">
      <div className="flex min-h-dvh w-full">
      {/* Desktop Navigation Drawer (M3 Tonal Docked vs Apple Floating 24px Liquid Glass) */}
      <LangRegion lang={locale} asChild>
      <aside
        aria-label={t("sidebar.aria.desktop")}
        className={`hidden shrink-0 flex-col transition-[width] duration-200 lg:flex ${
          isApple
            ? "apple-glass sticky top-4 my-4 ml-4 h-[calc(100dvh-2rem)] rounded-[24px] border border-white/75 dark:border-white/15"
            : "sticky top-0 h-dvh border-r border-border bg-[var(--md-sys-color-surface-container)]"
        } ${
          effectiveDesktopCollapsed
            ? "w-16"
            : "w-56"
        }`}
      >
        <SidebarContent
          compact={effectiveDesktopCollapsed}
          pillLayoutId="beacon-desktop-nav-pill"
          showCollapseToggle
          isApple={isApple}
          siteName={site.site_name || "Beacon"}
          domain={domain}
          firingCount={firingCount}
          adminUsername={adminUsername}
          appVer={appVer}
          hasUpdate={hasUpdate}
          latestVersion={latestRelease?.version}
          checkingUpdate={checkingUpdate}
          autoCollapsedByDock={autoCollapsedByDock}
          getNavBadge={getNavBadge}
          onDomainChange={onDomainChange}
          onToggleCollapse={handleDesktopSidebarToggle}
          onCheckUpdate={() => void handleCheckUpdate()}
          onOpenPublic={() => onNavigateSurface("public")}
          onLogout={onLogout}
          t={t}
        />
      </aside>
      </LangRegion>

      {/* Tablet Medium Breakpoint Navigation Rail (768px - 1023px) */}
      <LangRegion lang={locale} asChild>
      <aside
        aria-label={t("sidebar.aria.tablet")}
        className={`hidden w-16 shrink-0 flex-col items-center md:flex lg:hidden ${
          isApple
            ? "apple-glass sticky top-3 my-3 ml-3 h-[calc(100dvh-1.5rem)] rounded-2xl border border-white/65 dark:border-white/15"
            : "sticky top-0 h-dvh border-r border-border bg-[var(--md-sys-color-surface-container)]"
        }`}
      >
        <SidebarContent
          compact
          pillLayoutId="beacon-rail-nav-pill"
          showCollapseToggle={false}
          isApple={isApple}
          siteName={site.site_name || "Beacon"}
          domain={domain}
          firingCount={firingCount}
          adminUsername={adminUsername}
          appVer={appVer}
          hasUpdate={hasUpdate}
          latestVersion={latestRelease?.version}
          checkingUpdate={checkingUpdate}
          getNavBadge={getNavBadge}
          onDomainChange={onDomainChange}
          onCheckUpdate={() => void handleCheckUpdate()}
          onOpenPublic={() => onNavigateSurface("public")}
          onLogout={onLogout}
          t={t}
        />
      </aside>
      </LangRegion>

      {/* Main Content Area */}
      <PageShell
        scrollChrome="console"
        className="flex min-w-0 flex-1 flex-col"
        topBanner={topBanner}
        topBannerLabel={topBannerLabel}
        topBannerLang={locale}
        header={
          <>
        {/* Top App Bar (M3 Solid Tonal Bar vs Apple Floating Liquid Glass Pill) */}
        <LangRegion lang={locale} asChild>
        <header
          className={`sticky z-30 flex min-h-14 h-auto shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:gap-3 ${
            hasRightPanel ? "sm:px-4" : "sm:px-6"
          } ${
            isApple
              ? `apple-glass top-3 mx-3 mt-3 rounded-[28px] border border-white/75 dark:border-white/15 sm:top-4 sm:mt-4 ${
                  hasRightPanel ? "sm:mx-4" : "sm:mx-6"
                }`
              : "top-0 border-b border-border bg-[var(--md-sys-color-surface-container-low)]"
          }`}
        >
          <div className="flex min-w-0 max-w-full items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border md:hidden">
              <BeaconLogo className="h-4 w-4" />
            </div>
            <Breadcrumb className="min-w-0">
              <BreadcrumbList className="flex-wrap gap-1.5 text-sm">
                <BreadcrumbItem
                  className={`hidden shrink-0 whitespace-nowrap ${
                    hasRightPanel ? "2xl:inline-flex" : "xl:inline-flex"
                  }`}
                >
                  <span className="text-muted-foreground">{t("topbar.console")}</span>
                </BreadcrumbItem>
                <BreadcrumbSeparator
                  className={`hidden shrink-0 ${
                    hasRightPanel ? "2xl:list-item" : "xl:list-item"
                  }`}
                />
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="whitespace-normal break-words font-semibold text-foreground">
                    {t(currentNav.labelKey)}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            {onOpenCommandPalette && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={onOpenCommandPalette}
                className={`h-9 w-9 shrink-0 rounded-full border-border bg-card sm:h-8 sm:w-8 ${
                  hasRightPanel ? "2xl:hidden" : "lg:hidden"
                }`}
                title={`${t("topbar.search")} (⌘K)`}
                aria-label={t("topbar.searchAria")}
              >
                <Search className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              </Button>
            )}

            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title={`${t("topbar.searchAria")} (⌘K)`}
                className={`hidden min-h-8 h-auto min-w-0 max-w-full shrink items-center justify-between gap-2 rounded-full border border-border bg-card/85 px-3 py-1 text-left text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-card hover:text-foreground ${
                  hasRightPanel
                    ? "2xl:inline-flex"
                    : "lg:inline-flex"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Search className="h-3.5 w-3.5 shrink-0" />
                  <span className="whitespace-normal break-words">{t("topbar.search")}</span>
                </span>
                <kbd className="shrink-0 rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono-num text-[11px] text-muted-foreground">
                  ⌘K
                </kbd>
              </button>
            )}

            {/* Single WS Status Pill + Live Pause/Resume Toggle */}
            <div className="flex max-w-full shrink items-center gap-1">
              <div
                role="status"
                data-ws-status={wsConnected ? "connected" : "reconnecting"}
                data-live-paused={livePaused ? "true" : undefined}
                className={`flex min-h-9 h-auto max-w-full shrink items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs sm:min-h-8 sm:px-2.5 lg:px-3 ${
                  livePaused
                    ? "border-warning/40 bg-warning/10"
                    : "border-border bg-card"
                }`}
                title={
                  livePaused
                    ? t("topbar.live.pausedTitle")
                    : wsConnected
                      ? t("topbar.ws.okTitle")
                      : t("topbar.ws.reconnectingTitle")
                }
              >
                <StatusMark
                  status={livePaused ? "warning" : wsConnected ? "online" : "running"}
                  size={13}
                  strokeWidth={2.2}
                  color={
                    livePaused
                      ? "var(--warning)"
                      : wsConnected
                        ? "var(--success)"
                        : "var(--warning)"
                  }
                  decorative={true}
                />
                <span
                  className={`${
                    livePaused ? "font-medium text-warning" : "text-muted-foreground"
                  } ${
                    hasRightPanel ? "sr-only 2xl:not-sr-only" : "sr-only lg:not-sr-only"
                  }`}
                >
                  {livePaused
                    ? t("topbar.live.paused")
                    : wsConnected
                      ? t("topbar.ws.ok")
                      : t("topbar.ws.reconnecting")}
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
                  className={`h-9 min-w-9 shrink-0 gap-1.5 rounded-full px-2.5 text-xs sm:h-8 sm:min-w-8 ${
                    livePaused
                      ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/15 hover:text-warning"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {livePaused ? (
                    <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Pause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span
                    className={
                      hasRightPanel ? "sr-only 2xl:not-sr-only" : "sr-only lg:not-sr-only"
                    }
                  >
                    {livePaused ? t("topbar.live.resumeShort") : t("topbar.live.pauseShort")}
                  </span>
                </Button>
              )}
            </div>

            {/* One-Click Color Palette Switcher & Theme Studio (hidden on <sm; compact icon when docked) */}
            {onSelectColorPalette && (
              <div className="hidden min-w-0 max-w-full sm:block">
                <PaletteSwitcher
                  palette={colorPalette}
                  onSelectPalette={onSelectColorPalette}
                  onOpenThemeStudio={onOpenThemeStudio}
                  compact={hasRightPanel}
                />
              </div>
            )}

            {/* Consolidated Display & Preferences Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0 rounded-full border-border bg-card sm:h-8 sm:w-8"
                  title={locale === "en-US" ? "Display & Preferences" : "显示与偏好设置"}
                  aria-label={locale === "en-US" ? "Display & Preferences" : "显示与偏好设置"}
                >
                  <SlidersHorizontal className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <LangRegion lang={locale} asChild>
              <DropdownMenuContent align="end" className="w-56 text-xs">
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                  {locale === "en-US" ? "Display & Preferences" : "显示与偏好"}
                </DropdownMenuLabel>
                {onOpenThemeStudio && (
                  <DropdownMenuItem onClick={onOpenThemeStudio}>
                    <Sparkles className="size-3.5 text-primary" />
                    <span>
                      {locale === "en-US"
                        ? "Theme Studio (Rainbow / Allo)"
                        : "主题工作台（彩虹 / Allo 字体）"}
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={onToggleDark}>
                  {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                  <span>
                    {dark ? t("topbar.theme.switchToLight") : t("topbar.theme.switchToDark")}
                  </span>
                </DropdownMenuItem>
                {onCycleDesignPref && (
                  <DropdownMenuItem
                    onClick={onCycleDesignPref}
                    title={
                      locale === "en-US"
                        ? `Browser engine: ${browserLabel || "Auto"}`
                        : `浏览器内核: ${browserLabel || "自动"}`
                    }
                  >
                    <Layers className="size-3.5 text-primary" />
                    <span>
                      {locale === "en-US" ? "Style: " : "风格："}
                      {designPref === "auto"
                        ? `${locale === "en-US" ? "Auto" : "自动"} (${resolvedDesign === "apple" ? "LiquidGlass" : "M3"})`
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
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onNavigateSurface("public")}>
                  <ExternalLink className="size-3.5" />
                  <span>{t("topbar.publicPage")}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
              </LangRegion>
            </DropdownMenu>

            <Button
              type="button"
              size="sm"
              onClick={() => onDomainChange("enroll")}
              className={`min-h-9 h-auto max-w-full shrink gap-1 rounded-full bg-primary p-0 text-xs font-medium text-on-primary hover:bg-primary-hover sm:min-h-8 sm:py-1 ${
                hasRightPanel ? "w-9 sm:w-8 2xl:w-auto 2xl:px-3.5" : "w-9 sm:w-auto sm:px-3.5"
              }`}
              title={t("topbar.enroll")}
              aria-label={t("topbar.enroll")}
            >
              <Plus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              <span className={`hidden ${hasRightPanel ? "2xl:inline" : "sm:inline"}`}>
                {t("topbar.enroll")}
              </span>
            </Button>
          </div>
        </header>
        </LangRegion>

        {showWsOfflineBanner && (
          <LangRegion lang={locale} asChild>
          <div
            role="region"
            aria-label={t("landmark.connectionStatus")}
            className="animate-beacon-enter mx-3 mt-2 sm:mx-6"
          >
            <Alert
              variant="warning"
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-xs [&>svg]:translate-y-0"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <AlertDescription className="col-start-auto text-xs text-warning">
                  {t("topbar.ws.disconnectedBanner")}
                </AlertDescription>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => window.location.reload()}
                className="h-6 rounded-full border-warning/40 bg-card/80 px-2.5 text-[11px] text-warning hover:bg-warning/15"
              >
                {t("topbar.ws.reload")}
              </Button>
            </Alert>
          </div>
          </LangRegion>
        )}
          </>
        }
        mainClassName="flex-1 p-3.5 pb-[calc(5.75rem+env(safe-area-inset-bottom))] sm:p-6 md:pb-6"
        afterMain={
          <Drawer open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        {/* Mobile Bottom Navigation Bar (<768px) */}
        <LangRegion lang={locale} asChild>
        <nav
          aria-label={t("nav.mobilePrimaryAria")}
          className={isApple
            ? "apple-glass fixed inset-x-4 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex items-center justify-around rounded-[28px] border border-white/75 px-2 py-1.5 shadow-xl dark:border-white/15 md:hidden"
            : "fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-border bg-[var(--md-sys-color-surface-container)] px-1 pt-1.5 pb-[max(0.45rem,env(safe-area-inset-bottom))] md:hidden"}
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
                aria-current={active ? "page" : undefined}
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
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-error px-1 font-mono-num text-[10px] font-semibold text-on-error">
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
          <DrawerTrigger asChild>
            <button
              ref={mobileMoreBtnRef}
              type="button"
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
                {hasUpdate && (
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
                {t("nav.more")}
              </span>
            </button>
          </DrawerTrigger>
        </nav>
        </LangRegion>

        {/* Mobile More Navigation Drawer (Vaul swipe-to-dismiss) */}
          <LangRegion lang={locale} asChild>
          <DrawerContent
            onCloseAutoFocus={(event) => {
              const target = mobileMoreBtnRef.current;
              if (!target || !target.isConnected) return;
              event.preventDefault();
              target.focus();
              if (
                typeof window !== "undefined" &&
                typeof window.requestAnimationFrame === "function"
              ) {
                window.requestAnimationFrame(() => {
                  if (target.isConnected && document.activeElement !== target) {
                    target.focus();
                  }
                });
              }
            }}
            className="max-h-[85dvh] pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <DrawerHeader className="border-b border-border py-3 pl-5 pr-12 text-left">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                  <BeaconLogo className="h-4 w-4" />
                </div>
                <div className="min-w-0 text-left">
                  <DrawerTitle className="truncate text-sm font-semibold">
                    {site.site_name || t("nav.brandTitle")}
                  </DrawerTitle>
                  <DrawerDescription className="font-mono-num text-xs">
                    {adminUsername || "admin"} · {formatAppVersion(appVer)}
                  </DrawerDescription>
                </div>
              </div>
            </DrawerHeader>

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
                            aria-current={active ? "page" : undefined}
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
                              item.id === "alerting" && firingCount > 0 ? (
                                <Badge
                                  variant="destructive"
                                  className="h-5 rounded-full px-1.5 font-mono-num text-[11px]"
                                >
                                  {badgeVal > 99 ? "99+" : badgeVal}
                                </Badge>
                              ) : (
                                <span className="font-mono-num text-[11px] font-medium text-muted-foreground">
                                  {badgeVal}
                                </span>
                              )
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
                  <span>{t("sidebar.publicStatus.short")}</span>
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
                  <span>{t("sidebar.checkUpdate.short")}</span>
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
                  <span>{t("sidebar.logout.short")}</span>
                </Button>
              </div>
            </div>
          </DrawerContent>
          </LangRegion>
        </Drawer>
        }
      >
        <div className="mx-auto max-w-[1600px]">{children}</div>
      </PageShell>
      {rightPanel}

      <Dialog
        open={updateDialogOpen}
        onOpenChange={(open) => {
          if (!open && (upgradePhase === "downloading" || upgradePhase === "restarting")) {
            return;
          }
          setUpdateDialogOpen(open);
        }}
      >
        <LangRegion lang="zh-CN" asChild>
        <DialogContent
          className="max-w-md"
          showCloseButton={upgradePhase !== "downloading" && upgradePhase !== "restarting"}
        >
          {(upgradePhase === "downloading" || upgradePhase === "restarting") && (
            <BorderBeam
              size={100}
              duration={5}
              colorFrom="#22c55e"
              colorTo="#3b82f6"
              borderWidth={1.5}
            />
          )}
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
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-foreground"
                >
                  <RefreshCw className="size-4 shrink-0 animate-spin text-primary" />
                  <span>正在自动下载并校验最新版二进制文件，请稍候…</span>
                </div>
              )}
              {upgradePhase === "restarting" && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 rounded-md border border-success/30 bg-success/5 px-3 py-2.5 text-foreground"
                >
                  <RefreshCw className="size-4 shrink-0 animate-spin text-success" />
                  <span>新版二进制已安装，服务端正在重启，即将自动刷新页面…</span>
                </div>
              )}
              {upgradePhase === "error" && (
                <>
                  <div
                    role="alert"
                    className="rounded-md border border-error/30 bg-error/5 px-3 py-2 text-error"
                  >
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
        </LangRegion>
      </Dialog>
      </div>
    </div>
    </TooltipProvider>
    </MotionConfig>
  );
}

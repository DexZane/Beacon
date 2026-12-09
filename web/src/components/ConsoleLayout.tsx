import { useState, type ReactNode, type RefObject } from "react";
import {
  Activity,
  BellRing,
  Check,
  Copy,
  ExternalLink,
  Layers,
  LayoutDashboard,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Sparkles,
  Sun,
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
import { Separator } from "@/components/ui/separator";
import { fetchBootstrap, fetchLatestRelease, upgradeServer } from "../api/client";
import type { LatestReleaseInfo, SiteSettings } from "../types/contract";
import { copyToClipboard } from "../utils/clipboard";
import { isAgentOutdated } from "../utils/format";
import { BeaconLogo } from "./BeaconLogo";

export type Domain = "overview" | "fleet" | "probes" | "alerting" | "system";
export type SurfaceMode = "console" | "public";
export type ConsoleStyle = "minimal" | "spatial";

interface ConsoleLayoutProps {
  site: SiteSettings;
  domain: Domain;
  onDomainChange: (d: Domain) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  consoleStyle?: ConsoleStyle;
  onToggleConsoleStyle?: () => void;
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
  label: string;
  shortLabel: string;
  group: "观测" | "响应" | "配置";
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: "overview", label: "全局大盘", shortLabel: "大盘", group: "观测", icon: LayoutDashboard },
  { id: "fleet", label: "基础设施", shortLabel: "节点", group: "观测", icon: Server },
  { id: "probes", label: "网络探测", shortLabel: "探测", group: "观测", icon: Activity },
  { id: "alerting", label: "告警中心", shortLabel: "告警", group: "响应", icon: BellRing },
  { id: "system", label: "系统设置", shortLabel: "系统", group: "配置", icon: Settings2 },
];

const NAV_GROUPS: Array<"观测" | "响应" | "配置"> = ["观测", "响应", "配置"];

export function ConsoleLayout({
  site,
  domain,
  onDomainChange,
  sidebarCollapsed,
  onToggleSidebar,
  consoleStyle = "minimal",
  onToggleConsoleStyle,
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
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [upgradePhase, setUpgradePhase] = useState<"idle" | "downloading" | "restarting" | "error">("idle");
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<LatestReleaseInfo | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [copiedUpgradeCmd, setCopiedUpgradeCmd] = useState(false);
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

  if (consoleStyle === "spatial") {
    return (
      <div className="spatial-light-bg relative min-h-screen w-full overflow-x-hidden px-3 pb-10 pt-4 sm:px-6">
        {/* Top Floating Pill Tab Bar (HAVEN Spatial Light style) */}
        <header className="mx-auto mb-5 flex max-w-[1440px] flex-wrap items-center justify-center gap-2">
          <nav
            aria-label="主导航"
            className="spatial-light-glass flex flex-wrap items-center gap-1 rounded-full p-1.5"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = domain === item.id;
              const badgeVal = getNavBadge(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onDomainChange(item.id)}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-all duration-300 ${
                    active
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-card/50 hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{item.label}</span>
                  {badgeVal !== null && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono-num text-xs leading-none ${
                        item.id === "alerting" && firingCount > 0
                          ? "bg-error/15 text-error"
                          : "bg-foreground/10 text-foreground"
                      }`}
                    >
                      {badgeVal}
                    </span>
                  )}
                </button>
              );
            })}
            <Separator orientation="vertical" className="mx-1 h-5 bg-border" />
            <button
              type="button"
              onClick={() => onNavigateSurface("public")}
              className="flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-card/50 hover:text-foreground"
              title="切换至公开状态页"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>公开页</span>
            </button>
          </nav>
        </header>

        {/* Floating Spatial Stage: Left Icon Rail + Frosted Main Window */}
        <div className="mx-auto flex max-w-[1440px] items-start gap-4">
          <aside className="spatial-light-glass sticky top-6 hidden shrink-0 flex-col items-center gap-2 rounded-full p-2 lg:flex">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-card/80 shadow-xs">
              <BeaconLogo className="h-5 w-5" />
            </div>
            <Separator className="my-0.5 w-6 bg-border" />
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = domain === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => onDomainChange(item.id)}
                  className={`flex h-10 w-10 items-center justify-center rounded-full transition-all duration-200 hover:scale-105 ${
                    active
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-card/60 hover:text-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
            <Separator className="my-0.5 w-6 bg-border" />
            {onToggleConsoleStyle && (
              <button
                type="button"
                title="切换极简精密风格"
                onClick={onToggleConsoleStyle}
                className="spatial-mint-grad flex h-10 w-10 items-center justify-center rounded-full shadow-xs transition-transform hover:scale-105"
              >
                <Layers className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              title={dark ? "切换浅色模式" : "切换暗色模式"}
              onClick={onToggleDark}
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-card/60 hover:text-foreground"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              title={`退出登录 (${adminUsername})`}
              onClick={onLogout}
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-error/15 hover:text-error"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </aside>

          {/* Main Frosted Glass Window */}
          <div className="spatial-light-glass min-w-0 flex-1 overflow-hidden rounded-3xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5 sm:px-6">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-card/80 shadow-xs lg:hidden">
                  <BeaconLogo className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {site.site_name || "Beacon 观测台"}
                    </span>
                    <span className="text-xs text-muted-foreground">/</span>
                    <span className="text-xs font-medium text-muted-foreground">
                      {currentNav.label}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-44 sm:w-56">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={(e) => onSearchChange(e.target.value)}
                    placeholder="搜索节点或标签…"
                    className="h-8 rounded-full border-border/80 bg-card/75 pl-8 pr-10 text-xs"
                  />
                  <button
                    type="button"
                    onClick={onOpenCommandPalette}
                    title="打开全局命令面板 (⌘K)"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border bg-surface/80 px-1.5 py-0.5 font-mono-num text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-foreground"
                  >
                    ⌘K
                  </button>
                </div>

                <div
                  className="flex items-center gap-1.5 rounded-full border border-border/80 bg-card/75 px-2.5 py-1 text-xs"
                  title={wsConnected ? "WebSocket 实时推送正常" : "实时通道重连中"}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      wsConnected ? "beacon-live-dot bg-success text-success" : "bg-error"
                    }`}
                  />
                  <span className="hidden font-mono-num text-foreground sm:inline">
                    {wsConnected ? "实时" : "断开"}
                  </span>
                </div>

                {onToggleConsoleStyle && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onToggleConsoleStyle}
                    className="h-8 rounded-full border-border/80 bg-card/75 px-3 text-xs lg:hidden"
                  >
                    极简风格
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={onToggleDark}
                  className="h-8 w-8 rounded-full p-0 lg:hidden"
                  aria-label="切换明暗"
                >
                  {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                </Button>

                <button
                  type="button"
                  onClick={() => onDomainChange("system")}
                  className="spatial-mint-grad inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold shadow-xs transition-transform hover:scale-[1.02]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>接入节点</span>
                </button>
              </div>
            </div>

            <main className="p-4 sm:p-6">
              <div className="mx-auto max-w-[1440px]">{children}</div>
            </main>
          </div>
        </div>
      </div>
    );
  }

  // Minimal Mode (Notion Light-first × Apple macOS HIG)
  return (
    <div className="flex min-h-screen w-full bg-background text-foreground">
      {/* Desktop Grouped Sidebar */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-border bg-background transition-[width] duration-200 lg:flex ${
          sidebarCollapsed ? "w-14" : "w-56"
        }`}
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
          {NAV_GROUPS.map((group) => {
            const items = NAV_ITEMS.filter((i) => i.group === group);
            return (
              <div key={group} className="space-y-1">
                {!sidebarCollapsed && (
                  <div className="px-2 pb-1 text-xs font-medium text-text-muted">
                    {group}
                  </div>
                )}
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = domain === item.id;
                  const badgeVal = getNavBadge(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={sidebarCollapsed ? item.label : undefined}
                      onClick={() => onDomainChange(item.id)}
                      className={`group flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition-colors duration-150 ${
                        active
                          ? "bg-surface-dim font-medium text-foreground"
                          : "text-muted-foreground hover:bg-surface hover:text-foreground"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? "text-primary" : "text-muted-foreground group-hover:text-foreground"
                          }`}
                        />
                        {!sidebarCollapsed && (
                          <span className="truncate">{item.label}</span>
                        )}
                      </span>
                      {!sidebarCollapsed && badgeVal !== null && (
                        <Badge
                          variant={
                            item.id === "alerting" && firingCount > 0
                              ? "destructive"
                              : "secondary"
                          }
                          className="h-5 px-1.5 font-mono-num text-xs font-normal"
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
            className={`w-full justify-between rounded-md border-border bg-card text-xs text-foreground hover:bg-surface ${
              sidebarCollapsed ? "px-0 justify-center" : "px-2.5"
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
        {/* Apple Translucent Topbar */}
        <header className="apple-glass sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-card shadow-xs ring-1 ring-border lg:hidden">
              <BeaconLogo className="h-4 w-4" />
            </div>
            <div className="flex items-center gap-1.5 text-sm">
              <span className="hidden text-muted-foreground sm:inline">观测台</span>
              <span className="hidden text-text-muted sm:inline">/</span>
              <span className="font-medium text-foreground">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative hidden w-48 sm:block md:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="搜索节点名称、IP 或标签…"
                className="h-8 rounded-md border-border bg-card/80 pl-8 pr-10 text-xs"
              />
              <button
                type="button"
                onClick={onOpenCommandPalette}
                title="打开全局命令面板 (⌘K)"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border bg-surface px-1.5 py-0.5 font-mono-num text-xs text-muted-foreground transition-colors hover:bg-surface-dim hover:text-foreground"
              >
                ⌘K
              </button>
            </div>

            {/* Single WS Status Pill */}
            <div
              className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-card/80 px-2.5 text-xs"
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

            {onToggleConsoleStyle && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onToggleConsoleStyle}
                className="h-8 gap-1.5 rounded-md border-border bg-card/80 px-2.5 text-xs"
                title="切换至 Spatial Light 空间风"
              >
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                <span className="hidden md:inline">空间风</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={onToggleDark}
              className="h-8 w-8 rounded-md border-border bg-card/80"
              title={dark ? "切换浅色模式" : "切换暗色模式"}
            >
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => onNavigateSurface("public")}
              className="h-8 w-8 rounded-md border-border bg-card/80 lg:hidden"
              title="查看公开状态页"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={() => onDomainChange("system")}
              className="h-8 gap-1 rounded-md bg-primary px-3 text-xs font-medium text-on-primary hover:bg-primary-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">接入节点</span>
            </Button>
          </div>
        </header>

        {/* Mobile Bottom-of-Topbar Navigation */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-card px-3 py-2 lg:hidden">
          {NAV_ITEMS.map((item) => {
            const active = domain === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onDomainChange(item.id)}
                className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-primary text-on-primary"
                    : "text-muted-foreground hover:bg-surface hover:text-foreground"
                }`}
              >
                {item.shortLabel}
              </button>
            );
          })}
        </div>

        {/* Main Scroll Canvas */}
        <main className="flex-1 p-4 sm:p-6">
          <div className="mx-auto max-w-[1600px]">{children}</div>
        </main>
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
  );
}

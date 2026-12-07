import type { ReactNode, RefObject } from "react";
import {
  Bell,
  LayoutDashboard,
  LogOut,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import type { SiteSettings } from "../types/contract";
import { BeaconLogo } from "./BeaconLogo";

export type Domain = "overview" | "fleet" | "probes" | "alerting" | "system";
export type SurfaceMode = "console" | "public";

interface ConsoleLayoutProps {
  site: SiteSettings;
  domain: Domain;
  onDomainChange: (d: Domain) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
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
  onNavigateSurface: (next: SurfaceMode) => void;
  onLogout: () => void;
  children: ReactNode;
}

export function ConsoleLayout({
  site,
  domain,
  onDomainChange,
  sidebarCollapsed,
  onToggleSidebar,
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
  onNavigateSurface,
  onLogout,
  children,
}: ConsoleLayoutProps) {
  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* 左侧全高固定导航栏 */}
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 flex-col justify-between overflow-hidden border-r border-border bg-surface py-5 transition-[width,padding] duration-200 ease-out lg:flex ${
          sidebarCollapsed ? "w-[68px] px-2" : "w-60 px-3"
        }`}
      >
        <div>
          <div
            className={`mb-5 border-b border-border pb-4 ${
              sidebarCollapsed ? "flex flex-col items-center px-0" : "px-2"
            }`}
          >
            <div
              className={`flex items-center gap-2.5 ${
                sidebarCollapsed ? "justify-center" : ""
              }`}
              title={site.site_name}
            >
              <div className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground text-background">
                <BeaconLogo size={16} />
              </div>
              {!sidebarCollapsed && (
                <span className="truncate text-base font-bold tracking-tight">
                  {site.site_name}
                </span>
              )}
            </div>
            {!sidebarCollapsed && (
              <div className="mt-2 flex items-center gap-1.5">
                <span className="beacon-live-dot size-1.5 rounded-full bg-success text-success" />
                <span className="truncate text-xs text-text-secondary">
                  统一控制面 · {(site.report_interval_ms / 1000).toFixed(0)}秒WS快照
                </span>
              </div>
            )}
          </div>

          {!sidebarCollapsed && (
            <div className="px-2 pb-1">
              <span className="text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                核心观测域
              </span>
            </div>
          )}

          <nav className="mt-1 flex flex-col space-y-1" aria-label="主导航">
            <AnimatedBackground
              defaultValue={domain}
              onValueChange={(id) => {
                if (id) onDomainChange(id as Domain);
              }}
              transition={{ type: "spring", stiffness: 460, damping: 36 }}
              className="rounded-md border border-border bg-card shadow-2xs"
            >
              {(
                [
                  ["overview", "全局大盘", LayoutDashboard, null],
                  ["fleet", "基础设施", Server, nodeCount],
                  ["probes", "网络探测", Network, probeCount],
                  ["alerting", "告警中心", Bell, firingCount],
                  ["system", "系统与审计", SlidersHorizontal, null],
                ] as const
              ).map(([id, label, Icon, badge]) => {
                const active = domain === id;
                const isAlert = id === "alerting" && (badge ?? 0) > 0;
                return (
                  <button
                    key={id}
                    data-id={id}
                    type="button"
                    title={
                      sidebarCollapsed
                        ? `${label}${badge !== null ? ` (${badge})` : ""}`
                        : undefined
                    }
                    className={`flex h-9 w-full items-center rounded-md text-[13px] font-medium transition-colors ${
                      sidebarCollapsed
                        ? "justify-center px-0 [&>div]:flex [&>div]:items-center [&>div]:justify-center"
                        : "px-3 [&>div]:flex [&>div]:w-full [&>div]:items-center [&>div]:justify-between"
                    } ${
                      active
                        ? "text-primary"
                        : "text-text-secondary hover:bg-surface-dim/70 hover:text-foreground"
                    }`}
                  >
                    <span className="relative flex items-center gap-2.5">
                      <Icon className="size-4 shrink-0" />
                      {sidebarCollapsed && isAlert && (
                        <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-error" />
                      )}
                      {!sidebarCollapsed && <span className="truncate">{label}</span>}
                    </span>
                    {!sidebarCollapsed && badge !== null && (
                      <span className="inline-flex items-center gap-1.5 font-mono-num text-xs">
                        {isAlert && <span className="size-1.5 rounded-full bg-error" />}
                        <span
                          className={
                            isAlert
                              ? "font-semibold text-error"
                              : active
                                ? "text-primary"
                                : "text-text-muted"
                          }
                        >
                          {badge}
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </AnimatedBackground>
          </nav>
        </div>

        <div className="space-y-3 border-t border-border pt-4">
          {!sidebarCollapsed && (
            <div className="space-y-1.5 px-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">系统版本</span>
                <span className="font-mono-num">{appVer}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-secondary">WS 实时状态</span>
                <span className={`font-mono-num ${wsConnected ? "text-success" : "text-warning"}`}>
                  {wsConnected ? "已连接" : "重连中"}
                </span>
              </div>
            </div>
          )}

          <div className={sidebarCollapsed ? "flex justify-center" : "px-1"}>
            <Button
              type="button"
              size={sidebarCollapsed ? "icon-sm" : "sm"}
              variant="ghost"
              onClick={onToggleSidebar}
              title={sidebarCollapsed ? "展开侧边栏 (⌘B)" : "收起侧边栏 (⌘B)"}
              aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
              className={`text-text-secondary hover:bg-surface-dim/80 hover:text-foreground ${
                sidebarCollapsed ? "size-8" : "h-8 w-full justify-between px-2 text-xs font-medium"
              }`}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="size-4" />
              ) : (
                <>
                  <span className="inline-flex items-center gap-2">
                    <PanelLeftClose className="size-3.5" />
                    <span>收起侧边栏</span>
                  </span>
                  <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono-num text-[10px] text-text-muted">
                    ⌘B
                  </kbd>
                </>
              )}
            </Button>
          </div>

          <Separator />

          <div
            className={`flex items-center ${
              sidebarCollapsed ? "flex-col gap-2 px-0" : "justify-between gap-2 px-2"
            }`}
          >
            <div
              className="flex min-w-0 items-center gap-2.5"
              title={sidebarCollapsed ? `${adminUsername} · beacon-control` : undefined}
            >
              <div className="grid size-7 shrink-0 place-items-center rounded-full border border-primary/25 bg-primary/10 text-[11px] font-bold text-primary uppercase">
                {adminUsername.slice(0, 2)}
              </div>
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <div className="truncate text-[13px] leading-tight font-medium">
                    {adminUsername}
                  </div>
                  <div className="truncate text-[11px] leading-tight text-text-muted">
                    beacon-control
                  </div>
                </div>
              )}
            </div>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title="退出登录（清除会话 Cookie）"
              aria-label="退出登录"
              onClick={onLogout}
              className="shrink-0 text-text-secondary hover:text-error"
            >
              <LogOut className="size-3.5" />
            </Button>
          </div>
        </div>
      </aside>

      {/* 右侧主列 */}
      <div className="flex min-w-0 flex-1 flex-col bg-background">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-border bg-background/95 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex items-center gap-5">
            <div className="flex items-center gap-2 lg:hidden">
              <div className="grid size-7 place-items-center rounded-md bg-foreground text-background">
                <BeaconLogo size={15} />
              </div>
              <span className="text-sm font-bold">{site.site_name}</span>
            </div>

            <nav aria-label="视图切换" className="flex h-14 items-center gap-5">
              <button
                type="button"
                onClick={() => onNavigateSurface("console")}
                className="flex h-full items-center border-b-2 border-primary text-[13px] font-semibold text-primary"
              >
                管理控制台
              </button>
              <button
                type="button"
                onClick={() => onNavigateSurface("public")}
                className="flex h-full items-center border-b-2 border-transparent text-[13px] font-medium text-text-secondary transition-colors hover:text-foreground"
              >
                公开看板
              </button>
            </nav>

            <div className="relative hidden w-64 md:block lg:w-72">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-muted" />
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                type="text"
                placeholder="搜索节点、IP、规则或标签..."
                className="h-8 bg-surface pr-11 pl-8 text-[13px] shadow-none"
              />
              <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-border bg-card px-1.5 py-0.5 font-mono-num text-[10px] text-text-secondary">
                ⌘K
              </kbd>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className="hidden rounded-full bg-surface px-2.5 py-1 font-mono-num text-text-secondary sm:inline-flex"
            >
              <span
                className={`mr-1.5 size-1.5 rounded-full ${
                  wsConnected ? "beacon-live-dot bg-success text-success" : "bg-warning"
                }`}
              />
              {wsConnected ? "实时连接 · WS" : "重连中..."}
            </Badge>

            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              onClick={onToggleDark}
              aria-label="切换明暗主题"
              className="bg-surface"
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>

            <Button type="button" size="sm" onClick={() => onDomainChange("system")}>
              <Plus className="size-4" />
              <span className="hidden sm:inline">接入新节点</span>
            </Button>
          </div>
        </header>

        {/* 移动端导航 */}
        <div className="flex gap-1 overflow-x-auto border-b border-border bg-surface px-4 py-2 lg:hidden">
          {(
            [
              ["overview", "全局大盘"],
              ["fleet", `基础设施(${nodeCount})`],
              ["probes", `网络探测(${probeCount})`],
              ["alerting", `告警中心(${firingCount})`],
              ["system", "系统与审计"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              size="xs"
              variant={domain === id ? "outline" : "ghost"}
              onClick={() => onDomainChange(id)}
              className={domain === id ? "bg-card text-primary shadow-2xs" : ""}
            >
              {label}
            </Button>
          ))}
        </div>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}

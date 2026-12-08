import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { TransitionPanel } from "@/components/ui/transition-panel";
import {
  batchPatchNodes,
  deleteNode,
  loginAdmin,
  logoutAdmin,
  patchNode,
  putNode,
  setupSystem,
} from "./api/client";
import type { NodeAssetExportItem } from "./components/BackupExportCard";
import { CommandPalette } from "./components/CommandPalette";
import {
  ConsoleLayout,
  type ConsoleStyle,
  type Domain,
  type SurfaceMode,
} from "./components/ConsoleLayout";
import { MinimalPublicView } from "./components/MinimalPublicView";
import { useControlPlane } from "./hooks/useControlPlane";
import type { NodeItem, NodePatch } from "./types/contract";
import { AlertingView } from "./views/AlertingView";
import { FleetView } from "./views/FleetView";
import { OverviewView, type OverviewTimeWindow } from "./views/OverviewView";
import { ProbesView } from "./views/ProbesView";
import { SystemView } from "./views/SystemView";

const AdminLoginView = lazy(() =>
  import("./components/AdminLoginView").then((m) => ({ default: m.AdminLoginView })),
);
const SetupWizardView = lazy(() =>
  import("./components/SetupWizardView").then((m) => ({ default: m.SetupWizardView })),
);
const NodeDetailDrawer = lazy(() =>
  import("./components/NodeDetailDrawer").then((m) => ({ default: m.NodeDetailDrawer })),
);
const NodeEditModal = lazy(() =>
  import("./components/NodeEditModal").then((m) => ({ default: m.NodeEditModal })),
);
const NodeCompareModal = lazy(() =>
  import("./components/NodeCompareModal").then((m) => ({ default: m.NodeCompareModal })),
);
const SpatialPublicView = lazy(() =>
  import("./components/SpatialPublicView").then((m) => ({
    default: m.SpatialPublicView,
  })),
);

const DOMAIN_ORDER: Domain[] = ["overview", "fleet", "probes", "alerting", "system"];
const PANEL_VARIANTS = {
  enter: { opacity: 0, y: 8, filter: "blur(4px)" },
  center: { opacity: 1, y: 0, filter: "blur(0px)" },
  exit: { opacity: 0, y: -4, filter: "blur(2px)" },
};

function resolveSurfaceFromPath(): SurfaceMode {
  if (typeof window === "undefined") return "public";
  return window.location.pathname.startsWith("/admin") ? "console" : "public";
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("beacon_theme") === "dark";
  });
  const [consoleStyle, setConsoleStyle] = useState<ConsoleStyle>(() => {
    if (typeof window === "undefined") return "minimal";
    return window.localStorage.getItem("beacon_console_style") === "spatial"
      ? "spatial"
      : "minimal";
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("beacon_sidebar_collapsed") === "1";
  });
  const [surface, setSurface] = useState<SurfaceMode>(resolveSurfaceFromPath);
  const [domain, setDomain] = useState<Domain>("overview");
  const [timeWindow, setTimeWindow] = useState<OverviewTimeWindow>("Live");

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [compareInitialIds, setCompareInitialIds] = useState<string[] | undefined>(
    undefined,
  );

  // Console search & shared public filter state (M6 O1)
  const [searchQuery, setSearchQuery] = useState("");
  const [publicGroup, setPublicGroup] = useState<string>("__all__");
  const [publicSearch, setPublicSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const pauseSnapshot =
    surface === "console" && domain === "overview" && timeWindow !== "Live";

  const cp = useControlPlane(pauseSnapshot);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    window.localStorage.setItem("beacon_theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    window.localStorage.setItem("beacon_console_style", consoleStyle);
  }, [consoleStyle]);

  useEffect(() => {
    window.localStorage.setItem(
      "beacon_sidebar_collapsed",
      sidebarCollapsed ? "1" : "0",
    );
  }, [sidebarCollapsed]);

  useEffect(() => {
    const onPopState = () => setSurface(resolveSurfaceFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navigateSurface = (next: SurfaceMode) => {
    if (
      next === "public" &&
      cp.site.public_view_mode !== "minimal" &&
      cp.site.public_view_mode !== "spatial"
    ) {
      window.location.assign("/");
      return;
    }
    const targetPath = next === "console" ? "/admin" : "/";
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, "", targetPath);
    }
    setSurface(next);
  };

  const handlePublicViewSwitch = (mode: string) => {
    if (mode === "minimal" || mode === "spatial") {
      cp.setSite((s) => ({ ...s, public_view_mode: mode }));
      return;
    }
    window.location.assign(`/themes/${encodeURIComponent(mode)}/`);
  };

  const selectedNode = useMemo(
    () => cp.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [cp.nodes, selectedNodeId],
  );
  const editingNode = useMemo(
    () => cp.nodes.find((n) => n.id === editingNodeId) ?? null,
    [cp.nodes, editingNodeId],
  );
  const groups = useMemo(
    () => Array.from(new Set(cp.nodes.map((n) => n.group))),
    [cp.nodes],
  );
  const allTags = useMemo(
    () => Array.from(new Set(cp.nodes.flatMap((n) => n.tags))),
    [cp.nodes],
  );
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const searchFilteredNodes = useMemo(() => {
    if (!normalizedQuery) return cp.nodes;
    return cp.nodes.filter(
      (n) =>
        n.name.toLowerCase().includes(normalizedQuery) ||
        n.group.toLowerCase().includes(normalizedQuery) ||
        n.region.toLowerCase().includes(normalizedQuery) ||
        (n.ipv4 ?? "").toLowerCase().includes(normalizedQuery) ||
        n.tags.some((t) => t.toLowerCase().includes(normalizedQuery)),
    );
  }, [cp.nodes, normalizedQuery]);

  const firingCount = useMemo(
    () => cp.events.filter((e) => e.status === "firing").length,
    [cp.events],
  );

  const handleToggleMute = async (nodeId: string) => {
    const now = Math.floor(Date.now() / 1000);
    const target = cp.nodes.find((n) => n.id === nodeId);
    const nextMuted = target && target.muted_until > now ? 0 : now + 7200;
    try {
      await batchPatchNodes({ ids: [nodeId], muted_until: nextMuted });
      cp.setNodes((prev) =>
        prev.map((n) => (n.id === nodeId ? { ...n, muted_until: nextMuted } : n)),
      );
      if (target) {
        toast.success(
          nextMuted > 0
            ? `已为 ${target.name} 开启 2 小时静默`
            : `已取消 ${target.name} 维护静默`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handleSaveNode = async (nodeId: string, patch: NodePatch) => {
    try {
      const updated = await putNode(nodeId, patch);
      cp.setNodes((prev) => prev.map((n) => (n.id === nodeId ? updated : n)));
      toast.success(`已保存节点「${updated.name}」自定义配置`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存节点配置失败");
      throw err;
    }
  };

  const handleRenewNode = async (node: NodeItem) => {
    const cycleDays = node.billing_cycle && node.billing_cycle > 0 ? node.billing_cycle : 30;
    const nowSec = Math.floor(Date.now() / 1000);
    const baseSec = node.expired_at && node.expired_at > nowSec ? node.expired_at : nowSec;
    const nextExpired = baseSec + cycleDays * 86400;
    try {
      const updated = await patchNode(node.id, { expired_at: nextExpired });
      cp.setNodes((prev) => prev.map((n) => (n.id === node.id ? updated : n)));
      toast.success(`已为「${node.name}」续期 ${cycleDays} 天`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "续期更新失败");
    }
  };

  const handleImportAssets = async (
    items: NodeAssetExportItem[],
  ): Promise<{ updated: number; skipped: number }> => {
    let updated = 0;
    let skipped = 0;
    const updatedMap = new Map<string, NodeItem>();
    for (const item of items) {
      const target = cp.nodes.find(
        (n) => n.id === item.id || (item.name && n.name === item.name),
      );
      if (!target) {
        skipped++;
        continue;
      }
      try {
        const res = await patchNode(target.id, {
          name: item.name || target.name,
          group: item.group || target.group,
          tags: item.tags,
          region: item.region || target.region,
          provider: item.provider,
          remark: item.remark,
          sort_order: item.sort_order,
          traffic_limit: item.traffic_limit,
          traffic_limit_type: item.traffic_limit_type,
          traffic_reset_day: item.traffic_reset_day,
          billing_cycle: item.billing_cycle,
          price: item.price,
          currency: item.currency,
          expired_at: item.expired_at,
          auto_renew: item.auto_renew,
        });
        updatedMap.set(res.id, res);
        updated++;
      } catch {
        skipped++;
      }
    }
    if (updatedMap.size > 0) {
      cp.setNodes((prev) => prev.map((n) => updatedMap.get(n.id) ?? n));
      toast.success(`已成功导入 ${updated} 台节点资产配置`);
    }
    return { updated, skipped };
  };

  const handleDeleteNode = async (nodeId: string) => {
    const target = cp.nodes.find((n) => n.id === nodeId);
    try {
      await deleteNode(nodeId);
      cp.setNodes((prev) => prev.filter((n) => n.id !== nodeId));
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
      toast.success(`已移除节点「${target?.name ?? nodeId}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除节点失败");
    }
  };

  const handleOpenCompare = (initialIds?: string[]) => {
    setCompareInitialIds(initialIds);
    setCompareOpen(true);
  };

  const handleLogout = async () => {
    try {
      await logoutAdmin();
    } catch {
      // ignore logout network errors
    }
    cp.setAuthenticated(false);
    cp.setRules([]);
    cp.setChannels([]);
    cp.setAudits([]);
    void cp.loadPublicData().catch(() => {});
    toast.info("已退出登录并清除会话 Cookie");
  };

  if (cp.bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface text-xs text-text-secondary">
        正在连接控制面...
      </div>
    );
  }

  if (!cp.initialized) {
    return (
      <Suspense fallback={null}>
        <SetupWizardView
          defaultSiteName={cp.site.site_name}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onSetup={async (req) => {
            try {
              const res = await setupSystem(req);
              cp.setInitialized(true);
              cp.setAuthenticated(true);
              cp.setAdminUsername(res.username);
              cp.setActiveEnrollToken(res.enroll_token);
              cp.setSite(res.site);
              navigateSurface("console");
              await Promise.all([cp.loadPublicData(), cp.loadAdminData()]);
              toast.success(`初始化完成，欢迎 ${res.username}`);
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : "系统初始化失败";
            }
          }}
        />
        <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        nodes={cp.nodes}
        consoleStyle={consoleStyle}
        dark={dark}
        onSelectDomain={setDomain}
        onSelectNode={(id) => setSelectedNodeId(id)}
        onNavigateSurface={navigateSurface}
        onToggleConsoleStyle={() =>
          setConsoleStyle((s) => (s === "minimal" ? "spatial" : "minimal"))
        }
        onToggleDark={() => setDark((d) => !d)}
        onOpenCompare={() => {
          setCompareInitialIds(undefined);
          setCompareOpen(true);
        }}
      />

      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </Suspense>
    );
  }

  if (surface === "public") {
    return (
      <>
        <TransitionPanel
          activeIndex={cp.site.public_view_mode === "spatial" ? 1 : 0}
          transition={{ duration: 0.22, ease: "easeOut" }}
          variants={PANEL_VARIANTS}
        >
          {[
            <MinimalPublicView
              key="minimal"
              site={cp.site}
              themes={cp.themes}
              nodes={cp.nodes}
              events={cp.events}
              dark={dark}
              selectedGroup={publicGroup}
              onSelectGroup={setPublicGroup}
              searchQuery={publicSearch}
              onSearchChange={setPublicSearch}
              onToggleDark={() => setDark((d) => !d)}
              onSwitchViewMode={handlePublicViewSwitch}
              onSelectNode={setSelectedNodeId}
              onOpenConsole={() => navigateSurface("console")}
            />,
            <Suspense key="spatial" fallback={null}>
              <SpatialPublicView
                site={cp.site}
                themes={cp.themes}
                nodes={cp.nodes}
                events={cp.events}
                dark={dark}
                selectedGroup={publicGroup}
                onSelectGroup={setPublicGroup}
                searchQuery={publicSearch}
                onSearchChange={setPublicSearch}
                onToggleDark={() => setDark((d) => !d)}
                onSwitchViewMode={handlePublicViewSwitch}
                onSelectNode={setSelectedNodeId}
                onOpenConsole={() => navigateSurface("console")}
              />
            </Suspense>,
          ]}
        </TransitionPanel>
        <Suspense fallback={null}>
          <NodeDetailDrawer
            node={selectedNode}
            probes={cp.probes}
            rules={cp.rules}
            events={cp.events}
            audits={cp.audits}
            serverVersion={cp.appVer}
            readOnly
            maskIp={cp.site.mask_ip_on_public}
            spatial={cp.site.public_view_mode === "spatial"}
            onClose={() => setSelectedNodeId(null)}
            onToggleMute={handleToggleMute}
          />
        </Suspense>
        <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        nodes={cp.nodes}
        consoleStyle={consoleStyle}
        dark={dark}
        onSelectDomain={setDomain}
        onSelectNode={(id) => setSelectedNodeId(id)}
        onNavigateSurface={navigateSurface}
        onToggleConsoleStyle={() =>
          setConsoleStyle((s) => (s === "minimal" ? "spatial" : "minimal"))
        }
        onToggleDark={() => setDark((d) => !d)}
        onOpenCompare={() => {
          setCompareInitialIds(undefined);
          setCompareOpen(true);
        }}
      />

      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </>
    );
  }

  if (!cp.authenticated) {
    return (
      <Suspense fallback={null}>
        <AdminLoginView
          siteName={cp.site.site_name}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onLogin={async (username, password) => {
            try {
              const res = await loginAdmin(username, password);
              cp.setAuthenticated(true);
              cp.setAdminUsername(res.username);
              await Promise.all([cp.loadPublicData(), cp.loadAdminData()]);
              toast.success(`欢迎回来，${res.username}`);
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : "登录失败";
            }
          }}
          onBackToPublic={() => navigateSurface("public")}
        />
        <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        nodes={cp.nodes}
        consoleStyle={consoleStyle}
        dark={dark}
        onSelectDomain={setDomain}
        onSelectNode={(id) => setSelectedNodeId(id)}
        onNavigateSurface={navigateSurface}
        onToggleConsoleStyle={() =>
          setConsoleStyle((s) => (s === "minimal" ? "spatial" : "minimal"))
        }
        onToggleDark={() => setDark((d) => !d)}
        onOpenCompare={() => {
          setCompareInitialIds(undefined);
          setCompareOpen(true);
        }}
      />

      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </Suspense>
    );
  }

  return (
    <>
      <ConsoleLayout
        site={cp.site}
        domain={domain}
        onDomainChange={setDomain}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
        consoleStyle={consoleStyle}
        onToggleConsoleStyle={() =>
          setConsoleStyle((s) => (s === "minimal" ? "spatial" : "minimal"))
        }
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        wsConnected={cp.wsConnected}
        appVer={cp.appVer}
        adminUsername={cp.adminUsername}
        nodeCount={cp.nodes.length}
        probeCount={cp.probes.length}
        firingCount={firingCount}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onNavigateSurface={navigateSurface}
        onLogout={() => void handleLogout()}
      >
        <TransitionPanel
          activeIndex={DOMAIN_ORDER.indexOf(domain)}
          transition={{ duration: 0.22, ease: "easeOut" }}
          variants={PANEL_VARIANTS}
        >
          {[
            <OverviewView
              key="overview"
              active={surface === "console" && domain === "overview"}
              site={cp.site}
              nodes={cp.nodes}
              searchFilteredNodes={searchFilteredNodes}
              probes={cp.probes}
              events={cp.events}
              searchQuery={searchQuery}
              serverVersion={cp.appVer}
              timeWindow={timeWindow}
              onTimeWindowChange={setTimeWindow}
              onClearSearch={() => setSearchQuery("")}
              onSelectNode={setSelectedNodeId}
              onRenewNode={handleRenewNode}
              onOpenCompare={() => handleOpenCompare()}
              onNavigateDomain={setDomain}
            />,
            <FleetView
              key="fleet"
              nodes={cp.nodes}
              searchFilteredNodes={searchFilteredNodes}
              groups={groups}
              allTags={allTags}
              serverVersion={cp.appVer}
              onNodesChange={cp.setNodes}
              onClearSearch={() => setSearchQuery("")}
              onSelectNode={setSelectedNodeId}
              onEditNode={setEditingNodeId}
              onOpenCompare={handleOpenCompare}
              onNavigateSystem={() => setDomain("system")}
            />,
            <ProbesView
              key="probes"
              active={surface === "console" && domain === "probes"}
              nodes={cp.nodes}
              probes={cp.probes}
              normalizedQuery={normalizedQuery}
              onProbesChange={cp.setProbes}
              onSelectNode={setSelectedNodeId}
            />,
            <AlertingView
              key="alerting"
              nodes={cp.nodes}
              probes={cp.probes}
              rules={cp.rules}
              channels={cp.channels}
              events={cp.events}
              onRulesChange={cp.setRules}
              onChannelsChange={cp.setChannels}
              onEventsChange={cp.setEvents}
              onSelectNode={setSelectedNodeId}
              onToggleMute={handleToggleMute}
            />,
            <SystemView
              key="system"
              authenticated={cp.authenticated}
              initialized={cp.initialized}
              adminUsername={cp.adminUsername}
              appVer={cp.appVer}
              site={cp.site}
              themes={cp.themes}
              nodes={cp.nodes}
              groups={groups}
              allTags={allTags}
              probes={cp.probes}
              audits={cp.audits}
              auditNextCursor={cp.auditNextCursor}
              auditHasMore={cp.auditHasMore}
              activeEnrollToken={cp.activeEnrollToken}
              normalizedQuery={normalizedQuery}
              onSiteChange={cp.setSite}
              onThemesChange={cp.setThemes}
              onEnrollTokenChange={cp.setActiveEnrollToken}
              onImportAssets={handleImportAssets}
              onAuditsReplace={cp.replaceAudits}
              onAuditsAppend={cp.appendAudits}
            />,
          ]}
        </TransitionPanel>
      </ConsoleLayout>

      <Suspense fallback={null}>
        <NodeDetailDrawer
          node={selectedNode}
          probes={cp.probes}
          rules={cp.rules}
          events={cp.events}
          audits={cp.audits}
          serverVersion={cp.appVer}
          onClose={() => setSelectedNodeId(null)}
          onToggleMute={handleToggleMute}
          onEditNode={(id) => {
            setSelectedNodeId(null);
            setEditingNodeId(id);
          }}
          onDeleteNode={handleDeleteNode}
        />
      </Suspense>
      <Suspense fallback={null}>
        <NodeEditModal
          node={editingNode}
          onClose={() => setEditingNodeId(null)}
          onSave={handleSaveNode}
        />
      </Suspense>
      <Suspense fallback={null}>
        <NodeCompareModal
          open={compareOpen}
          nodes={cp.nodes}
          initialNodeIds={compareInitialIds}
          onClose={() => setCompareOpen(false)}
        />
      </Suspense>
      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        nodes={cp.nodes}
        consoleStyle={consoleStyle}
        dark={dark}
        onSelectDomain={setDomain}
        onSelectNode={(id) => setSelectedNodeId(id)}
        onNavigateSurface={navigateSurface}
        onToggleConsoleStyle={() =>
          setConsoleStyle((s) => (s === "minimal" ? "spatial" : "minimal"))
        }
        onToggleDark={() => setDark((d) => !d)}
        onOpenCompare={() => {
          setCompareInitialIds(undefined);
          setCompareOpen(true);
        }}
      />

      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
    </>
  );
}

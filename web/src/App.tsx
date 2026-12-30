import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LangRegion } from "@/components/ui/lang-region";
import { MAIN_CONTENT_ID, PageShell } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, toast } from "@/components/ui/sonner";
import {
  batchPatchNodes,
  deleteNode,
  loginAdmin,
  logoutAdmin,
  patchNode,
  patchSettings,
  putNode,
  registerStepUpHandler,
  setupSystem,
} from "./api/client";
import type { NodeAssetExportItem } from "./components/BackupExportCard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import type { DetailTab } from "./components/NodeDetailDrawer";
import { PwaLaunchSplash } from "./components/PwaLaunchSplash";
import type { Domain, SurfaceMode } from "./components/ConsoleLayout";
import { useControlPlane } from "./hooks/useControlPlane";
import { useDocumentTitle } from "./hooks/useDocumentTitle";
import { useI18n } from "./i18n";
import {
  getTelemetryNodeById,
  getTelemetryNodes,
  useNodeCount,
  useNodeExists,
  useNodeGroupsAndTags,
} from "./stores/telemetryStore";
import type { NodeItem, NodePatch } from "./types/contract";
import {
  DEFAULT_BATCH_CONCURRENCY,
  groupByKey,
  runWithConcurrency,
} from "./utils/batchAsync";
import {
  detectBrowserEngine,
  resolveDesignSystem,
  type DesignPreference,
} from "./utils/browserEngine";
import {
  COLOR_PALETTES,
  COLOR_PALETTE_STORAGE_KEY,
  getColorPaletteLabels,
  getColorPaletteMeta,
  hasSavedColorPalette,
  isValidColorPalette,
  loadSavedColorPalette,
  type ColorPaletteId,
} from "./utils/colorPalette";
import {
  applyTypographyToDocument,
  clampFontRoundness,
  FONT_FAMILY_STORAGE_KEY,
  FONT_ROUNDNESS_STORAGE_KEY,
  loadSavedFontFamily,
  loadSavedFontRoundness,
  type FontFamilyId,
} from "./utils/typography";
import type { FleetPresetFilter } from "./views/FleetView";
import type { OverviewTimeWindow } from "./views/OverviewView";

const loadConsoleLayout = () => import("./components/ConsoleLayout");
const loadMinimalPublicView = () => import("./components/MinimalPublicView");
const loadOverviewView = () => import("./views/OverviewView");

// 首屏并行预取当前路由核心 chunk，与 bootstrap API 并发下载，消除串行等待
if (typeof window !== "undefined") {
  if (window.location.pathname.startsWith("/admin")) {
    void loadConsoleLayout();
    void loadOverviewView();
  } else if (window.location.pathname !== "/setup") {
    void loadMinimalPublicView();
  }
}

const ConsoleLayout = lazy(() =>
  loadConsoleLayout().then((m) => ({ default: m.ConsoleLayout })),
);
const MinimalPublicView = lazy(() =>
  loadMinimalPublicView().then((m) => ({ default: m.MinimalPublicView })),
);
const TransitionPanel = lazy(() =>
  import("@/components/ui/transition-panel").then((m) => ({ default: m.TransitionPanel })),
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);

const OverviewView = lazy(() =>
  loadOverviewView().then((m) => ({ default: m.OverviewView })),
);
const FleetView = lazy(() =>
  import("./views/FleetView").then((m) => ({ default: m.FleetView })),
);
const ProbesView = lazy(() =>
  import("./views/ProbesView").then((m) => ({ default: m.ProbesView })),
);
const AlertingView = lazy(() =>
  import("./views/AlertingView").then((m) => ({ default: m.AlertingView })),
);
const EnrollView = lazy(() =>
  import("./views/EnrollView").then((m) => ({ default: m.EnrollView })),
);
const SecurityView = lazy(() =>
  import("./views/SecurityView").then((m) => ({ default: m.SecurityView })),
);
const AuditView = lazy(() =>
  import("./views/AuditView").then((m) => ({ default: m.AuditView })),
);
const SystemView = lazy(() =>
  import("./views/SystemView").then((m) => ({ default: m.SystemView })),
);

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
const ThemeStudioModal = lazy(() =>
  import("./components/ThemeStudioModal").then((m) => ({ default: m.ThemeStudioModal })),
);
const StepUpAuthModal = lazy(() =>
  import("./components/StepUpAuthModal").then((m) => ({ default: m.StepUpAuthModal })),
);

const DOMAIN_ORDER: Domain[] = [
  "overview",
  "fleet",
  "probes",
  "alerting",
  "enroll",
  "security",
  "audit",
  "system",
];
const PANEL_VARIANTS = {
  enter: { opacity: 0, y: 8 },
  center: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
};

const VALID_DRAWER_TABS = new Set<DetailTab>([
  "realtime",
  "history",
  "probes",
  "diag",
  "policies",
  "timeline",
]);
const VALID_TIME_WINDOWS = new Set<OverviewTimeWindow>(["Live", "15m", "1h", "6h", "24h"]);

function resolveSurfaceFromPath(): SurfaceMode {
  if (typeof window === "undefined") return "public";
  return window.location.pathname.startsWith("/admin") ? "console" : "public";
}

function parseConsoleRouteFromLocation(): {
  domain: Domain;
  nodeId: string | null;
  tab: DetailTab;
  win: OverviewTimeWindow;
} {
  if (typeof window === "undefined") {
    return { domain: "overview", nodeId: null, tab: "realtime", win: "Live" };
  }
  let domain: Domain = "overview";
  const match = window.location.pathname.match(/^\/admin(?:\/([^/]+))?\/?$/);
  if (match && match[1] && DOMAIN_ORDER.includes(match[1] as Domain)) {
    domain = match[1] as Domain;
  }
  const params = new URLSearchParams(window.location.search);
  const nodeRaw = params.get("node")?.trim();
  const tabRaw = params.get("tab")?.trim() as DetailTab | undefined;
  const winRaw = params.get("win")?.trim() as OverviewTimeWindow | undefined;
  return {
    domain,
    nodeId: nodeRaw || null,
    tab: tabRaw && VALID_DRAWER_TABS.has(tabRaw) ? tabRaw : "realtime",
    win: winRaw && VALID_TIME_WINDOWS.has(winRaw) ? winRaw : "Live",
  };
}

function buildConsoleUrl(
  domain: Domain,
  nodeId: string | null,
  tab: DetailTab,
  win: OverviewTimeWindow,
): string {
  const basePath = domain === "overview" ? "/admin" : `/admin/${domain}`;
  const params = new URLSearchParams();
  if (nodeId) {
    params.set("node", nodeId);
    if (tab && tab !== "realtime") {
      params.set("tab", tab);
    }
  }
  if (domain === "overview" && win !== "Live") {
    params.set("win", win);
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function resolveInitialPublicGroup(): string {
  if (typeof window === "undefined") return "__all__";
  const match = window.location.pathname.match(/^\/s\/([^/]+)\/?$/);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  const params = new URLSearchParams(window.location.search);
  const scoped = params.get("scope") || params.get("group");
  return scoped?.trim() ? scoped.trim() : "__all__";
}

export default function App() {
  const [splashActive, setSplashActive] = useState(false);
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("beacon_theme") === "dark";
  });

  const browserInfo = useMemo(() => detectBrowserEngine(), []);
  const [designPref, setDesignPref] = useState<DesignPreference>(() => {
    if (typeof window === "undefined") return "auto";
    const saved = window.localStorage.getItem("beacon_design_preference");
    if (saved === "material" || saved === "apple" || saved === "auto") return saved;
    return "auto";
  });
  const resolvedDesign = resolveDesignSystem(designPref, browserInfo);
  const [colorPalette, setColorPalette] = useState<ColorPaletteId>(loadSavedColorPalette);
  const [fontFamily, setFontFamily] = useState<FontFamilyId>(loadSavedFontFamily);
  const [fontRoundness, setFontRoundness] = useState<number>(loadSavedFontRoundness);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("beacon_sidebar_collapsed") === "1";
  });
  const initialRoute = useMemo(() => parseConsoleRouteFromLocation(), []);
  const [surface, setSurface] = useState<SurfaceMode>(resolveSurfaceFromPath);
  const [domain, setDomain] = useState<Domain>(initialRoute.domain);
  const [timeWindow, setTimeWindow] = useState<OverviewTimeWindow>(initialRoute.win);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialRoute.nodeId);
  const [drawerTab, setDrawerTab] = useState<DetailTab>(initialRoute.tab);
  const [detailDocked, setDetailDocked] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const saved = window.localStorage.getItem("beacon_detail_docked");
    return saved === null ? true : saved === "1";
  });
  const [isXlViewport, setIsXlViewport] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(min-width: 1280px)").matches;
  });
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [stepUpPrompt, setStepUpPrompt] = useState<{
    reason?: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const isPopStateRef = useRef(false);
  const prevRouteNavRef = useRef(`${initialRoute.domain}|${initialRoute.nodeId ?? ""}`);
  const [compareOpen, setCompareOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [themeStudioOpen, setThemeStudioOpen] = useState(false);
  const [fleetPresetFilter, setFleetPresetFilter] = useState<FleetPresetFilter | null>(null);
  const [compareInitialIds, setCompareInitialIds] = useState<string[] | undefined>(
    undefined,
  );

  // Console search & shared public filter state (M6 O1 + Scoped Status Page)
  const [searchQuery, setSearchQuery] = useState("");
  const [publicGroup, setPublicGroup] = useState<string>(resolveInitialPublicGroup);
  const [publicSearch, setPublicSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [livePaused, setLivePaused] = useState(false);

  const pauseSnapshot =
    livePaused || (surface === "console" && domain === "overview" && timeWindow !== "Live");

  const cp = useControlPlane(pauseSnapshot, surface);
  const { locale, documentLang, t, tForLocale } = useI18n();
  const tToast = useCallback(
    (key: string) => tForLocale(documentLang, key),
    [documentLang, tForLocale],
  );

  const livePausedRef = useRef(livePaused);
  livePausedRef.current = livePaused;

  const toggleLivePaused = useCallback(() => {
    const next = !livePausedRef.current;
    setLivePaused(next);
    cp.setLiveAnnouncement(
      next ? t("topbar.live.pausedAnnouncement") : t("topbar.live.resumedAnnouncement"),
    );
  }, [cp.setLiveAnnouncement, t]);

  useEffect(() => {
    const root = document.documentElement;
    if (livePaused) {
      root.dataset.livePaused = "true";
    } else {
      delete root.dataset.livePaused;
    }
    return () => {
      delete root.dataset.livePaused;
    };
  }, [livePaused]);

  // 按需加载探测任务与主题列表，不阻塞公开状态页首屏 bootstrap
  useEffect(() => {
    if (!cp.initialized || cp.bootstrapping) return;
    if (surface === "console" || selectedNodeId !== null) {
      void cp.loadProbes().catch(() => {});
    }
  }, [cp.initialized, cp.bootstrapping, cp.loadProbes, surface, selectedNodeId]);

  useEffect(() => {
    if (!cp.initialized || cp.bootstrapping) return;
    if (themeStudioOpen || (surface === "console" && domain === "system")) {
      void cp.loadThemes().catch(() => {});
    }
  }, [
    cp.initialized,
    cp.bootstrapping,
    cp.loadThemes,
    surface,
    domain,
    themeStudioOpen,
  ]);

  useDocumentTitle({
    surface,
    domain,
    initialized: cp.initialized,
    authenticated: cp.authenticated,
    siteName: cp.site.site_name,
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    window.localStorage.setItem("beacon_theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    document.documentElement.dataset.design = resolvedDesign;
    window.localStorage.setItem("beacon_design_preference", designPref);
  }, [designPref, resolvedDesign]);

  const paletteUserOverrideRef = useRef<boolean>(hasSavedColorPalette());

  useEffect(() => {
    if (paletteUserOverrideRef.current) return;
    const siteDefault = cp.site.default_palette;
    if (isValidColorPalette(siteDefault)) {
      setColorPalette(siteDefault);
    }
  }, [cp.site.default_palette]);

  useEffect(() => {
    document.documentElement.dataset.palette = colorPalette;
    if (paletteUserOverrideRef.current) {
      window.localStorage.setItem(COLOR_PALETTE_STORAGE_KEY, colorPalette);
    }
  }, [colorPalette]);

  useEffect(() => {
    applyTypographyToDocument(fontFamily, fontRoundness);
    window.localStorage.setItem(FONT_FAMILY_STORAGE_KEY, fontFamily);
    window.localStorage.setItem(FONT_ROUNDNESS_STORAGE_KEY, String(fontRoundness));
  }, [fontFamily, fontRoundness]);

  useEffect(() => {
    const paletteMeta = getColorPaletteMeta(colorPalette);
    const themeColor = dark ? paletteMeta.themeColorDark : paletteMeta.themeColorLight;
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = themeColor;
    const metaStatus = document.querySelector<HTMLMetaElement>(
      'meta[name="apple-mobile-web-app-status-bar-style"]',
    );
    if (metaStatus) metaStatus.content = dark ? "black-translucent" : "default";
  }, [dark, colorPalette]);

  useEffect(() => {
    window.localStorage.setItem(
      "beacon_sidebar_collapsed",
      sidebarCollapsed ? "1" : "0",
    );
  }, [sidebarCollapsed]);

  useEffect(() => {
    window.localStorage.setItem("beacon_detail_docked", detailDocked ? "1" : "0");
  }, [detailDocked]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1280px)");
    const onChange = (e: MediaQueryListEvent) => setIsXlViewport(e.matches);
    setIsXlViewport(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    registerStepUpHandler(
      (reason) =>
        new Promise<boolean>((resolve) => {
          setStepUpPrompt({ reason, resolve });
        }),
    );
    return () => registerStepUpHandler(null);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      isPopStateRef.current = true;
      const nextSurface = resolveSurfaceFromPath();
      setSurface(nextSurface);
      if (nextSurface === "console") {
        const parsed = parseConsoleRouteFromLocation();
        setDomain(parsed.domain);
        setSelectedNodeId(parsed.nodeId);
        setDrawerTab(parsed.tab);
        setTimeWindow(parsed.win);
        prevRouteNavRef.current = `${parsed.domain}|${parsed.nodeId ?? ""}`;
      } else {
        setSelectedNodeId(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || surface !== "console" || !cp.initialized) {
      return;
    }
    if (isPopStateRef.current) {
      isPopStateRef.current = false;
      return;
    }
    const targetUrl = buildConsoleUrl(domain, selectedNodeId, drawerTab, timeWindow);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    const navKey = `${domain}|${selectedNodeId ?? ""}`;
    const navChanged = navKey !== prevRouteNavRef.current;
    prevRouteNavRef.current = navKey;
    if (currentUrl !== targetUrl) {
      if (navChanged) {
        window.history.pushState({}, "", targetUrl);
      } else {
        window.history.replaceState({}, "", targetUrl);
      }
    }
  }, [surface, cp.initialized, domain, selectedNodeId, drawerTab, timeWindow]);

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

  const formatDesignPrefLabel = (pref: DesignPreference) =>
    pref === "auto"
      ? tToast("toast.designAuto").replace("{browser}", browserInfo.label)
      : pref === "apple"
        ? "LiquidGlass"
        : tToast("toast.designMaterial");

  const cycleDesignPref = () => {
    setDesignPref((cur) => {
      const next: DesignPreference =
        cur === "auto" ? "material" : cur === "material" ? "apple" : "auto";
      toast.success(
        tToast("toast.designStyleSwitched").replace("{label}", formatDesignPrefLabel(next)),
      );
      return next;
    });
  };

  const handleSelectDesignPref = (next: DesignPreference) => {
    setDesignPref(next);
    toast.success(
      tToast("toast.designStyleSwitched").replace("{label}", formatDesignPrefLabel(next)),
    );
  };

  const handleSelectColorPalette = (next: ColorPaletteId) => {
    paletteUserOverrideRef.current = true;
    setColorPalette(next);
    const paletteName = getColorPaletteLabels(getColorPaletteMeta(next), documentLang).name;
    toast.success(tToast("toast.paletteSwitched").replace("{name}", paletteName));
  };

  const handleSelectFontFamily = (next: FontFamilyId) => {
    setFontFamily(next);
    const fontName = next === "allo" ? "Allo Variable" : "Times New Roman";
    toast.success(tToast("toast.fontSwitched").replace("{name}", fontName));
  };

  const handleChangeFontRoundness = (next: number) => {
    setFontRoundness(clampFontRoundness(next));
  };

  const handleSaveSiteDefaultPalette = async (next: ColorPaletteId) => {
    try {
      const updated = await patchSettings({ default_palette: next });
      cp.setSite(updated);
      const paletteName = getColorPaletteLabels(getColorPaletteMeta(next), documentLang).name;
      toast.success(tToast("toast.defaultPaletteSaved").replace("{name}", paletteName));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tToast("toast.defaultPaletteFailed"));
    }
  };

  const cycleColorPalette = () => {
    const idx = COLOR_PALETTES.findIndex((p) => p.id === colorPalette);
    const next = COLOR_PALETTES[(idx + 1) % COLOR_PALETTES.length].id;
    handleSelectColorPalette(next);
  };

  const navigateSurface = (next: SurfaceMode) => {
    if (
      next === "public" &&
      cp.site.public_view_mode !== "minimal" &&
      cp.site.public_view_mode !== "spatial"
    ) {
      window.location.assign("/");
      return;
    }
    const targetUrl =
      next === "console"
        ? buildConsoleUrl(domain, selectedNodeId, drawerTab, timeWindow)
        : "/";
    if (`${window.location.pathname}${window.location.search}` !== targetUrl) {
      window.history.pushState({}, "", targetUrl);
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

  const nodeCount = useNodeCount();
  const { groups, allTags } = useNodeGroupsAndTags();
  const hasSelectedNode = useNodeExists(selectedNodeId);
  const hasEditingNode = useNodeExists(editingNodeId);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const firingCount = useMemo(
    () => cp.events.filter((e) => e.status === "firing").length,
    [cp.events],
  );

  const handleToggleMute = useCallback(async (nodeId: string) => {
    const now = Math.floor(Date.now() / 1000);
    const target = getTelemetryNodeById(nodeId);
    const nextMuted = target && target.muted_until > now ? 0 : now + 7200;
    try {
      await batchPatchNodes({ ids: [nodeId], muted_until: nextMuted });
      cp.setNodes((prev) =>
        prev.map((n) => (n.id === nodeId ? { ...n, muted_until: nextMuted } : n)),
      );
      if (target) {
        toast.success(
          (nextMuted > 0 ? tToast("toast.nodeMuted") : tToast("toast.nodeUnmuted")).replace(
            "{name}",
            target.name,
          ),
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tToast("toast.actionFailed"));
    }
  }, [cp.setNodes, tToast]);

  const handleSaveNode = async (nodeId: string, patch: NodePatch) => {
    try {
      const updated = await putNode(nodeId, patch);
      cp.setNodes((prev) => prev.map((n) => (n.id === nodeId ? updated : n)));
      toast.success(tToast("toast.nodeSaved").replace("{name}", updated.name));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tToast("toast.nodeSaveFailed"));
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
      toast.success(
        tToast("toast.nodeRenewed")
          .replace("{name}", node.name)
          .replace("{days}", String(cycleDays)),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tToast("toast.nodeRenewFailed"));
    }
  };

  const handleImportAssets = async (
    items: NodeAssetExportItem[],
  ): Promise<{ updated: number; skipped: number }> => {
    let updated = 0;
    let skipped = 0;
    const updatedMap = new Map<string, NodeItem>();
    const nodeById = new Map<string, NodeItem>();
    const nodeByName = new Map<string, NodeItem>();
    const currentNodes = getTelemetryNodes();
    for (const node of currentNodes) {
      nodeById.set(node.id, node);
      if (node.name && !nodeByName.has(node.name)) {
        nodeByName.set(node.name, node);
      }
    }

    const matched: Array<{ target: NodeItem; item: NodeAssetExportItem }> = [];
    for (const item of items) {
      const target =
        nodeById.get(item.id) ?? (item.name ? nodeByName.get(item.name) : undefined);
      if (!target) {
        skipped++;
        continue;
      }
      matched.push({ target, item });
    }

    const groups = groupByKey(matched, (entry) => entry.target.id);
    await runWithConcurrency(groups, DEFAULT_BATCH_CONCURRENCY, async (group) => {
      for (const { target, item } of group) {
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
    });

    if (updatedMap.size > 0) {
      cp.setNodes((prev) => prev.map((n) => updatedMap.get(n.id) ?? n));
      toast.success(tToast("toast.assetsImported").replace("{count}", String(updated)));
    }
    return { updated, skipped };
  };

  const handleDeleteNode = useCallback(async (nodeId: string) => {
    const target = getTelemetryNodeById(nodeId);
    try {
      await deleteNode(nodeId);
      cp.setNodes((prev) => prev.filter((n) => n.id !== nodeId));
      setSelectedNodeId((prev) => (prev === nodeId ? null : prev));
      toast.success(tToast("toast.nodeRemoved").replace("{name}", target?.name ?? nodeId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tToast("toast.nodeRemoveFailed"));
    }
  }, [cp.setNodes, tToast]);

  const handleOpenCompare = useCallback((initialIds?: string[]) => {
    setCompareInitialIds(initialIds);
    setCompareOpen(true);
  }, []);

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
    void cp.loadCoreData().catch(() => {});
    toast.info(tToast("toast.logoutDone"));
  };

  const content = (() => {
  if (cp.bootstrapping) {
    return (
      <PageShell
        className="min-h-screen bg-background px-4 py-6 sm:px-6"
        mainClassName="mx-auto max-w-6xl space-y-5"
      >
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex items-center gap-3">
            <Skeleton className="size-7 rounded-lg" />
            <Skeleton className="h-4 w-36" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-24 rounded-full" />
            <Skeleton className="size-8 rounded-full" />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
              <Skeleton className="h-12 w-full rounded-md" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      </PageShell>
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
              await Promise.all([cp.loadCoreData(), cp.loadAdminData()]);
              toast.success(`初始化完成，欢迎 ${res.username}`);
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : "系统初始化失败";
            }
          }}
        />
        {commandOpen && (
          <CommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            designPref={designPref}
            resolvedDesign={resolvedDesign}
            colorPalette={colorPalette}
            dark={dark}
            onSelectDomain={setDomain}
            onSelectNode={(id) => setSelectedNodeId(id)}
            onNavigateSurface={navigateSurface}
            onCycleDesignPref={cycleDesignPref}
            onCycleColorPalette={cycleColorPalette}
            onToggleDark={() => setDark((d) => !d)}
            onOpenCompare={() => {
              setCompareInitialIds(undefined);
              setCompareOpen(true);
            }}
          />
        )}

        <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </Suspense>
    );
  }

  const demoBanner = cp.demoMode ? (
    <div className="relative z-40 border-b border-amber-500/30 bg-amber-500/15 px-3 py-1.5 text-center text-xs font-medium text-amber-800 backdrop-blur dark:text-amber-300">
      {t("topbar.demoBanner")}
    </div>
  ) : null;

  if (surface === "public") {
    return (
      <>
        <Suspense fallback={null}>
          <MinimalPublicView
            topBanner={demoBanner}
            topBannerLabel={t("landmark.demoBanner")}
            site={cp.site}
            themes={cp.themes}
            events={cp.events}
            uptimeMap={cp.uptimeMap}
            incidents={cp.incidents}
            dark={dark}
            designPref={designPref}
            resolvedDesign={resolvedDesign}
            browserLabel={browserInfo.label}
            onCycleDesignPref={cycleDesignPref}
            colorPalette={colorPalette}
            onSelectColorPalette={handleSelectColorPalette}
            onOpenThemeStudio={() => setThemeStudioOpen(true)}
            selectedGroup={publicGroup}
            onSelectGroup={setPublicGroup}
            searchQuery={publicSearch}
            onSearchChange={setPublicSearch}
            onToggleDark={() => setDark((d) => !d)}
            livePaused={livePaused}
            onToggleLivePaused={toggleLivePaused}
            onSwitchViewMode={handlePublicViewSwitch}
            onSelectNode={setSelectedNodeId}
            onOpenConsole={() => navigateSurface("console")}
          />
        </Suspense>
        {selectedNodeId !== null && (
          <Suspense fallback={null}>
            <NodeDetailDrawer
              nodeId={selectedNodeId}
              probes={cp.probes}
              rules={cp.rules}
              events={cp.events}
              audits={cp.audits}
              serverVersion={cp.appVer}
              readOnly
              maskIp={cp.site.mask_ip_on_public}
              onClose={() => setSelectedNodeId(null)}
              onSelectNode={setSelectedNodeId}
              onToggleMute={handleToggleMute}
            />
          </Suspense>
        )}
        {commandOpen && (
          <Suspense fallback={null}>
            <CommandPalette
              open={commandOpen}
              onOpenChange={setCommandOpen}
              designPref={designPref}
              resolvedDesign={resolvedDesign}
              colorPalette={colorPalette}
              dark={dark}
              onSelectDomain={setDomain}
              onSelectNode={(id) => setSelectedNodeId(id)}
              onNavigateSurface={navigateSurface}
              onCycleDesignPref={cycleDesignPref}
              onCycleColorPalette={cycleColorPalette}
              onOpenThemeStudio={() => setThemeStudioOpen(true)}
              onToggleDark={() => setDark((d) => !d)}
              onOpenCompare={() => {
                setCompareInitialIds(undefined);
                setCompareOpen(true);
              }}
            />
          </Suspense>
        )}

        {themeStudioOpen && (
          <Suspense fallback={null}>
            <ThemeStudioModal
              open={themeStudioOpen}
              onOpenChange={setThemeStudioOpen}
              dark={dark}
              onToggleDark={() => setDark((d) => !d)}
              designPref={designPref}
              resolvedDesign={resolvedDesign}
              browserLabel={browserInfo.label}
              onSelectDesignPref={handleSelectDesignPref}
              colorPalette={colorPalette}
              onSelectColorPalette={handleSelectColorPalette}
              fontFamily={fontFamily}
              onSelectFontFamily={handleSelectFontFamily}
              fontRoundness={fontRoundness}
              onChangeFontRoundness={handleChangeFontRoundness}
              siteDefaultPalette={cp.site.default_palette}
              canSaveSiteDefault={cp.authenticated}
              onSaveSiteDefaultPalette={handleSaveSiteDefaultPalette}
            />
          </Suspense>
        )}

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
          passkeyEnabled={cp.passkeyEnabled}
          onToggleDark={() => setDark((d) => !d)}
          onLogin={async (username, password, totpCode) => {
            try {
              const res = await loginAdmin(username, password, totpCode);
              if (res.requires_totp && !res.authenticated) {
                return { ok: false, requiresTotp: true };
              }
              cp.setAuthenticated(true);
              cp.setAdminUsername(res.username);
              await Promise.all([cp.loadCoreData(), cp.loadAdminData()]);
              toast.success(`欢迎回来，${res.username}`);
              return { ok: true };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : "登录失败",
              };
            }
          }}
          onPasskeyLogin={async () => {
            try {
              const { loginWithPasskey } = await import("./utils/webauthn");
              const res = await loginWithPasskey();
              cp.setAuthenticated(true);
              cp.setAdminUsername(res.username);
              await Promise.all([cp.loadCoreData(), cp.loadAdminData()]);
              toast.success(`Passkey 验证成功，欢迎回来 ${res.username}`);
              return { ok: true };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : "Passkey 登录失败",
              };
            }
          }}
          onBackToPublic={() => navigateSurface("public")}
        />
        {commandOpen && (
          <CommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            designPref={designPref}
            resolvedDesign={resolvedDesign}
            colorPalette={colorPalette}
            dark={dark}
            onSelectDomain={setDomain}
            onSelectNode={(id) => setSelectedNodeId(id)}
            onNavigateSurface={navigateSurface}
            onCycleDesignPref={cycleDesignPref}
            onCycleColorPalette={cycleColorPalette}
            onToggleDark={() => setDark((d) => !d)}
            onOpenCompare={() => {
              setCompareInitialIds(undefined);
              setCompareOpen(true);
            }}
          />
        )}

        <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </Suspense>
    );
  }

  const useDockedDetail = isXlViewport && detailDocked;
  const toggleDetailDocked = () => {
    setDetailDocked((prev) => {
      const next = !prev;
      toast.success(next ? tToast("toast.detailDocked") : tToast("toast.detailFloating"));
      return next;
    });
  };

  const consoleDetailNode =
    selectedNodeId !== null ? (
      <ErrorBoundary label="节点详情" compact>
        <Suspense fallback={null}>
          <NodeDetailDrawer
            nodeId={selectedNodeId}
            probes={cp.probes}
            rules={cp.rules}
            events={cp.events}
            audits={cp.audits}
            serverVersion={cp.appVer}
            docked={useDockedDetail}
            onToggleDocked={toggleDetailDocked}
            activeTab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={() => {
              setSelectedNodeId(null);
              setDrawerTab("realtime");
            }}
            onSelectNode={setSelectedNodeId}
            onToggleMute={handleToggleMute}
            onEditNode={(id) => {
              setSelectedNodeId(null);
              setEditingNodeId(id);
            }}
            onDeleteNode={handleDeleteNode}
          />
        </Suspense>
      </ErrorBoundary>
    ) : null;

  const renderActiveDomainView = () => {
    switch (domain) {
      case "overview":
        return (
          <OverviewView
            key="overview"
            active={surface === "console" && domain === "overview"}
            site={cp.site}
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
          />
        );
      case "fleet":
        return (
          <FleetView
            key="fleet"
            searchQuery={searchQuery}
            groups={groups}
            allTags={allTags}
            serverVersion={cp.appVer}
            presetFilter={fleetPresetFilter}
            onNodesChange={cp.setNodes}
            onClearSearch={() => setSearchQuery("")}
            onSelectNode={setSelectedNodeId}
            onEditNode={setEditingNodeId}
            onOpenCompare={handleOpenCompare}
            onNavigateSystem={() => setDomain("enroll")}
          />
        );
      case "probes":
        return (
          <ProbesView
            key="probes"
            active={surface === "console" && domain === "probes"}
            probes={cp.probes}
            normalizedQuery={normalizedQuery}
            onProbesChange={cp.setProbes}
            onSelectNode={setSelectedNodeId}
          />
        );
      case "alerting":
        return (
          <AlertingView
            key="alerting"
            site={cp.site}
            onSiteChange={cp.setSite}
            probes={cp.probes}
            rules={cp.rules}
            channels={cp.channels}
            events={cp.events}
            onRulesChange={cp.setRules}
            onChannelsChange={cp.setChannels}
            onEventsChange={cp.setEvents}
            onSelectNode={setSelectedNodeId}
            onToggleMute={handleToggleMute}
          />
        );
      case "enroll":
        return (
          <EnrollView
            key="enroll"
            authenticated={cp.authenticated}
            initialized={cp.initialized}
            groups={groups}
            allTags={allTags}
            probes={cp.probes}
            activeEnrollToken={cp.activeEnrollToken}
            onEnrollTokenChange={cp.setActiveEnrollToken}
          />
        );
      case "security":
        return (
          <SecurityView
            key="security"
            adminUsername={cp.adminUsername}
            appVer={cp.appVer}
          />
        );
      case "audit":
        return (
          <AuditView
            key="audit"
            audits={cp.audits}
            auditNextCursor={cp.auditNextCursor}
            auditHasMore={cp.auditHasMore}
            normalizedQuery={normalizedQuery}
            onAuditsReplace={cp.replaceAudits}
            onAuditsAppend={cp.appendAudits}
          />
        );
      case "system":
        return (
          <SystemView
            key="system"
            site={cp.site}
            themes={cp.themes}
            appVer={cp.appVer}
            colorPalette={colorPalette}
            onSelectColorPalette={handleSelectColorPalette}
            onOpenThemeStudio={() => setThemeStudioOpen(true)}
            onSiteChange={cp.setSite}
            onThemesChange={cp.setThemes}
            onImportAssets={handleImportAssets}
          />
        );
    }
  };

  return (
    <>
      <Suspense fallback={null}>
        <ConsoleLayout
          topBanner={demoBanner}
          topBannerLabel={t("landmark.demoBanner")}
        site={cp.site}
        domain={domain}
        onDomainChange={setDomain}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
        designPref={designPref}
        resolvedDesign={resolvedDesign}
        browserLabel={browserInfo.label}
        onCycleDesignPref={cycleDesignPref}
        colorPalette={colorPalette}
        onSelectColorPalette={handleSelectColorPalette}
        onOpenThemeStudio={() => setThemeStudioOpen(true)}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        wsConnected={cp.wsConnected}
        livePaused={livePaused}
        onToggleLivePaused={toggleLivePaused}
        appVer={cp.appVer}
        adminUsername={cp.adminUsername}
        nodeCount={nodeCount}
        probeCount={cp.probes.length}
        firingCount={firingCount}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onNavigateSurface={navigateSurface}
        onLogout={() => void handleLogout()}
        rightPanel={useDockedDetail && hasSelectedNode ? consoleDetailNode : null}
      >
        <Suspense
          fallback={
            <div className="space-y-4">
              <Skeleton className="h-8 w-44 rounded-lg" />
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-24 rounded-xl" />
              </div>
              <Skeleton className="h-72 w-full rounded-xl" />
            </div>
          }
        >
        <TransitionPanel
          activeIndex={DOMAIN_ORDER.indexOf(domain)}
          transition={{ duration: 0.22, ease: "easeOut" }}
          variants={PANEL_VARIANTS}
        >
          {renderActiveDomainView()}
        </TransitionPanel>
        </Suspense>
      </ConsoleLayout>
      </Suspense>

      {!useDockedDetail && consoleDetailNode}
      {hasEditingNode && editingNodeId !== null && (
        <Suspense fallback={null}>
          <NodeEditModal
            nodeId={editingNodeId}
            onClose={() => setEditingNodeId(null)}
            onSave={handleSaveNode}
            onMigrated={cp.loadCoreData}
          />
        </Suspense>
      )}
      {compareOpen && (
        <Suspense fallback={null}>
          <NodeCompareModal
            open={compareOpen}
            initialNodeIds={compareInitialIds}
            onClose={() => setCompareOpen(false)}
          />
        </Suspense>
      )}
      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onOpenChange={setCommandOpen}
            designPref={designPref}
            resolvedDesign={resolvedDesign}
            colorPalette={colorPalette}
            dark={dark}
            onSelectDomain={setDomain}
            onSelectNode={(id) => setSelectedNodeId(id)}
            onNavigateSurface={navigateSurface}
            onCycleDesignPref={cycleDesignPref}
            onCycleColorPalette={cycleColorPalette}
            onOpenThemeStudio={() => setThemeStudioOpen(true)}
            onToggleDark={() => setDark((d) => !d)}
            onOpenCompare={() => {
              setCompareInitialIds(undefined);
              setCompareOpen(true);
            }}
            onQuickFilterFleet={(preset) => {
              setDomain("fleet");
              setFleetPresetFilter({ ...preset, nonce: Date.now() });
            }}
          />
        </Suspense>
      )}
      {themeStudioOpen && (
        <Suspense fallback={null}>
          <ThemeStudioModal
            open={themeStudioOpen}
            onOpenChange={setThemeStudioOpen}
            dark={dark}
            onToggleDark={() => setDark((d) => !d)}
            designPref={designPref}
            resolvedDesign={resolvedDesign}
            browserLabel={browserInfo.label}
            onSelectDesignPref={handleSelectDesignPref}
            colorPalette={colorPalette}
            onSelectColorPalette={handleSelectColorPalette}
            fontFamily={fontFamily}
            onSelectFontFamily={handleSelectFontFamily}
            fontRoundness={fontRoundness}
            onChangeFontRoundness={handleChangeFontRoundness}
            siteDefaultPalette={cp.site.default_palette}
            canSaveSiteDefault={cp.authenticated}
            onSaveSiteDefaultPalette={handleSaveSiteDefaultPalette}
          />
        </Suspense>
      )}

      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
    </>
  );
  })();

  return (
    <ErrorBoundary label="Beacon">
      <div inert={splashActive}>
        <LangRegion lang={locale} asChild>
        <a
          href={`#${MAIN_CONTENT_ID}`}
          onClick={(e) => {
            const main = document.getElementById(MAIN_CONTENT_ID);
            if (main) {
              e.preventDefault();
              main.focus();
            }
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-on-primary focus:shadow-md"
        >
          {t("a11y.skipToMain")}
        </a>
        </LangRegion>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {cp.liveAnnouncement}
        </div>
        {content}
      </div>
      <PwaLaunchSplash
        bootstrapping={cp.bootstrapping}
        siteName={cp.site.site_name}
        dark={dark}
        onActiveChange={setSplashActive}
      />
      {stepUpPrompt && (
        <Suspense fallback={null}>
          <StepUpAuthModal
            open
            reason={stepUpPrompt.reason}
            passkeyEnabled={cp.passkeyEnabled}
            onSuccess={() => {
              const p = stepUpPrompt;
              setStepUpPrompt(null);
              p.resolve(true);
            }}
            onCancel={() => {
              const p = stepUpPrompt;
              setStepUpPrompt(null);
              p.resolve(false);
            }}
          />
        </Suspense>
      )}
    </ErrorBoundary>
  );
}

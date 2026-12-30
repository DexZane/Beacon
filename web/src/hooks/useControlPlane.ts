import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/sonner";
import {
  connectStream,
  fetchAlertChannels,
  fetchAlertEvents,
  fetchAlertRules,
  fetchAuditLogs,
  fetchBootstrap,
  fetchIncidents,
  fetchNodes,
  fetchNodesUptime,
  fetchProbes,
  fetchThemes,
} from "../api/client";
import type { SurfaceMode } from "../components/ConsoleLayout";
import {
  applyTelemetrySnapshot,
  setTelemetryNodes,
  type SnapshotNode,
} from "../stores/telemetryStore";
import {
  createVisibilityManagedStream,
  shouldEnableTelemetryStream,
} from "../utils/streamLifecycle";
import type {
  AlertEvent,
  AlertRule,
  AuditLogItem,
  IncidentItem,
  NodeUptimeSummary,
  NotificationChannel,
  ProbeTask,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";

export const DEFAULT_SITE: SiteSettings = {
  site_name: "Beacon 观测台",
  description: "",
  public_view_mode: "minimal",
  default_palette: "rainbow",
  mask_ip_on_public: true,
  mask_billing_on_public: true,
  mask_conns_on_public: false,
  report_interval_ms: 2000,
  logo_url: "",
  primary_color: "",
  custom_css: "",
  bg_type: "image",
  bg_url: "/branding/rainbow-bg.jpg",
  bg_poster_url: "",
  bg_blur: 2,
  bg_overlay_opacity: 25,
  mascot_enabled: true,
  mascot_name: "Beca",
  mascot_normal_url: "/branding/beca-normal.webp",
  mascot_warning_url: "/branding/beca-warning.webp",
  mascot_offline_url: "/branding/beca-offline.webp",
  mascot_night_url: "/branding/beca-night.webp",
  mascot_greeting: "",
};

const BUILTIN_THEMES_FALLBACK: ThemeInfo[] = [
  {
    id: "minimal",
    name: "极简风",
    version: "builtin",
    author: "Beacon",
    description: "极简专业状态页",
    entry: "index.html",
    builtin: true,
  },
  {
    id: "spatial",
    name: "空间玻璃",
    version: "builtin",
    author: "Beacon",
    description: "HAVEN 空间玻璃看板",
    entry: "index.html",
    builtin: true,
  },
];

export function useControlPlane(pauseSnapshot: boolean, surface: SurfaceMode) {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminUsername, setAdminUsername] = useState("admin");
  const [appVer, setAppVer] = useState("v1.0.0");
  const [demoMode, setDemoMode] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [site, setSite] = useState<SiteSettings>(DEFAULT_SITE);
  const [themes, setThemes] = useState<ThemeInfo[]>(BUILTIN_THEMES_FALLBACK);
  const [probes, setProbes] = useState<ProbeTask[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [uptimeMap, setUptimeMap] = useState<Record<string, NodeUptimeSummary>>({});
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [audits, setAudits] = useState<AuditLogItem[]>([]);
  const [auditNextCursor, setAuditNextCursor] = useState(0);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [activeEnrollToken, setActiveEnrollToken] = useState("");

  const pauseSnapshotRef = useRef(pauseSnapshot);
  pauseSnapshotRef.current = pauseSnapshot;
  const surfaceRef = useRef<SurfaceMode>(surface);
  surfaceRef.current = surface;
  const authenticatedRef = useRef(authenticated);
  authenticatedRef.current = authenticated;
  const initialSurfaceRef = useRef<SurfaceMode>(surface);
  const pendingSnapshotRef = useRef<SnapshotNode[] | null>(null);
  const publicStatusLoadedRef = useRef(false);
  const publicStatusPromiseRef = useRef<Promise<void> | null>(null);
  const resyncPromiseRef = useRef<Promise<void> | null>(null);
  const probesLoadedRef = useRef(false);
  const probesPromiseRef = useRef<Promise<void> | null>(null);
  const themesLoadedRef = useRef(false);
  const themesPromiseRef = useRef<Promise<void> | null>(null);

  const loadCoreData = useCallback(async (signal?: AbortSignal) => {
    const [nextNodes, nextEvents] = await Promise.all([
      fetchNodes(signal),
      fetchAlertEvents(50, signal),
    ]);
    if (signal?.aborted) return;
    setTelemetryNodes(nextNodes ?? []);
    setEvents(nextEvents ?? []);
  }, []);

  const loadPublicStatusData = useCallback(async (signal?: AbortSignal, force = false) => {
    if (!force && publicStatusLoadedRef.current) return;
    if (!force && publicStatusPromiseRef.current) return publicStatusPromiseRef.current;
    const promise = Promise.all([
      fetchNodesUptime(30, signal).catch(() => null),
      fetchIncidents(10, signal).catch(() => null),
    ])
      .then(([nextUptime, nextIncidents]) => {
        if (signal?.aborted) return;
        if (nextUptime !== null) {
          setUptimeMap(nextUptime ?? {});
        }
        if (nextIncidents !== null) {
          setIncidents(nextIncidents ?? []);
        }
        if (nextUptime !== null || nextIncidents !== null) {
          publicStatusLoadedRef.current = true;
        }
      })
      .finally(() => {
        if (publicStatusPromiseRef.current === promise) {
          publicStatusPromiseRef.current = null;
        }
      });
    publicStatusPromiseRef.current = promise;
    return promise;
  }, []);

  const loadProbes = useCallback(async (force = false) => {
    if (!force && probesLoadedRef.current) return;
    if (probesPromiseRef.current) return probesPromiseRef.current;
    const promise = fetchProbes()
      .then((nextProbes) => {
        setProbes(nextProbes ?? []);
        probesLoadedRef.current = true;
      })
      .finally(() => {
        probesPromiseRef.current = null;
      });
    probesPromiseRef.current = promise;
    return promise;
  }, []);

  const loadThemes = useCallback(async (force = false) => {
    if (!force && themesLoadedRef.current) return;
    if (themesPromiseRef.current) return themesPromiseRef.current;
    const promise = fetchThemes()
      .then((nextThemes) => {
        setThemes(nextThemes && nextThemes.length > 0 ? nextThemes : BUILTIN_THEMES_FALLBACK);
        themesLoadedRef.current = true;
      })
      .catch(() => {
        setThemes(BUILTIN_THEMES_FALLBACK);
      })
      .finally(() => {
        themesPromiseRef.current = null;
      });
    themesPromiseRef.current = promise;
    return promise;
  }, []);

  const loadAdminData = useCallback(async () => {
    const [nextRules, nextChannels, auditPage] = await Promise.all([
      fetchAlertRules(),
      fetchAlertChannels(),
      fetchAuditLogs({ limit: 50 }),
    ]);
    setRules(nextRules ?? []);
    setChannels(nextChannels ?? []);
    setAudits(auditPage.items);
    setAuditNextCursor(auditPage.next_cursor);
    setAuditHasMore(auditPage.has_more);
  }, []);

  const replaceAudits = useCallback(
    (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => {
      setAudits(items);
      setAuditNextCursor(nextCursor);
      setAuditHasMore(hasMore);
    },
    [],
  );

  const appendAudits = useCallback(
    (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => {
      setAudits((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        return [...prev, ...items.filter((a) => !seen.has(a.id))];
      });
      setAuditNextCursor(nextCursor);
      setAuditHasMore(hasMore);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const isSetupPath = typeof window !== "undefined" && window.location.pathname === "/setup";
    const isPublicMount = !isSetupPath && initialSurfaceRef.current === "public";
    (async () => {
      try {
        // 按路由门控并行拉取：/setup 跳过推测请求，/ 并行拉取核心与公开状态数据，/admin 仅拉取核心数据
        const coreDataPromise = isSetupPath
          ? null
          : loadCoreData(controller.signal).catch(() => undefined);
        const publicStatusPromise = isPublicMount
          ? loadPublicStatusData(controller.signal).catch(() => undefined)
          : null;
        const boot = await fetchBootstrap();
        if (cancelled) return;
        setInitialized(boot.initialized);
        setSite(boot.site);
        setAuthenticated(boot.authenticated);
        if (boot.username) setAdminUsername(boot.username);
        if (boot.version) setAppVer(boot.version);
        setDemoMode(Boolean(boot.demo_mode));
        setPasskeyEnabled(Boolean(boot.passkey_enabled));
        if (!boot.initialized) {
          controller.abort();
          if (window.location.pathname !== "/setup") {
            window.history.replaceState({}, "", "/setup");
          }
          return;
        }
        if (isSetupPath) {
          await Promise.all([
            loadCoreData(controller.signal).catch(() => undefined),
            initialSurfaceRef.current === "public"
              ? loadPublicStatusData(controller.signal).catch(() => undefined)
              : Promise.resolve(),
          ]);
        } else {
          await Promise.all([
            coreDataPromise ?? Promise.resolve(),
            publicStatusPromise ?? Promise.resolve(),
          ]);
        }
        // 管理员扩展数据在后台非阻塞拉取，不拖慢首屏渲染
        if (boot.authenticated && !cancelled) {
          void loadAdminData().catch(() => undefined);
        }
      } catch (err) {
        if (!cancelled) {
          toast.error(
            err instanceof Error ? `无法连接控制面：${err.message}` : "无法连接控制面",
          );
        }
      } finally {
        if (!cancelled) setBootstrapping(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [loadCoreData, loadPublicStatusData, loadAdminData]);

  useEffect(() => {
    if (!initialized || bootstrapping || surface !== "public") return;
    if (publicStatusLoadedRef.current) return;
    const controller = new AbortController();
    void loadPublicStatusData(controller.signal).catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [initialized, bootstrapping, surface, loadPublicStatusData]);

  const applySnapshot = useCallback((incomingNodes: SnapshotNode[]) => {
    const { hasUnknownNode } = applyTelemetrySnapshot(incomingNodes);
    if (hasUnknownNode) {
      void fetchNodes()
        .then((fresh) => setTelemetryNodes(fresh ?? []))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (
      !pauseSnapshot &&
      pendingSnapshotRef.current &&
      (typeof document === "undefined" || document.visibilityState !== "hidden")
    ) {
      const flush = pendingSnapshotRef.current;
      pendingSnapshotRef.current = null;
      applySnapshot(flush);
    }
  }, [pauseSnapshot, applySnapshot]);

  const streamEnabled = shouldEnableTelemetryStream({
    bootstrapping,
    initialized,
    surface,
    authenticated,
  });

  useEffect(() => {
    if (!streamEnabled) {
      setWsConnected(false);
      return;
    }

    const resyncAfterSuspend = () => {
      if (resyncPromiseRef.current) return resyncPromiseRef.current;
      const tasks: Promise<unknown>[] = [loadCoreData().catch(() => undefined)];
      if (surfaceRef.current === "public") {
        tasks.push(loadPublicStatusData(undefined, true).catch(() => undefined));
      }
      if (authenticatedRef.current) {
        tasks.push(loadAdminData().catch(() => undefined));
      }
      const promise = Promise.all(tasks)
        .then(() => undefined)
        .finally(() => {
          if (resyncPromiseRef.current === promise) {
            resyncPromiseRef.current = null;
          }
        });
      resyncPromiseRef.current = promise;
      return promise;
    };

    return createVisibilityManagedStream({
      connect: () =>
        connectStream((msg) => {
          if (msg.type === "snapshot") {
            const incomingNodes = Array.isArray(msg.nodes) ? msg.nodes : [];
            if (pauseSnapshotRef.current) {
              pendingSnapshotRef.current = incomingNodes;
              return;
            }
            if (typeof document !== "undefined" && document.visibilityState === "hidden") {
              pendingSnapshotRef.current = incomingNodes;
              return;
            }
            applySnapshot(incomingNodes);
          } else if (msg.type === "alert") {
            setEvents((prev) => [
              msg.event,
              ...prev.filter((e) => e.id !== msg.event.id),
            ]);
            const isEn = typeof document !== "undefined" && document.documentElement.lang === "en-US";
            if (msg.event.status === "firing") {
              setLiveAnnouncement(
                isEn
                  ? `Alert triggered: ${msg.event.node_name} · ${msg.event.rule_name}`
                  : `告警触发：${msg.event.node_name} · ${msg.event.rule_name}`,
              );
              toast.warning(`${msg.event.node_name} · ${msg.event.rule_name}`);
            } else {
              setLiveAnnouncement(
                isEn
                  ? `Alert resolved: ${msg.event.node_name} · ${msg.event.rule_name}`
                  : `告警恢复：${msg.event.node_name} · ${msg.event.rule_name}`,
              );
              toast.success(
                isEn
                  ? `${msg.event.node_name} · ${msg.event.rule_name} resolved`
                  : `${msg.event.node_name} · ${msg.event.rule_name} 已恢复`,
              );
            }
          } else if (msg.type === "audit") {
            setAudits((prev) => [
              msg.item,
              ...prev.filter((a) => a.id !== msg.item.id),
            ]);
          }
        }, setWsConnected),
      onSuspend: () => {
        pendingSnapshotRef.current = null;
      },
      onVisibleWhileWarm: () => {
        if (pendingSnapshotRef.current && !pauseSnapshotRef.current) {
          const flush = pendingSnapshotRef.current;
          pendingSnapshotRef.current = null;
          applySnapshot(flush);
        }
      },
      onResync: resyncAfterSuspend,
      onStatusChange: setWsConnected,
    });
  }, [streamEnabled, applySnapshot, loadCoreData, loadPublicStatusData, loadAdminData]);

  return {
    bootstrapping,
    initialized,
    setInitialized,
    authenticated,
    setAuthenticated,
    adminUsername,
    setAdminUsername,
    appVer,
    demoMode,
    passkeyEnabled,
    wsConnected,
    liveAnnouncement,
    setLiveAnnouncement,
    site,
    setSite,
    themes,
    setThemes,
    setNodes: setTelemetryNodes,
    probes,
    setProbes,
    rules,
    setRules,
    channels,
    setChannels,
    events,
    setEvents,
    uptimeMap,
    setUptimeMap,
    incidents,
    setIncidents,
    audits,
    setAudits,
    auditNextCursor,
    auditHasMore,
    replaceAudits,
    appendAudits,
    activeEnrollToken,
    setActiveEnrollToken,
    loadCoreData,
    loadPublicStatusData,
    loadProbes,
    loadThemes,
    loadAdminData,
  };
}

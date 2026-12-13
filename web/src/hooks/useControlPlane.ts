import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  connectStream,
  fetchAlertChannels,
  fetchAlertEvents,
  fetchAlertRules,
  fetchAuditLogs,
  fetchBootstrap,
  fetchNodes,
  fetchProbes,
  fetchThemes,
} from "../api/client";
import type {
  AlertEvent,
  AlertRule,
  AuditLogItem,
  NodeItem,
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

export function useControlPlane(pauseSnapshot: boolean) {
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
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [probes, setProbes] = useState<ProbeTask[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [audits, setAudits] = useState<AuditLogItem[]>([]);
  const [auditNextCursor, setAuditNextCursor] = useState(0);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [activeEnrollToken, setActiveEnrollToken] = useState("");

  const pauseSnapshotRef = useRef(pauseSnapshot);
  pauseSnapshotRef.current = pauseSnapshot;

  const loadPublicData = useCallback(async () => {
    const [nextNodes, nextProbes, nextEvents, nextThemes] = await Promise.all([
      fetchNodes(),
      fetchProbes(),
      fetchAlertEvents(50),
      fetchThemes().catch(() => BUILTIN_THEMES_FALLBACK),
    ]);
    setNodes(nextNodes ?? []);
    setProbes(nextProbes ?? []);
    setEvents(nextEvents ?? []);
    setThemes(nextThemes && nextThemes.length > 0 ? nextThemes : BUILTIN_THEMES_FALLBACK);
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
    (async () => {
      try {
        // 并行发起 bootstrap 与公开数据拉取，消除首屏串行 RTT 瀑布流
        const publicDataPromise = loadPublicData().catch(() => undefined);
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
          if (window.location.pathname !== "/setup") {
            window.history.replaceState({}, "", "/setup");
          }
          return;
        }
        await publicDataPromise;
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
    };
  }, [loadPublicData, loadAdminData]);

  useEffect(() => {
    type SnapshotNode = Extract<
      Parameters<Parameters<typeof connectStream>[0]>[0],
      { type: "snapshot" }
    >["nodes"][number];

    let pendingSnapshot: SnapshotNode[] | null = null;

    const applySnapshot = (incomingNodes: SnapshotNode[]) => {
      let hasUnknownNode = false;
      setNodes((prev) => {
        const byId = new Map(incomingNodes.map((n) => [n.id, n]));
        const prevIds = new Set(prev.map((n) => n.id));
        for (const incoming of incomingNodes) {
          if (!prevIds.has(incoming.id)) {
            hasUnknownNode = true;
          }
        }
        if (prev.length === 0 && incomingNodes.length > 0) {
          hasUnknownNode = true;
          return prev;
        }
        let anyChanged = false;
        const next = prev.map((n) => {
          const snap = byId.get(n.id);
          if (!snap) return n;
          if (
            n.status === snap.status &&
            n.last_seen_at === snap.last_seen_at &&
            n.quota_used === snap.quota_used &&
            n.synced_version === snap.synced_version &&
            n.live.cpu === snap.live.cpu &&
            n.live.ram_used === snap.live.ram_used &&
            n.live.net_in_bps === snap.live.net_in_bps &&
            n.live.net_out_bps === snap.live.net_out_bps &&
            n.live.tcp_conns === snap.live.tcp_conns
          ) {
            return n;
          }
          anyChanged = true;
          return {
            ...n,
            status: snap.status,
            quota_used: snap.quota_used,
            quota_pct: snap.quota_pct,
            period_in: snap.period_in,
            period_out: snap.period_out,
            synced_version: snap.synced_version,
            last_seen_at: snap.last_seen_at,
            live: snap.live,
          };
        });
        return anyChanged ? next : prev;
      });
      if (hasUnknownNode) {
        void fetchNodes()
          .then((fresh) => setNodes(fresh ?? []))
          .catch(() => {});
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && pendingSnapshot && !pauseSnapshotRef.current) {
        const flush = pendingSnapshot;
        pendingSnapshot = null;
        applySnapshot(flush);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const disconnect = connectStream((msg) => {
      if (msg.type === "snapshot") {
        if (pauseSnapshotRef.current) return;
        const incomingNodes = Array.isArray(msg.nodes) ? msg.nodes : [];
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          pendingSnapshot = incomingNodes;
          return;
        }
        applySnapshot(incomingNodes);
      } else if (msg.type === "alert") {
        setEvents((prev) => [
          msg.event,
          ...prev.filter((e) => e.id !== msg.event.id),
        ]);
        if (msg.event.status === "firing") {
          setLiveAnnouncement(`告警触发：${msg.event.node_name} · ${msg.event.rule_name}`);
          toast.warning(`${msg.event.node_name} · ${msg.event.rule_name}`);
        } else {
          setLiveAnnouncement(`告警恢复：${msg.event.node_name} · ${msg.event.rule_name}`);
          toast.success(`${msg.event.node_name} · ${msg.event.rule_name} 已恢复`);
        }
      } else if (msg.type === "audit") {
        setAudits((prev) => [
          msg.item,
          ...prev.filter((a) => a.id !== msg.item.id),
        ]);
      }
    }, setWsConnected);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      disconnect();
    };
  }, []);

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
    site,
    setSite,
    themes,
    setThemes,
    nodes,
    setNodes,
    probes,
    setProbes,
    rules,
    setRules,
    channels,
    setChannels,
    events,
    setEvents,
    audits,
    setAudits,
    auditNextCursor,
    auditHasMore,
    replaceAudits,
    appendAudits,
    activeEnrollToken,
    setActiveEnrollToken,
    loadPublicData,
    loadAdminData,
  };
}

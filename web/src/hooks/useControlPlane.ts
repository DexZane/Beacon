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
} from "../api/client";
import type {
  AlertEvent,
  AlertRule,
  AuditLogItem,
  NodeItem,
  NotificationChannel,
  ProbeTask,
  SiteSettings,
} from "../types/contract";

export const DEFAULT_SITE: SiteSettings = {
  site_name: "Beacon 观测台",
  description: "轻量级服务器监控与声明式观测控制面",
  public_view_mode: "minimal",
  mask_ip_on_public: true,
  mask_billing_on_public: true,
  report_interval_ms: 2000,
};

export function useControlPlane(pauseSnapshot: boolean) {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [adminUsername, setAdminUsername] = useState("admin");
  const [appVer, setAppVer] = useState("v1.0.0");
  const [wsConnected, setWsConnected] = useState(false);
  const [site, setSite] = useState<SiteSettings>(DEFAULT_SITE);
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
    const [nextNodes, nextProbes, nextEvents] = await Promise.all([
      fetchNodes(),
      fetchProbes(),
      fetchAlertEvents(50),
    ]);
    setNodes(nextNodes ?? []);
    setProbes(nextProbes ?? []);
    setEvents(nextEvents ?? []);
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
        const boot = await fetchBootstrap();
        if (cancelled) return;
        setInitialized(boot.initialized);
        setSite(boot.site);
        setAuthenticated(boot.authenticated);
        if (boot.username) setAdminUsername(boot.username);
        if (boot.version) setAppVer(boot.version);
        if (!boot.initialized) {
          if (window.location.pathname !== "/setup") {
            window.history.replaceState({}, "", "/setup");
          }
          return;
        }
        await loadPublicData();
        if (boot.authenticated && !cancelled) {
          await loadAdminData();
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
    const disconnect = connectStream((msg) => {
      if (msg.type === "snapshot") {
        if (pauseSnapshotRef.current) return;
        const incomingNodes = Array.isArray(msg.nodes) ? msg.nodes : [];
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
          return prev.map((n) => {
            const snap = byId.get(n.id);
            if (!snap) return n;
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
        });
        if (hasUnknownNode) {
          void fetchNodes()
            .then((fresh) => setNodes(fresh ?? []))
            .catch(() => {});
        }
      } else if (msg.type === "alert") {
        setEvents((prev) => [
          msg.event,
          ...prev.filter((e) => e.id !== msg.event.id),
        ]);
        if (msg.event.status === "firing") {
          toast.warning(`${msg.event.node_name} · ${msg.event.rule_name}`);
        } else {
          toast.success(`${msg.event.node_name} · ${msg.event.rule_name} 已恢复`);
        }
      } else if (msg.type === "audit") {
        setAudits((prev) => [
          msg.item,
          ...prev.filter((a) => a.id !== msg.item.id),
        ]);
      }
    }, setWsConnected);
    return disconnect;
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
    wsConnected,
    site,
    setSite,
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

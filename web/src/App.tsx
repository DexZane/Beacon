import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FilterX,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Terminal,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  batchPatchNodes,
  changeAdminPassword,
  connectStream,
  createAlertChannel,
  createAlertRule,
  createProbe,
  deleteAlertChannel,
  deleteAlertRule,
  deleteNode,
  deleteProbe,
  fetchAlertChannels,
  fetchAlertEvents,
  fetchAlertRules,
  fetchAuditLogs,
  fetchBootstrap,
  fetchInstallScript,
  fetchNodeMetrics,
  fetchNodeProbes,
  fetchNodes,
  fetchProbes,
  loginAdmin,
  logoutAdmin,
  patchNode,
  patchSettings,
  resolveAlertEvent,
  rotateEnrollToken,
  setupSystem,
  testAlertChannel,
  toggleAlertChannel,
  toggleAlertRule,
  toggleProbe,
} from "./api/client";
import type {
  AlertEvent,
  AlertMetric,
  AlertOperator,
  AlertRule,
  AuditLogItem,
  ChannelConfig,
  ChannelKind,
  NodeItem,
  NodePatch,
  NotificationChannel,
  ProbeKind,
  ProbeTask,
  SiteSettings,
} from "./types/contract";
import {
  PRESET_GROUPS,
  PRESET_TAGS,
  formatBytes,
  formatClock,
  formatDateTime,
  formatExpiry,
  formatPrice,
  matchesSelector,
  trafficTypeLabel,
} from "./utils/format";
import { toast } from "sonner";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { AnimatedGroup } from "@/components/ui/animated-group";
import { NumberTicker } from "@/components/ui/number-ticker";
import { Toaster } from "@/components/ui/sonner";
import { TransitionPanel } from "@/components/ui/transition-panel";
import { BeaconLogo } from "./components/BeaconLogo";
import { MinimalPublicView } from "./components/MinimalPublicView";
import { TagMultiSelect } from "./components/TagMultiSelect";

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
const SpatialPublicView = lazy(() =>
  import("./components/SpatialPublicView").then((m) => ({ default: m.SpatialPublicView })),
);

const DEFAULT_SITE: SiteSettings = {
  site_name: "Beacon 观测台",
  description: "轻量级服务器监控与声明式观测控制面",
  public_view_mode: "minimal",
  mask_ip_on_public: true,
  mask_billing_on_public: true,
  report_interval_ms: 2000,
};

type Domain = "overview" | "fleet" | "probes" | "alerting" | "system";
type SurfaceMode = "console" | "public";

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
    const saved = window.localStorage.getItem("beacon_theme");
    if (saved === "dark") return true;
    if (saved === "light") return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("beacon_sidebar_collapsed") === "1";
  });
  const [surface, setSurface] = useState<SurfaceMode>(resolveSurfaceFromPath);
  const [bootstrapping, setBootstrapping] = useState<boolean>(true);
  const [initialized, setInitialized] = useState<boolean>(true);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [adminUsername, setAdminUsername] = useState<string>("admin");
  const [appVer, setAppVer] = useState<string>("v1.0.0");
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [domain, setDomain] = useState<Domain>("overview");
  const [site, setSite] = useState<SiteSettings>(DEFAULT_SITE);
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [probes, setProbes] = useState<ProbeTask[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [audits, setAudits] = useState<AuditLogItem[]>([]);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [overviewFilter, setOverviewFilter] = useState<"all" | "online" | "alert">("all");
  const [timeWindow, setTimeWindow] = useState<"15m" | "1h" | "6h" | "24h" | "Live">("Live");
  const [windowAverages, setWindowAverages] = useState<
    Record<string, { cpu: number; ramPct: number; diskPct: number }>
  >({});

  const [fleetGroup, setFleetGroup] = useState<string>("__all__");
  const [fleetTag, setFleetTag] = useState<string>("__all__");
  const [fleetStatus, setFleetStatus] = useState<
    "__all__" | "online" | "grace" | "offline" | "muted"
  >("__all__");
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batchGroupDraft, setBatchGroupDraft] = useState("");
  const [batchTagsDraft, setBatchTagsDraft] = useState("");
  const [batchQuotaGbDraft, setBatchQuotaGbDraft] = useState("");

  const [probeKindFilter, setProbeKindFilter] = useState<"all" | ProbeKind>("all");
  const [selectedProbeId, setSelectedProbeId] = useState<string>("");
  const [newProbeName, setNewProbeName] = useState("");
  const [newProbeKind, setNewProbeKind] = useState<ProbeKind>("tcp");
  const [newProbeTarget, setNewProbeTarget] = useState("");
  const [newProbeGroup, setNewProbeGroup] = useState("prod");
  const [newProbeTags, setNewProbeTags] = useState("");
  const [activeProbeLatencyMatrix, setActiveProbeLatencyMatrix] = useState<
    Array<{ node: NodeItem; avgMs: number; lossPct: number }>
  >([]);

  const [newRuleName, setNewRuleName] = useState("");
  const [newRuleMetric, setNewRuleMetric] = useState<AlertMetric>("cpu");
  const [newRuleOp, setNewRuleOp] = useState<AlertOperator>("gte");
  const [newRuleThreshold, setNewRuleThreshold] = useState("85");
  const [newRuleDuration, setNewRuleDuration] = useState("30");
  const [newRuleGroup, setNewRuleGroup] = useState("__all__");

  const [newChName, setNewChName] = useState("");
  const [newChKind, setNewChKind] = useState<ChannelKind>("webhook");
  const [newChField1, setNewChField1] = useState("");
  const [newChField2, setNewChField2] = useState("");
  const [newChSmtpAuth, setNewChSmtpAuth] = useState("");
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);

  const [installGroup, setInstallGroup] = useState<string>(PRESET_GROUPS[0]);
  const [installTags, setInstallTags] = useState("");
  const [remoteInstallCmd, setRemoteInstallCmd] = useState("");
  const [activeEnrollToken, setActiveEnrollToken] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [auditActionFilter, setAuditActionFilter] = useState<string>("__all__");
  const [siteNameDraft, setSiteNameDraft] = useState(DEFAULT_SITE.site_name);
  const [oldPasswordDraft, setOldPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");

  const pauseSnapshotRef = useRef(false);
  pauseSnapshotRef.current =
    surface === "console" && domain === "overview" && timeWindow !== "Live";

  const loadPublicData = async () => {
    const [nextNodes, nextProbes, nextEvents] = await Promise.all([
      fetchNodes(),
      fetchProbes(),
      fetchAlertEvents(50),
    ]);
    setNodes(nextNodes ?? []);
    setProbes(nextProbes ?? []);
    setEvents(nextEvents ?? []);
    if (nextProbes && nextProbes.length > 0) {
      setSelectedProbeId((cur) => cur || nextProbes[0].id);
    }
  };

  const loadAdminData = async () => {
    const [nextRules, nextChannels, nextAudits] = await Promise.all([
      fetchAlertRules(),
      fetchAlertChannels(),
      fetchAuditLogs(100),
    ]);
    setRules(nextRules ?? []);
    setChannels(nextChannels ?? []);
    setAudits(nextAudits ?? []);
  };

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    window.localStorage.setItem("beacon_theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    window.localStorage.setItem(
      "beacon_sidebar_collapsed",
      sidebarCollapsed ? "1" : "0",
    );
  }, [sidebarCollapsed]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boot = await fetchBootstrap();
        if (cancelled) return;
        setInitialized(boot.initialized);
        setSite(boot.site);
        setSiteNameDraft(boot.site.site_name);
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
  }, []);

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

  useEffect(() => {
    const onPopState = () => {
      setSurface(resolveSurfaceFromPath());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateSurface = (next: SurfaceMode) => {
    const targetPath = next === "console" ? "/admin" : "/";
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, "", targetPath);
    }
    setSurface(next);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const nowUnix = Math.floor(Date.now() / 1000);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  const editingNode = useMemo(
    () => nodes.find((n) => n.id === editingNodeId) ?? null,
    [nodes, editingNodeId],
  );

  const groups = useMemo(
    () => Array.from(new Set(nodes.map((n) => n.group))),
    [nodes],
  );

  const allTags = useMemo(
    () => Array.from(new Set(nodes.flatMap((n) => n.tags))),
    [nodes],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const searchFilteredNodes = useMemo(() => {
    if (!normalizedQuery) return nodes;
    return nodes.filter(
      (n) =>
        n.name.toLowerCase().includes(normalizedQuery) ||
        n.group.toLowerCase().includes(normalizedQuery) ||
        n.region.toLowerCase().includes(normalizedQuery) ||
        (n.ipv4 ?? "").toLowerCase().includes(normalizedQuery) ||
        n.tags.some((t) => t.toLowerCase().includes(normalizedQuery)),
    );
  }, [nodes, normalizedQuery]);

  const overviewNodes = useMemo(() => {
    const base = searchFilteredNodes;
    if (overviewFilter === "online") {
      return base.filter((n) => n.status === "online" || n.status === "muted");
    }
    if (overviewFilter === "alert") {
      return base.filter((n) => n.status === "grace" || n.status === "offline");
    }
    return base;
  }, [searchFilteredNodes, overviewFilter]);

  const filteredFleetNodes = useMemo(() => {
    return searchFilteredNodes.filter((n) => {
      if (fleetGroup !== "__all__" && n.group !== fleetGroup) return false;
      if (fleetTag !== "__all__" && !n.tags.includes(fleetTag)) return false;
      const isMuted = n.muted_until > nowUnix;
      if (fleetStatus === "online" && n.status !== "online") return false;
      if (fleetStatus === "grace" && n.status !== "grace") return false;
      if (fleetStatus === "offline" && n.status !== "offline") return false;
      if (fleetStatus === "muted" && !isMuted) return false;
      return true;
    });
  }, [searchFilteredNodes, fleetGroup, fleetTag, fleetStatus, nowUnix]);

  const firingEvents = useMemo(
    () => events.filter((e) => e.status === "firing"),
    [events],
  );

  const onlineCount = nodes.filter(
    (n) => n.status === "online" || n.status === "muted",
  ).length;
  const graceCount = nodes.filter((n) => n.status === "grace").length;
  const offlineCount = nodes.filter((n) => n.status === "offline").length;
  const degradedCount = graceCount + offlineCount;
  const mutedCount = nodes.filter((n) => n.muted_until > nowUnix).length;
  const totalUp = nodes.reduce((s, n) => s + n.live.net_out_bps, 0);
  const totalDown = nodes.reduce((s, n) => s + n.live.net_in_bps, 0);

  const handleToggleMute = async (nodeId: string) => {
    const now = Math.floor(Date.now() / 1000);
    const target = nodes.find((n) => n.id === nodeId);
    const nextMuted = target && target.muted_until > now ? 0 : now + 7200;
    try {
      await batchPatchNodes({ ids: [nodeId], muted_until: nextMuted });
      setNodes((prev) =>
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

  const handleBatchMute = async () => {
    if (checkedIds.length === 0) return;
    const count = checkedIds.length;
    const ids = [...checkedIds];
    const nextMuted = Math.floor(Date.now() / 1000) + 7200;
    try {
      await batchPatchNodes({ ids, muted_until: nextMuted });
      setNodes((prev) =>
        prev.map((n) => (ids.includes(n.id) ? { ...n, muted_until: nextMuted } : n)),
      );
      setCheckedIds([]);
      toast.success(`已批量静默 ${count} 台节点告警 2 小时`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量静默失败");
    }
  };

  const handleSaveNode = async (nodeId: string, patch: NodePatch) => {
    try {
      const updated = await patchNode(nodeId, patch);
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? updated : n)));
      toast.success(`已保存节点「${updated.name}」自定义配置`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存节点配置失败");
      throw err;
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    const target = nodes.find((n) => n.id === nodeId);
    try {
      await deleteNode(nodeId);
      setNodes((prev) => prev.filter((n) => n.id !== nodeId));
      setCheckedIds((prev) => prev.filter((id) => id !== nodeId));
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
      toast.success(`已移除节点「${target?.name ?? nodeId}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除节点失败");
    }
  };

  const handleBatchApplyMeta = async () => {
    if (checkedIds.length === 0) return;
    const ids = [...checkedIds];
    const patch: Parameters<typeof batchPatchNodes>[0] = { ids };
    let changed = false;

    if (batchGroupDraft.trim()) {
      patch.group = batchGroupDraft.trim();
      changed = true;
    }
    if (batchTagsDraft.trim()) {
      patch.tags = batchTagsDraft
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      changed = true;
    }
    if (batchQuotaGbDraft.trim() !== "") {
      const gb = Number(batchQuotaGbDraft.trim());
      if (!Number.isNaN(gb) && gb >= 0) {
        patch.traffic_limit = Math.round(gb * 1024 * 1024 * 1024);
        changed = true;
      }
    }
    if (!changed) {
      toast.warning("请至少输入分组、标签或月流量配额(GB)其中一项");
      return;
    }
    try {
      await batchPatchNodes(patch);
      const fresh = await fetchNodes();
      setNodes(fresh ?? []);
      setCheckedIds([]);
      setBatchGroupDraft("");
      setBatchTagsDraft("");
      setBatchQuotaGbDraft("");
      toast.success(`已批量更新 ${ids.length} 台节点配置并同步策略`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量更新失败");
    }
  };

  const handleCreateProbe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProbeName.trim() || !newProbeTarget.trim()) {
      toast.warning("请填写完整的探测任务名称与目标地址");
      return;
    }
    const cleanTags = newProbeTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const task = await createProbe({
        name: newProbeName.trim(),
        kind: newProbeKind,
        target: newProbeTarget.trim(),
        interval_sec: 60,
        timeout_ms: 3000,
        selector: {
          groups: newProbeGroup === "__all__" ? [] : [newProbeGroup],
          tags: cleanTags,
        },
      });
      setProbes((prev) => [task, ...prev]);
      setSelectedProbeId(task.id);
      const matched = nodes.filter((n) => matchesSelector(n, task.selector)).length;
      setNewProbeName("");
      setNewProbeTarget("");
      setNewProbeTags("");
      toast.success(`探测任务「${task.name}」已创建并下发至 ${matched} 台节点`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建探测任务失败");
    }
  };

  const handleDeleteProbe = async (probeId: string) => {
    try {
      await deleteProbe(probeId);
      setProbes((prev) => prev.filter((p) => p.id !== probeId));
      toast.success("已删除探测任务并重算下发策略");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除探测任务失败");
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRuleName.trim()) {
      toast.warning("请输入告警规则名称");
      return;
    }
    const threshold = Number(newRuleThreshold);
    const durationSec = Math.max(5, Number(newRuleDuration) || 30);
    if (Number.isNaN(threshold)) {
      toast.warning("请输入有效的阈值数字");
      return;
    }
    try {
      const rule = await createAlertRule({
        name: newRuleName.trim(),
        metric: newRuleMetric,
        operator: newRuleOp,
        threshold,
        duration_sec: durationSec,
        selector: {
          groups: newRuleGroup === "__all__" ? [] : [newRuleGroup],
          tags: [],
        },
        notify_recovery: true,
      });
      setRules((prev) => [...prev, rule]);
      setNewRuleName("");
      toast.success(`已创建告警规则「${rule.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建规则失败");
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    try {
      await deleteAlertRule(ruleId);
      setRules((prev) => prev.filter((r) => r.id !== ruleId));
      toast.success("告警规则已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除规则失败");
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChName.trim()) {
      toast.warning("请输入通知渠道名称");
      return;
    }
    const cfg: ChannelConfig = {};
    if (newChKind === "webhook") {
      if (!newChField1.trim()) {
        toast.warning("请输入 Webhook URL");
        return;
      }
      cfg.webhook_url = newChField1.trim();
      if (newChField2.trim()) cfg.webhook_secret = newChField2.trim();
    } else if (newChKind === "telegram") {
      if (!newChField1.trim() || !newChField2.trim()) {
        toast.warning("请输入 Telegram Bot Token 与 Chat ID");
        return;
      }
      cfg.bot_token = newChField1.trim();
      cfg.chat_id = newChField2.trim();
    } else {
      if (!newChField1.trim() || !newChField2.trim()) {
        toast.warning("请输入 SMTP 主机(host:port)与收件人邮箱");
        return;
      }
      const [hostPart, portPart] = newChField1.trim().split(":");
      cfg.smtp_host = hostPart;
      cfg.smtp_port = Number(portPart) || 587;
      cfg.to_addr = newChField2.trim();
      if (newChSmtpAuth.includes(":")) {
        const idx = newChSmtpAuth.indexOf(":");
        cfg.smtp_user = newChSmtpAuth.slice(0, idx).trim();
        cfg.smtp_pass = newChSmtpAuth.slice(idx + 1);
        cfg.from_addr = cfg.smtp_user;
      } else if (newChSmtpAuth.trim()) {
        cfg.from_addr = newChSmtpAuth.trim();
      } else {
        cfg.from_addr = `beacon@${hostPart}`;
      }
    }
    try {
      const ch = await createAlertChannel({
        name: newChName.trim(),
        kind: newChKind,
        config: cfg,
      });
      setChannels((prev) => [...prev, ch]);
      setNewChName("");
      setNewChField1("");
      setNewChField2("");
      setNewChSmtpAuth("");
      toast.success(`已添加通知渠道「${ch.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加通知渠道失败");
    }
  };

  const handleTestChannel = async (channelId: string) => {
    setTestingChannelId(channelId);
    try {
      await testAlertChannel(channelId);
      toast.success("测试通知已成功送达目标渠道");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "测试通知发送失败");
    } finally {
      setTestingChannelId(null);
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    try {
      await deleteAlertChannel(channelId);
      setChannels((prev) => prev.filter((c) => c.id !== channelId));
      toast.success("通知渠道已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除通知渠道失败");
    }
  };

  const handleRotateEnrollToken = async () => {
    try {
      const res = await rotateEnrollToken();
      setActiveEnrollToken(res.enroll_token);
      toast.success("已轮换 Agent 注册密钥，旧注册令牌立即失效");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "轮换密钥失败");
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldPasswordDraft || newPasswordDraft.length < 8) {
      toast.warning("请输入当前密码，且新密码长度至少 8 位");
      return;
    }
    try {
      await changeAdminPassword(oldPasswordDraft, newPasswordDraft);
      setOldPasswordDraft("");
      setNewPasswordDraft("");
      toast.success("管理员密码已更新，其他历史会话已自动注销");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改密码失败");
    }
  };

  const handleResolveEvent = async (eventId: string) => {
    try {
      await resolveAlertEvent(eventId);
      const now = Math.floor(Date.now() / 1000);
      setEvents((prev) =>
        prev.map((ev) =>
          ev.id === eventId ? { ...ev, status: "resolved", resolved_at: now } : ev,
        ),
      );
      toast.success("告警事件已标记为恢复");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const handlePatchSite = async (patch: Partial<SiteSettings>, successMsg?: string) => {
    try {
      const updated = await patchSettings(patch);
      setSite(updated);
      setSiteNameDraft(updated.site_name);
      if (successMsg) toast.success(successMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存设置失败");
    }
  };

  const filteredProbes = useMemo(
    () =>
      probes.filter(
        (p) =>
          (probeKindFilter === "all" || p.kind === probeKindFilter) &&
          (!normalizedQuery ||
            p.name.toLowerCase().includes(normalizedQuery) ||
            p.target.toLowerCase().includes(normalizedQuery)),
      ),
    [probes, probeKindFilter, normalizedQuery],
  );

  const activeProbe = useMemo(
    () => probes.find((p) => p.id === selectedProbeId) ?? probes[0] ?? null,
    [probes, selectedProbeId],
  );

  const activeProbeMatchedNodes = useMemo(
    () => (activeProbe ? nodes.filter((n) => matchesSelector(n, activeProbe.selector)) : []),
    [activeProbe, nodes],
  );

  useEffect(() => {
    if (domain !== "probes" || !activeProbe || activeProbeMatchedNodes.length === 0) {
      setActiveProbeLatencyMatrix([]);
      return;
    }
    let cancelled = false;
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - 3600;
    Promise.all(
      activeProbeMatchedNodes.map(async (node) => {
        try {
          const list = await fetchNodeProbes(node.id, fromTS, toTS);
          const series = list.find((s) => s.task_id === activeProbe.id);
          return {
            node,
            avgMs: series?.avg_ms ?? 0,
            lossPct: series?.loss_pct ?? 0,
          };
        } catch {
          return { node, avgMs: 0, lossPct: 0 };
        }
      }),
    ).then((rows) => {
      if (!cancelled) setActiveProbeLatencyMatrix(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [domain, activeProbe?.id, activeProbeMatchedNodes.map((n) => n.id).join(",")]);

  // 全局大盘切换至历史时间窗（15m / 1h / 6h / 24h）时拉取对应窗口真实历史均值
  useEffect(() => {
    if (surface !== "console" || domain !== "overview" || timeWindow === "Live" || nodes.length === 0) {
      setWindowAverages({});
      return;
    }
    let cancelled = false;
    const spanSec =
      timeWindow === "15m"
        ? 900
        : timeWindow === "1h"
          ? 3600
          : timeWindow === "6h"
            ? 21600
            : 86400;
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - spanSec;
    Promise.all(
      nodes.map(async (n) => {
        try {
          const pts = await fetchNodeMetrics(n.id, fromTS, toTS);
          if (!pts || pts.length === 0) return [n.id, null] as const;
          const sum = pts.reduce(
            (acc, p) => ({
              cpu: acc.cpu + p.cpu,
              ramPct: acc.ramPct + p.ram_pct,
              diskPct: acc.diskPct + p.disk_pct,
            }),
            { cpu: 0, ramPct: 0, diskPct: 0 },
          );
          return [
            n.id,
            {
              cpu: sum.cpu / pts.length,
              ramPct: sum.ramPct / pts.length,
              diskPct: sum.diskPct / pts.length,
            },
          ] as const;
        } catch {
          return [n.id, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<string, { cpu: number; ramPct: number; diskPct: number }> = {};
      for (const [id, avg] of entries) {
        if (avg) map[id] = avg;
      }
      setWindowAverages(map);
    });
    return () => {
      cancelled = true;
    };
  }, [surface, domain, timeWindow, nodes.map((n) => n.id).join(",")]);

  // 从后端实时生成带动态注册 Token 的 Agent 一键接入命令
  useEffect(() => {
    if (!authenticated || !initialized) return;
    let cancelled = false;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    fetchInstallScript({
      server_url: origin,
      group: installGroup || "default",
      tags: cleanTags,
    })
      .then((res) => {
        if (cancelled) return;
        setRemoteInstallCmd(res.command);
        setActiveEnrollToken(res.enroll_token);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authenticated, initialized, installGroup, installTags, activeEnrollToken]);

  const installCommand = useMemo(() => {
    if (remoteInstallCmd) return remoteInstallCmd;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const tok = activeEnrollToken || "<ENROLL_TOKEN>";
    return `sh install.sh agent --server ${origin} --token ${tok} --group ${installGroup || "default"}${cleanTags ? ` --tags ${cleanTags}` : ""}`;
  }, [remoteInstallCmd, activeEnrollToken, installGroup, installTags]);

  const installPreviewProbes = useMemo(() => {
    const mockNode = {
      group: installGroup || "default",
      tags: installTags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    return probes.filter((p) => matchesSelector(mockNode, p.selector));
  }, [installGroup, installTags, probes]);

  const filteredAudits = useMemo(
    () =>
      audits.filter(
        (a) =>
          (auditActionFilter === "__all__" || a.action === auditActionFilter) &&
          (!normalizedQuery ||
            a.summary.toLowerCase().includes(normalizedQuery) ||
            a.action.toLowerCase().includes(normalizedQuery)),
      ),
    [audits, auditActionFilter, normalizedQuery],
  );

  const auditActionTypes = useMemo(
    () => Array.from(new Set(audits.map((a) => a.action))),
    [audits],
  );

  if (bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface text-xs text-text-secondary">
        正在连接控制面...
      </div>
    );
  }

  if (!initialized) {
    return (
      <Suspense fallback={null}>
        <SetupWizardView
          defaultSiteName={site.site_name}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onSetup={async (req) => {
            try {
              const res = await setupSystem(req);
              setInitialized(true);
              setAuthenticated(true);
              setAdminUsername(res.username);
              setActiveEnrollToken(res.enroll_token);
              setSite(res.site);
              setSiteNameDraft(res.site.site_name);
              navigateSurface("console");
              await Promise.all([loadPublicData(), loadAdminData()]);
              toast.success(`初始化完成，欢迎 ${res.username}`);
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : "系统初始化失败";
            }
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
          activeIndex={site.public_view_mode === "spatial" ? 1 : 0}
          transition={{ duration: 0.22, ease: "easeOut" }}
          variants={PANEL_VARIANTS}
        >
          {[
            <MinimalPublicView
              key="minimal"
              site={site}
              nodes={nodes}
              events={events}
              dark={dark}
              onToggleDark={() => setDark((d) => !d)}
              onSwitchViewMode={(mode) =>
                setSite((s) => ({ ...s, public_view_mode: mode }))
              }
              onSelectNode={(id) => setSelectedNodeId(id)}
              onOpenConsole={() => navigateSurface("console")}
            />,
            <Suspense key="spatial" fallback={null}>
              <SpatialPublicView
                site={site}
                nodes={nodes}
                dark={dark}
                onToggleDark={() => setDark((d) => !d)}
                onSwitchViewMode={(mode) =>
                  setSite((s) => ({ ...s, public_view_mode: mode }))
                }
                onSelectNode={(id) => setSelectedNodeId(id)}
                onOpenConsole={() => navigateSurface("console")}
              />
            </Suspense>,
          ]}
        </TransitionPanel>
        <Suspense fallback={null}>
          <NodeDetailDrawer
            node={selectedNode}
            probes={probes}
            rules={rules}
            events={events}
            audits={audits}
            readOnly
            maskIp={site.mask_ip_on_public}
            spatial={site.public_view_mode === "spatial"}
            onClose={() => setSelectedNodeId(null)}
            onToggleMute={handleToggleMute}
          />
        </Suspense>
        <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </>
    );
  }

  if (!authenticated) {
    return (
      <Suspense fallback={null}>
        <AdminLoginView
          siteName={site.site_name}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onLogin={async (username, password) => {
            try {
              const res = await loginAdmin(username, password);
              setAuthenticated(true);
              setAdminUsername(res.username);
              await Promise.all([loadPublicData(), loadAdminData()]);
              toast.success(`欢迎回来，${res.username}`);
              return null;
            } catch (err) {
              return err instanceof Error ? err.message : "登录失败";
            }
          }}
          onBackToPublic={() => navigateSurface("public")}
        />
        <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
      </Suspense>
    );
  }

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* 左侧全高固定导航栏（支持展开/收起为图标轨） */}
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
                if (id) setDomain(id as Domain);
              }}
              transition={{ type: "spring", stiffness: 460, damping: 36 }}
              className="rounded-md border border-border bg-card shadow-2xs"
            >
              {(
                [
                  ["overview", "全局大盘", LayoutDashboard, null],
                  ["fleet", "基础设施", Server, nodes.length],
                  ["probes", "网络探测", Network, probes.length],
                  ["alerting", "告警中心", Bell, firingEvents.length],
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
                    title={sidebarCollapsed ? `${label}${badge !== null ? ` (${badge})` : ""}` : undefined}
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
              onClick={() => setSidebarCollapsed((c) => !c)}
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
              sidebarCollapsed
                ? "flex-col gap-2 px-0"
                : "justify-between gap-2 px-2"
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
              onClick={async () => {
                try {
                  await logoutAdmin();
                } catch {
                  // ignore logout network errors
                }
                setAuthenticated(false);
                setRules([]);
                setChannels([]);
                setAudits([]);
                void loadPublicData().catch(() => {});
                toast.info("已退出登录并清除会话 Cookie");
              }}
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
                onClick={() => navigateSurface("console")}
                className="flex h-full items-center border-b-2 border-primary text-[13px] font-semibold text-primary"
              >
                管理控制台
              </button>
              <button
                type="button"
                onClick={() => navigateSurface("public")}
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
                onChange={(e) => setSearchQuery(e.target.value)}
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
              onClick={() => setDark((d) => !d)}
              aria-label="切换明暗主题"
              className="bg-surface"
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>

            <Button type="button" size="sm" onClick={() => setDomain("system")}>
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
              ["fleet", `基础设施(${nodes.length})`],
              ["probes", `网络探测(${probes.length})`],
              ["alerting", `告警中心(${firingEvents.length})`],
              ["system", "系统与审计"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              size="xs"
              variant={domain === id ? "outline" : "ghost"}
              onClick={() => setDomain(id)}
              className={domain === id ? "bg-card text-primary shadow-2xs" : ""}
            >
              {label}
            </Button>
          ))}
        </div>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6">
          <TransitionPanel
            activeIndex={DOMAIN_ORDER.indexOf(domain)}
            transition={{ duration: 0.22, ease: "easeOut" }}
            variants={PANEL_VARIANTS}
          >
          {[
            /* 1. 全局大盘 */
            <div key="overview" className="space-y-6">
              <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
                <div>
                  <h1 className="text-[26px] leading-tight font-bold tracking-tight">
                    全局大盘
                  </h1>
                  <p className="mt-1 text-[13px] text-text-secondary">
                    多区域基础设施实时遥测、带宽吞吐与事件状态总览
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center rounded border border-border bg-surface p-0.5">
                    <AnimatedBackground
                      defaultValue={timeWindow}
                      onValueChange={(w) => {
                        if (w) setTimeWindow(w as typeof timeWindow);
                      }}
                      transition={{ type: "spring", stiffness: 460, damping: 36 }}
                      className="rounded-sm border border-border bg-card shadow-2xs"
                    >
                      {(["15m", "1h", "6h", "24h", "Live"] as const).map((w) => {
                        const active = timeWindow === w;
                        return (
                          <button
                            key={w}
                            data-id={w}
                            type="button"
                            className={`inline-flex h-6 items-center rounded-sm px-2.5 font-mono-num text-xs font-medium transition-colors ${
                              active ? "text-primary" : "text-text-secondary hover:text-foreground"
                            }`}
                          >
                            <span className="inline-flex items-center gap-1">
                              {w === "Live" && (
                                <span className="beacon-live-dot size-1.5 rounded-full bg-primary text-primary" />
                              )}
                              {w}
                            </span>
                          </button>
                        );
                      })}
                    </AnimatedBackground>
                  </div>
                  <Badge
                    variant="outline"
                    className="h-8 rounded bg-surface px-3 font-mono-num text-text-secondary"
                  >
                    <RefreshCw
                      className={`mr-1.5 size-3.5 ${timeWindow === "Live" ? "text-primary" : "text-text-muted"}`}
                    />
                    {timeWindow === "Live"
                      ? `${(site.report_interval_ms / 1000).toFixed(0)}s 实时刷新`
                      : `历史快照 · ${timeWindow}`}
                  </Badge>
                </div>
              </div>

              <AnimatedGroup
                preset="blur-slide"
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
              >
                <Card className="py-4 shadow-none">
                  <CardContent className="flex flex-col justify-between px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">在线节点</span>
                      <Badge
                        variant="secondary"
                        className="rounded-full bg-success/10 font-mono-num text-success"
                      >
                        可用率 {Math.round((onlineCount / Math.max(1, nodes.length)) * 100)}%
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="font-mono-num text-[26px] leading-none font-bold">
                        <NumberTicker
                          value={onlineCount}
                          className="text-[26px] leading-none font-bold text-foreground"
                        />
                        /{nodes.length}
                      </span>
                      <span className="text-[13px] text-text-secondary">节点在线</span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="flex flex-col justify-between px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">实时总带宽</span>
                      <span className="text-xs text-text-muted">双向聚合</span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-baseline gap-3 font-mono-num">
                      <span className="text-xl leading-none font-bold text-primary">
                        ↑{formatBytes(totalUp, true)}
                      </span>
                      <span className="text-xl leading-none font-bold text-accent">
                        ↓{formatBytes(totalDown, true)}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="flex flex-col justify-between px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">活跃告警</span>
                      <Badge
                        variant="secondary"
                        className="rounded-full bg-error/10 text-error"
                      >
                        <span className="mr-1 size-1.5 rounded-full bg-error" />
                        {firingEvents.length > 0 ? "需关注" : "正常"}
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <NumberTicker
                        value={firingEvents.length}
                        className="font-mono-num text-[26px] leading-none font-bold text-error"
                      />
                      <span className="text-[13px] text-text-secondary">条触发中</span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="flex flex-col justify-between px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">探测策略</span>
                      <Badge
                        variant="secondary"
                        className="rounded-full bg-primary/10 text-primary"
                      >
                        自动下发
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <NumberTicker
                        value={probes.length}
                        className="font-mono-num text-[26px] leading-none font-bold text-foreground"
                      />
                      <span className="text-[13px] text-text-secondary">按标签自动匹配</span>
                    </div>
                  </CardContent>
                </Card>
              </AnimatedGroup>

              <section className="grid grid-cols-1 items-start gap-4 xl:grid-cols-12">
                <Card className="gap-0 overflow-hidden py-0 shadow-none xl:col-span-8">
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <CardTitle className="text-base font-bold">
                        {timeWindow === "Live" ? "节点实时快照" : `节点窗口均值 (${timeWindow})`}
                      </CardTitle>
                      <div className="inline-flex items-center gap-0.5 rounded border border-border bg-surface p-0.5">
                        {(
                          [
                            ["all", `全部 (${nodes.length})`],
                            ["online", `在线 (${onlineCount})`],
                            ["alert", `异常 (${degradedCount})`],
                          ] as const
                        ).map(([k, lbl]) => (
                          <Button
                            key={k}
                            type="button"
                            size="xs"
                            variant={overviewFilter === k ? "outline" : "ghost"}
                            onClick={() => setOverviewFilter(k)}
                            className={overviewFilter === k ? "bg-card shadow-2xs" : ""}
                          >
                            {lbl}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setDomain("fleet")}
                      className="shrink-0 whitespace-nowrap text-primary hover:bg-primary/10"
                    >
                      批量管理 →
                    </Button>
                  </CardHeader>

                  <Table>
                    <TableHeader>
                      <TableRow className="bg-surface hover:bg-surface">
                        <TableHead className="pl-4 text-xs text-text-secondary">节点名称</TableHead>
                        <TableHead className="text-xs text-text-secondary">分组与标签</TableHead>
                        <TableHead className="text-xs text-text-secondary">状态</TableHead>
                        <TableHead className="text-right text-xs text-text-secondary">CPU%</TableHead>
                        <TableHead className="text-right text-xs text-text-secondary">RAM%</TableHead>
                        <TableHead className="text-right text-xs text-text-secondary">Disk%</TableHead>
                        <TableHead className="text-xs text-text-secondary">流量配额</TableHead>
                        <TableHead className="pr-4 text-right text-xs text-text-secondary">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="text-[13px]">
                      {overviewNodes.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={8} className="py-10 text-center text-xs text-text-secondary">
                            未找到匹配的节点
                            {searchQuery && (
                              <Button
                                type="button"
                                variant="link"
                                size="xs"
                                onClick={() => {
                                  setSearchQuery("");
                                  setOverviewFilter("all");
                                }}
                                className="ml-2 px-1"
                              >
                                清空筛选
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      )}
                      {overviewNodes.map((n) => {
                        const winAvg = timeWindow !== "Live" ? windowAverages[n.id] : undefined;
                        const cpuVal = winAvg ? winAvg.cpu : n.live.cpu;
                        const ramPct = winAvg
                          ? winAvg.ramPct
                          : n.mem_total > 0
                            ? (n.live.ram_used / n.mem_total) * 100
                            : 0;
                        const diskPct = winAvg
                          ? winAvg.diskPct
                          : n.disk_total > 0
                            ? (n.live.disk_used / n.disk_total) * 100
                            : 0;
                        const isMuted = n.muted_until > nowUnix;
                        return (
                          <TableRow
                            key={n.id}
                            onClick={() => setSelectedNodeId(n.id)}
                            className="cursor-pointer hover:bg-surface/70"
                          >
                            <TableCell className="pl-4 font-semibold">{n.name}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-1">
                                <Badge variant="outline" className="rounded-sm bg-card text-[11px]">
                                  {n.group}
                                </Badge>
                                {n.tags.slice(0, 2).map((t) => (
                                  <Badge
                                    key={t}
                                    variant="secondary"
                                    className="rounded-sm bg-surface text-[11px] font-normal text-text-secondary"
                                  >
                                    {t}
                                  </Badge>
                                ))}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="secondary"
                                className={`rounded-full ${
                                  isMuted
                                    ? "bg-surface-dim text-text-secondary"
                                    : n.status === "online"
                                      ? "bg-success/10 text-success"
                                      : n.status === "grace"
                                        ? "bg-warning/10 text-warning"
                                        : "bg-error/10 text-error"
                                }`}
                              >
                                <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                                {isMuted
                                  ? "已静默"
                                  : n.status === "online"
                                    ? "在线"
                                    : n.status === "grace"
                                      ? "宽限期"
                                      : "离线"}
                              </Badge>
                            </TableCell>
                            <TableCell
                              className={`text-right font-mono-num ${
                                cpuVal >= 80 ? "font-semibold text-warning" : ""
                              }`}
                            >
                              {cpuVal.toFixed(1)}%
                            </TableCell>
                            <TableCell
                              className={`text-right font-mono-num ${
                                ramPct >= 80 ? "font-semibold text-warning" : ""
                              }`}
                            >
                              {ramPct.toFixed(1)}%
                            </TableCell>
                            <TableCell className="text-right font-mono-num">
                              {diskPct.toFixed(1)}%
                            </TableCell>
                            <TableCell className="min-w-[110px]">
                              <div className="flex flex-col gap-1">
                                <div className="flex justify-between font-mono-num text-[11px] text-text-secondary">
                                  <span>{formatBytes(n.quota_used)}</span>
                                  <span>
                                    {n.traffic_limit > 0
                                      ? formatBytes(n.traffic_limit)
                                      : "不限"}
                                  </span>
                                </div>
                                <Progress
                                  value={
                                    n.traffic_limit > 0 ? Math.min(100, n.quota_pct) : 15
                                  }
                                  className="h-1.5 bg-surface-container"
                                />
                              </div>
                            </TableCell>
                            <TableCell className="pr-4 text-right text-xs font-medium text-primary">
                              详情 →
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </Card>

                <Card className="gap-0 overflow-hidden py-0 shadow-none xl:col-span-4">
                  <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
                    <CardTitle className="text-base font-bold">最近事件流</CardTitle>
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      onClick={() => setDomain("alerting")}
                      className="px-0"
                    >
                      查看全部
                    </Button>
                  </CardHeader>
                  <CardContent className="space-y-3 p-4">
                    {events.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setSelectedNodeId(ev.node_id)}
                        className={`block w-full rounded border border-border border-l-2 p-3 text-left transition-colors hover:border-primary/40 ${
                          ev.status === "firing"
                            ? "border-l-error bg-surface"
                            : "border-l-accent bg-card"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Badge
                            variant="secondary"
                            className={`rounded-sm ${
                              ev.status === "firing"
                                ? "bg-error/10 text-error"
                                : "bg-accent/10 text-accent"
                            }`}
                          >
                            {ev.status === "firing" ? "触发中" : "已恢复"}
                          </Badge>
                          <span className="font-mono-num text-[11px] text-text-muted">
                            {formatDateTime(ev.started_at)}
                          </span>
                        </div>
                        <p className="mt-2 text-[13px] font-medium">
                          {ev.node_name} · {ev.rule_name}
                        </p>
                        <p className="mt-0.5 text-xs text-text-secondary">{ev.message}</p>
                      </button>
                    ))}
                  </CardContent>
                </Card>
              </section>
            </div>,

            /* 2. 基础设施 (Fleet) */
            <div key="fleet" className="space-y-4">
              <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
                <div>
                  <h1 className="text-[26px] leading-tight font-bold tracking-tight">
                    基础设施 (Fleet)
                  </h1>
                  <p className="mt-1 text-[13px] text-text-secondary">
                    实时监控全球边缘与核心节点资源水位、网络吞吐及策略同步状态
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
                    总节点 <strong className="ml-1">{nodes.length}</strong>
                  </Badge>
                  <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
                    <span className="mr-1.5 size-1.5 rounded-full bg-success" />
                    在线 <strong className="ml-1 text-success">{onlineCount}</strong>
                  </Badge>
                  <Badge variant="outline" className="h-7 bg-surface px-3 font-mono-num">
                    <span className="mr-1.5 size-1.5 rounded-full bg-warning" />
                    宽限 <strong className="ml-1 text-warning">{graceCount}</strong>
                  </Badge>
                </div>
              </div>

              <Card className="bg-surface py-3 shadow-none">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-text-secondary">分组:</span>
                      {["__all__", ...groups].map((g) => (
                        <Button
                          key={g}
                          type="button"
                          size="xs"
                          variant={fleetGroup === g ? "outline" : "ghost"}
                          onClick={() => setFleetGroup(g)}
                          className={
                            fleetGroup === g
                              ? "border-primary/40 bg-card text-primary shadow-2xs"
                              : "bg-card text-text-secondary"
                          }
                        >
                          {g === "__all__" ? "全部" : g}
                        </Button>
                      ))}
                    </div>

                    <Separator orientation="vertical" className="hidden h-4 sm:block" />

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-text-secondary">标签:</span>
                      {allTags.slice(0, 5).map((t) => (
                        <Button
                          key={t}
                          type="button"
                          size="xs"
                          variant={fleetTag === t ? "outline" : "ghost"}
                          onClick={() => setFleetTag((cur) => (cur === t ? "__all__" : t))}
                          className={
                            fleetTag === t
                              ? "border-primary/40 bg-card text-primary shadow-2xs"
                              : "bg-card text-text-secondary"
                          }
                        >
                          #{t}
                        </Button>
                      ))}
                    </div>

                    <Separator orientation="vertical" className="hidden h-4 sm:block" />

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-text-secondary">状态:</span>
                      {(
                        [
                          ["online", "在线", "bg-success"],
                          ["grace", "宽限", "bg-warning"],
                          ["offline", "离线", "bg-error"],
                          ["muted", "静默", "bg-text-muted"],
                        ] as const
                      ).map(([st, lbl, dot]) => (
                        <Button
                          key={st}
                          type="button"
                          size="xs"
                          variant={fleetStatus === st ? "outline" : "ghost"}
                          onClick={() =>
                            setFleetStatus((cur) => (cur === st ? "__all__" : st))
                          }
                          className={
                            fleetStatus === st
                              ? "border-primary/40 bg-card text-primary shadow-2xs"
                              : "bg-card text-text-secondary"
                          }
                        >
                          <span className={`size-1.5 rounded-full ${dot}`} />
                          {lbl}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setFleetGroup("__all__");
                      setFleetTag("__all__");
                      setFleetStatus("__all__");
                    }}
                  >
                    <FilterX className="size-3.5" />
                    <span>重置筛选</span>
                  </Button>
                </CardContent>
              </Card>

              {checkedIds.length > 0 && (
                <Card className="border-primary/25 bg-primary/5 py-3 shadow-none">
                  <CardContent className="space-y-2.5 px-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-[13px]">
                        <CheckCircle2 className="size-4 text-primary" />
                        <span>
                          已选 <strong className="font-mono-num text-primary">{checkedIds.length}</strong>{" "}
                          台节点
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" size="xs" variant="outline" onClick={handleBatchMute}>
                          <BellOff className="size-3.5 text-warning" />
                          <span>批量静默 2h</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => setCheckedIds([])}
                        >
                          取消选择
                        </Button>
                        <Button type="button" size="xs" onClick={() => setDomain("system")}>
                          <Terminal className="size-3.5" />
                          <span>生成安装命令</span>
                        </Button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-4">
                      <Input
                        value={batchGroupDraft}
                        onChange={(e) => setBatchGroupDraft(e.target.value)}
                        placeholder="新分组 (如: prod)"
                        className="h-8 bg-card text-xs shadow-none"
                      />
                      <Input
                        value={batchTagsDraft}
                        onChange={(e) => setBatchTagsDraft(e.target.value)}
                        placeholder="新标签 (逗号分隔)"
                        className="h-8 bg-card text-xs shadow-none"
                      />
                      <Input
                        value={batchQuotaGbDraft}
                        onChange={(e) => setBatchQuotaGbDraft(e.target.value)}
                        placeholder="月流量限额 GB (0=不限)"
                        className="h-8 bg-card font-mono-num text-xs shadow-none"
                      />
                      <Button type="button" size="sm" className="h-8 text-xs" onClick={handleBatchApplyMeta}>
                        应用批量变更
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              <Card className="overflow-hidden py-0 shadow-none">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-surface hover:bg-surface">
                      <TableHead className="w-10 pl-4">
                        <Checkbox
                          checked={
                            filteredFleetNodes.length > 0 &&
                            checkedIds.length === filteredFleetNodes.length
                          }
                          onCheckedChange={(checked) =>
                            setCheckedIds(
                              checked ? filteredFleetNodes.map((n) => n.id) : [],
                            )
                          }
                        />
                      </TableHead>
                      <TableHead className="text-xs text-text-secondary">节点与 IP</TableHead>
                      <TableHead className="text-xs text-text-secondary">分组与标签</TableHead>
                      <TableHead className="text-xs text-text-secondary">状态</TableHead>
                      <TableHead className="text-xs text-text-secondary">CPU / 内存</TableHead>
                      <TableHead className="text-right text-xs text-text-secondary">
                        实时带宽 (↑/↓)
                      </TableHead>
                      <TableHead className="text-xs text-text-secondary">月度配额</TableHead>
                      <TableHead className="pr-4 text-right text-xs text-text-secondary">
                        策略同步
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="text-[13px]">
                    {filteredFleetNodes.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-10 text-center text-xs text-text-secondary">
                          当前筛选条件下暂无节点
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            onClick={() => {
                              setSearchQuery("");
                              setFleetGroup("__all__");
                              setFleetTag("__all__");
                              setFleetStatus("__all__");
                            }}
                            className="ml-2 px-1"
                          >
                            重置全部筛选
                          </Button>
                        </TableCell>
                      </TableRow>
                    )}
                    {filteredFleetNodes.map((n) => {
                      const ramPct =
                        n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
                      const isChecked = checkedIds.includes(n.id);
                      const isMuted = n.muted_until > nowUnix;
                      const isSynced = n.synced_version >= n.config_version;
                      return (
                        <TableRow
                          key={n.id}
                          className={isChecked ? "bg-primary/5" : "hover:bg-surface/70"}
                        >
                          <TableCell className="pl-4">
                            <Checkbox
                              checked={isChecked}
                              onCheckedChange={(checked) =>
                                setCheckedIds((prev) =>
                                  checked
                                    ? [...prev, n.id]
                                    : prev.filter((x) => x !== n.id),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <button
                              type="button"
                              onClick={() => setSelectedNodeId(n.id)}
                              className="group text-left"
                            >
                              <div className="flex items-center gap-1.5 font-semibold group-hover:text-primary">
                                <span>{n.name}</span>
                                <ExternalLink className="size-3 text-text-muted group-hover:text-primary" />
                              </div>
                              <div className="font-mono-num text-[11px] text-text-muted">
                                {n.ipv4 || "--"} · {n.region}
                                {n.provider ? ` · ${n.provider}` : ""}
                              </div>
                              {((n.price && n.price > 0) || (n.expired_at && n.expired_at > 0)) && (() => {
                                const exp = formatExpiry(n.expired_at);
                                const priceText = formatPrice(n.price, n.currency, n.billing_cycle);
                                return (
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono-num text-[10px]">
                                    {priceText && (
                                      <span className="text-primary">
                                        {priceText}
                                        {n.auto_renew ? " (自动续费)" : ""}
                                      </span>
                                    )}
                                    {exp.dateStr && (
                                      <span className={exp.urgent ? "text-warning" : "text-text-muted"}>
                                        {exp.dateStr} · {exp.label}
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}
                            </button>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <Badge variant="outline" className="rounded-sm bg-card text-[11px]">
                                {n.group}
                              </Badge>
                              {n.tags.map((t) => (
                                <Badge
                                  key={t}
                                  variant="secondary"
                                  className="rounded-sm bg-surface text-[11px] font-normal text-text-secondary"
                                >
                                  {t}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="secondary"
                              className={`rounded-full ${
                                isMuted
                                  ? "bg-surface-dim text-text-secondary"
                                  : n.status === "online"
                                    ? "bg-success/10 text-success"
                                    : n.status === "grace"
                                      ? "bg-warning/10 text-warning"
                                      : "bg-error/10 text-error"
                              }`}
                            >
                              <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                              {isMuted
                                ? "已静默"
                                : n.status === "online"
                                  ? "在线"
                                  : n.status === "grace"
                                    ? "宽限期"
                                    : "离线"}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="w-36 space-y-1 font-mono-num text-[11px]">
                              <div className="flex items-center gap-1.5">
                                <span className="w-6 text-text-muted">CPU</span>
                                <Progress
                                  value={Math.min(100, n.live.cpu)}
                                  className="h-1.5 flex-1 bg-surface-container"
                                />
                                <span className="w-8 text-right">{Math.round(n.live.cpu)}%</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="w-6 text-text-muted">MEM</span>
                                <Progress
                                  value={Math.min(100, ramPct)}
                                  className="h-1.5 flex-1 bg-surface-container [&_[data-slot=progress-indicator]]:bg-accent"
                                />
                                <span className="w-8 text-right">{Math.round(ramPct)}%</span>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-mono-num text-xs">
                            <div className="text-primary">
                              ↑ {formatBytes(n.live.net_out_bps, true)}
                            </div>
                            <div className="text-accent">
                              ↓ {formatBytes(n.live.net_in_bps, true)}
                            </div>
                          </TableCell>
                          <TableCell className="min-w-[116px]">
                            <div className="flex flex-col gap-1">
                              <div className="flex justify-between font-mono-num text-[11px] text-text-secondary">
                                <span>{formatBytes(n.quota_used)}</span>
                                <span>
                                  {n.traffic_limit > 0
                                    ? formatBytes(n.traffic_limit)
                                    : "不限"}
                                </span>
                              </div>
                              <Progress
                                value={
                                  n.traffic_limit > 0 ? Math.min(100, n.quota_pct) : 15
                                }
                                className="h-1.5 bg-surface-container"
                              />
                              <div className="text-[10px] text-text-muted">
                                {trafficTypeLabel(n.traffic_limit_type)} · {n.traffic_reset_day}日重置
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="pr-4 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <div className="text-right">
                                <Badge
                                  variant="secondary"
                                  className={`font-mono-num ${
                                    isMuted
                                      ? "bg-surface-dim text-text-secondary"
                                      : isSynced
                                        ? "bg-success/10 text-success"
                                        : "bg-warning/10 text-warning"
                                  }`}
                                >
                                  {isMuted
                                    ? "silenced"
                                    : isSynced
                                      ? `synced v${n.synced_version}`
                                      : `pending v${n.config_version}`}
                                </Badge>
                                <div className="mt-0.5 font-mono-num text-[10px] text-text-muted">
                                  {formatClock(n.last_seen_at)}
                                </div>
                              </div>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                title="编辑节点自定义配置"
                                onClick={() => setEditingNodeId(n.id)}
                                className="text-text-muted hover:text-primary"
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Card>
            </div>,

            /* 3. 网络探测 (Probes) */
            <div key="probes" className="space-y-5">
              <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
                <div>
                  <h1 className="text-[26px] leading-tight font-bold tracking-tight">
                    网络探测 · 多点拨测
                  </h1>
                  <p className="mt-1 text-[13px] text-text-secondary">
                    基于声明式标签选择器下发 ICMP / TCP / HTTP 拨测策略与链路延迟矩阵
                  </p>
                </div>
                <div className="inline-flex items-center rounded border border-border bg-surface p-0.5">
                  {(["all", "icmp", "tcp", "http"] as const).map((k) => (
                    <Button
                      key={k}
                      type="button"
                      size="xs"
                      variant={probeKindFilter === k ? "outline" : "ghost"}
                      onClick={() => setProbeKindFilter(k)}
                      className={`font-mono-num uppercase ${
                        probeKindFilter === k ? "bg-card text-primary shadow-2xs" : ""
                      }`}
                    >
                      {k === "all" ? "全部" : k}
                    </Button>
                  ))}
                </div>
              </div>

              <Card className="bg-surface py-4 shadow-none">
                <CardContent className="px-4">
                  <form
                    onSubmit={handleCreateProbe}
                    className="grid grid-cols-1 gap-3 sm:grid-cols-6"
                  >
                    <Input
                      value={newProbeName}
                      onChange={(e) => setNewProbeName(e.target.value)}
                      placeholder="任务名称 (如: 东京ICMP)"
                      className="bg-card shadow-none"
                    />
                    <Select
                      value={newProbeKind}
                      onValueChange={(v) => setNewProbeKind(v as ProbeKind)}
                    >
                      <SelectTrigger className="w-full bg-card font-mono-num shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="tcp">TCP</SelectItem>
                        <SelectItem value="icmp">ICMP</SelectItem>
                        <SelectItem value="http">HTTP</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      value={newProbeTarget}
                      onChange={(e) => setNewProbeTarget(e.target.value)}
                      placeholder="目标 (如: 1.1.1.1 或 URL)"
                      className="bg-card font-mono-num shadow-none"
                    />
                    <Select value={newProbeGroup} onValueChange={setNewProbeGroup}>
                      <SelectTrigger className="w-full bg-card shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__all__">分组: 全部节点</SelectItem>
                        {groups.map((g) => (
                          <SelectItem key={g} value={g}>
                            分组: {g}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={newProbeTags}
                      onChange={(e) => setNewProbeTags(e.target.value)}
                      placeholder="匹配标签 (可选,如 asia)"
                      className="bg-card font-mono-num shadow-none"
                    />
                    <Button type="submit">新建并自动下发</Button>
                  </form>
                </CardContent>
              </Card>

              <Card className="gap-0 overflow-hidden py-0 shadow-none">
                <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-base font-bold">声明式探测任务列表</CardTitle>
                    <Badge
                      variant="secondary"
                      className="rounded-full bg-primary/10 font-mono-num text-primary"
                    >
                      {filteredProbes.length} 个任务
                    </Badge>
                  </div>
                  <span className="font-mono-num text-xs text-text-muted">
                    点击任意行查看规则预览与延迟矩阵
                  </span>
                </CardHeader>
                <Table>
                  <TableHeader>
                    <TableRow className="bg-surface hover:bg-surface">
                      <TableHead className="pl-4 text-xs text-text-secondary">任务名称</TableHead>
                      <TableHead className="text-xs text-text-secondary">协议</TableHead>
                      <TableHead className="text-xs text-text-secondary">探测目标地址</TableHead>
                      <TableHead className="text-xs text-text-secondary">周期 / 超时</TableHead>
                      <TableHead className="text-xs text-text-secondary">声明式标签选择器</TableHead>
                      <TableHead className="text-xs text-text-secondary">下发同步</TableHead>
                      <TableHead className="pr-4 text-right text-xs text-text-secondary">启停</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="text-[13px]">
                    {filteredProbes.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="py-10 text-center text-xs text-text-secondary">
                          未找到匹配的探测任务
                        </TableCell>
                      </TableRow>
                    )}
                    {filteredProbes.map((p) => {
                      const matched = nodes.filter((n) => matchesSelector(n, p.selector));
                      const isSelected = activeProbe?.id === p.id;
                      const selectorText =
                        [
                          p.selector.groups.length
                            ? `groups: ${p.selector.groups.join(",")}`
                            : "",
                          p.selector.tags.length ? `tags: ${p.selector.tags.join(",")}` : "",
                        ]
                          .filter(Boolean)
                          .join(", ") || "all nodes";
                      return (
                        <TableRow
                          key={p.id}
                          onClick={() => setSelectedProbeId(p.id)}
                          className={`cursor-pointer ${
                            isSelected ? "bg-primary/5" : "hover:bg-surface/70"
                          }`}
                        >
                          <TableCell className="pl-4 font-semibold">
                            <span
                              className={`inline-flex items-center gap-2 ${
                                isSelected ? "text-primary" : ""
                              }`}
                            >
                              <span
                                className={`size-1.5 rounded-full ${
                                  p.enabled ? "bg-success" : "bg-text-muted"
                                }`}
                              />
                              {p.name}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="secondary"
                              className={`rounded-sm font-mono-num uppercase ${
                                p.kind === "http"
                                  ? "bg-success/10 text-success"
                                  : p.kind === "tcp"
                                    ? "bg-accent/10 text-accent"
                                    : "bg-primary/10 text-primary"
                              }`}
                            >
                              {p.kind}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono-num">{p.target}</TableCell>
                          <TableCell className="font-mono-num text-text-secondary">
                            {p.interval_sec}s / {p.timeout_ms}ms
                          </TableCell>
                          <TableCell>
                            <code className="rounded border border-border bg-surface px-2 py-0.5 font-mono-num text-[11px]">
                              {selectorText}
                            </code>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="secondary"
                              className="rounded-full bg-success/10 font-mono-num text-success"
                            >
                              {matched.length}/{nodes.length} synced
                            </Badge>
                          </TableCell>
                          <TableCell
                            className="pr-4 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-2">
                              <Switch
                                checked={p.enabled}
                                onCheckedChange={async (checked) => {
                                  try {
                                    await toggleProbe(p.id, checked);
                                    setProbes((prev) =>
                                      prev.map((x) =>
                                        x.id === p.id ? { ...x, enabled: checked } : x,
                                      ),
                                    );
                                  } catch (err) {
                                    toast.error(err instanceof Error ? err.message : "切换失败");
                                  }
                                }}
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                title="删除探测任务"
                                onClick={() => void handleDeleteProbe(p.id)}
                                className="text-text-muted hover:text-error"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Card>

              {activeProbe && (
                <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
                  <Card className="py-4 shadow-none lg:col-span-4">
                    <CardContent className="space-y-4 px-4">
                      <div className="border-b border-border pb-3">
                        <h2 className="text-base font-bold">声明式规则与命中预览</h2>
                        <p className="mt-0.5 text-xs text-primary">
                          当前选中: {activeProbe.name}
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-text-secondary">编译后下发表达式</span>
                          <span className="text-text-muted">自动匹配</span>
                        </div>
                        <pre className="overflow-x-auto rounded border border-border bg-surface p-3 font-mono-num text-xs text-primary">
                          <code>
                            {activeProbe.selector.groups.length
                              ? `group in [${activeProbe.selector.groups.join(", ")}]`
                              : activeProbe.selector.tags.length
                                ? `tags intersect [${activeProbe.selector.tags.join(", ")}]`
                                : "* (all online agents)"}
                          </code>
                        </pre>
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-text-secondary">实时命中节点列表</span>
                          <span className="font-mono-num text-primary">
                            已命中 {activeProbeMatchedNodes.length}/{nodes.length} 台
                          </span>
                        </div>
                        <div className="divide-y divide-border-subtle rounded border border-border bg-surface/50">
                          {activeProbeMatchedNodes.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => setSelectedNodeId(m.id)}
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] hover:bg-surface"
                            >
                              <span className="flex items-center gap-2 font-medium">
                                <span
                                  className={`size-1.5 rounded-full ${
                                    m.status === "online" ? "bg-success" : "bg-warning"
                                  }`}
                                />
                                {m.name} ({m.region})
                              </span>
                              <span className="font-mono-num text-xs text-text-secondary">
                                {m.ipv4 || "--"}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="gap-0 overflow-hidden py-0 shadow-none lg:col-span-8">
                    <CardHeader className="border-b border-border px-4 py-3">
                      <CardTitle className="text-base font-bold">多节点实时延迟与丢包矩阵</CardTitle>
                      <p className="font-mono-num text-xs text-text-secondary">
                        目标: {activeProbe.target} ({activeProbe.kind.toUpperCase()}) · 最近 1 小时采样
                      </p>
                    </CardHeader>
                    <CardContent className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
                      {activeProbeLatencyMatrix.map(({ node, avgMs, lossPct }) => (
                        <button
                          key={node.id}
                          type="button"
                          onClick={() => setSelectedNodeId(node.id)}
                          className="rounded border border-border bg-surface p-3.5 text-left transition-colors hover:border-primary/40"
                        >
                          <div className="flex items-center justify-between text-xs text-text-secondary">
                            <span>
                              {node.name} ({node.region})
                            </span>
                            <span
                              className={`font-mono-num ${
                                lossPct >= 2 ? "text-warning" : "text-success"
                              }`}
                            >
                              {lossPct}% 丢包
                            </span>
                          </div>
                          <div
                            className={`mt-2 font-mono-num text-[22px] font-bold ${
                              avgMs >= 80 ? "text-warning" : ""
                            }`}
                          >
                            {avgMs} ms
                          </div>
                          <Progress
                            value={Math.min(100, Math.max(10, avgMs))}
                            className="mt-2 h-1.5 bg-surface-container"
                          />
                        </button>
                      ))}
                    </CardContent>
                  </Card>
                </section>
              )}
            </div>,

            /* 4. 告警中心 (Alerting) */
            <div key="alerting" className="space-y-5">
              <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
                <div>
                  <h1 className="text-[26px] leading-tight font-bold tracking-tight">告警中心</h1>
                  <p className="mt-1 text-[13px] text-text-secondary">
                    实时告警事件流、声明式阈值规则与多渠道通知分发
                  </p>
                </div>
                <Badge variant="outline" className="h-8 self-start rounded bg-surface px-3 text-text-secondary">
                  <span className="mr-1.5 size-1.5 rounded-full bg-success" />
                  实时事件流同步中
                </Badge>
              </div>

              <AnimatedGroup
                preset="blur-slide"
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
              >
                <Card className="py-4 shadow-none">
                  <CardContent className="px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">活跃告警</span>
                      <Badge variant="secondary" className="rounded-full bg-error/10 font-mono-num text-error">
                        firing
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <NumberTicker
                        value={firingEvents.length}
                        className="font-mono-num text-[26px] leading-none font-bold text-error"
                      />
                      <span className="text-[13px] text-text-secondary">条</span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">静默中节点</span>
                      <Badge variant="secondary" className="rounded-full bg-warning/10 font-mono-num text-warning">
                        silenced
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <NumberTicker
                        value={mutedCount}
                        className="font-mono-num text-[26px] leading-none font-bold text-foreground"
                      />
                      <span className="text-[13px] text-text-secondary">台</span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">生效规则数</span>
                      <ShieldAlert className="size-4 text-text-muted" />
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <NumberTicker
                        value={rules.filter((r) => r.enabled).length}
                        className="font-mono-num text-[26px] leading-none font-bold text-foreground"
                      />
                      <span className="text-[13px] text-text-secondary">条</span>
                    </div>
                  </CardContent>
                </Card>

                <Card className="py-4 shadow-none">
                  <CardContent className="px-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-text-secondary">通知渠道状态</span>
                      <Badge variant="secondary" className="rounded-full bg-success/10 text-success">
                        健康
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="font-mono-num text-[26px] leading-none font-bold text-success">
                        <NumberTicker
                          value={channels.filter((c) => c.enabled).length}
                          className="text-[26px] leading-none font-bold text-success"
                        />
                        /{channels.length}
                      </span>
                      <span className="text-[13px] text-text-secondary">正常</span>
                    </div>
                  </CardContent>
                </Card>
              </AnimatedGroup>

              <Card className="gap-0 overflow-hidden py-0 shadow-none">
                <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-base font-bold">活跃告警与事件流</CardTitle>
                    <Badge variant="outline" className="bg-surface font-mono-num text-text-secondary">
                      {events.length} 条记录
                    </Badge>
                  </div>
                  <span className="text-xs text-text-muted">按触发时间倒序排列</span>
                </CardHeader>
                <Table>
                  <TableHeader>
                    <TableRow className="bg-surface hover:bg-surface">
                      <TableHead className="pl-4 text-xs text-text-secondary">状态</TableHead>
                      <TableHead className="text-xs text-text-secondary">触发规则名</TableHead>
                      <TableHead className="text-xs text-text-secondary">目标节点</TableHead>
                      <TableHead className="text-xs text-text-secondary">告警详情</TableHead>
                      <TableHead className="text-right text-xs text-text-secondary">触发时间</TableHead>
                      <TableHead className="pr-4 text-right text-xs text-text-secondary">快捷操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="text-[13px]">
                    {events.map((ev) => (
                      <TableRow key={ev.id} className="hover:bg-surface/70">
                        <TableCell className="pl-4">
                          <Badge
                            variant="secondary"
                            className={`rounded-full font-mono-num ${
                              ev.status === "firing"
                                ? "bg-error/10 text-error"
                                : "bg-accent/10 text-accent"
                            }`}
                          >
                            <span className="mr-1.5 size-1.5 rounded-full bg-current" />
                            {ev.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-semibold">{ev.rule_name}</TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            onClick={() => setSelectedNodeId(ev.node_id)}
                            className="px-0 text-[13px]"
                          >
                            {ev.node_name}
                          </Button>
                        </TableCell>
                        <TableCell className="text-text-secondary">{ev.message}</TableCell>
                        <TableCell className="text-right font-mono-num text-xs text-text-muted">
                          {formatDateTime(ev.started_at)}
                        </TableCell>
                        <TableCell className="pr-4 text-right">
                          {ev.status === "firing" ? (
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => handleToggleMute(ev.node_id)}
                              >
                                静默 2h
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => handleResolveEvent(ev.id)}
                                className="text-primary"
                              >
                                标记恢复
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-text-muted">已恢复</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>

              <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <Card className="gap-0 overflow-hidden py-0 shadow-none lg:col-span-7">
                  <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
                    <CardTitle className="text-base font-bold">声明式告警规则</CardTitle>
                    <span className="text-xs text-text-muted">支持全部 7 类指标与防抖评估</span>
                  </CardHeader>
                  <div className="border-b border-border bg-surface/60 p-3">
                    <form
                      onSubmit={handleCreateRule}
                      className="grid grid-cols-1 gap-2 sm:grid-cols-6"
                    >
                      <Input
                        value={newRuleName}
                        onChange={(e) => setNewRuleName(e.target.value)}
                        placeholder="规则名称"
                        className="h-8 bg-card text-xs shadow-none"
                      />
                      <Select
                        value={newRuleMetric}
                        onValueChange={(v) => setNewRuleMetric(v as AlertMetric)}
                      >
                        <SelectTrigger size="sm" className="w-full bg-card font-mono-num text-xs shadow-none">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="cpu">cpu (%)</SelectItem>
                          <SelectItem value="ram">ram (%)</SelectItem>
                          <SelectItem value="disk">disk (%)</SelectItem>
                          <SelectItem value="traffic_pct">traffic_pct (%)</SelectItem>
                          <SelectItem value="ping_loss">ping_loss (%)</SelectItem>
                          <SelectItem value="ping_ms">ping_ms (ms)</SelectItem>
                          <SelectItem value="offline">offline (1)</SelectItem>
                        </SelectContent>
                      </Select>
                      <div className="flex gap-1">
                        <Select
                          value={newRuleOp}
                          onValueChange={(v) => setNewRuleOp(v as AlertOperator)}
                        >
                          <SelectTrigger size="sm" className="w-16 bg-card font-mono-num text-xs shadow-none">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="gte">≥</SelectItem>
                            <SelectItem value="gt">&gt;</SelectItem>
                            <SelectItem value="lte">≤</SelectItem>
                            <SelectItem value="lt">&lt;</SelectItem>
                          </SelectContent>
                        </Select>
                        <Input
                          value={newRuleThreshold}
                          onChange={(e) => setNewRuleThreshold(e.target.value)}
                          placeholder="阈值"
                          className="h-8 bg-card font-mono-num text-xs shadow-none"
                        />
                      </div>
                      <Input
                        value={newRuleDuration}
                        onChange={(e) => setNewRuleDuration(e.target.value)}
                        placeholder="防抖秒数"
                        className="h-8 bg-card font-mono-num text-xs shadow-none"
                      />
                      <Select value={newRuleGroup} onValueChange={setNewRuleGroup}>
                        <SelectTrigger size="sm" className="w-full bg-card text-xs shadow-none">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__all__">全部节点</SelectItem>
                          {groups.map((g) => (
                            <SelectItem key={g} value={g}>
                              分组: {g}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button type="submit" size="sm" className="h-8 text-xs">
                        新增规则
                      </Button>
                    </form>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-surface hover:bg-surface">
                        <TableHead className="pl-4 text-xs text-text-secondary">规则名称</TableHead>
                        <TableHead className="text-xs text-text-secondary">指标</TableHead>
                        <TableHead className="text-xs text-text-secondary">防抖</TableHead>
                        <TableHead className="text-xs text-text-secondary">标签范围</TableHead>
                        <TableHead className="pr-4 text-right text-xs text-text-secondary">启停 / 删除</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="text-[13px]">
                      {rules.map((r) => (
                        <TableRow key={r.id} className="hover:bg-surface/70">
                          <TableCell className="pl-4 font-semibold">{r.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="bg-surface font-mono-num text-[11px] text-primary">
                              {r.metric}{" "}
                              {r.operator === "gt"
                                ? ">"
                                : r.operator === "lt"
                                  ? "<"
                                  : r.operator === "lte"
                                    ? "≤"
                                    : "≥"}{" "}
                              {r.threshold}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono-num text-text-secondary">
                            {r.duration_sec}s
                          </TableCell>
                          <TableCell className="font-mono-num text-xs text-text-secondary">
                            {r.selector.groups.length
                              ? `groups: ${r.selector.groups.join(",")}`
                              : r.selector.tags.length
                                ? `tags: ${r.selector.tags.join(",")}`
                                : "全部节点"}
                          </TableCell>
                          <TableCell className="pr-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              <Switch
                                checked={r.enabled}
                                onCheckedChange={async (checked) => {
                                  try {
                                    await toggleAlertRule(r.id, checked);
                                    setRules((prev) =>
                                      prev.map((x) =>
                                        x.id === r.id ? { ...x, enabled: checked } : x,
                                      ),
                                    );
                                  } catch (err) {
                                    toast.error(err instanceof Error ? err.message : "切换失败");
                                  }
                                }}
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                title="删除告警规则"
                                onClick={() => void handleDeleteRule(r.id)}
                                className="text-text-muted hover:text-error"
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>

                <Card className="py-4 shadow-none lg:col-span-5">
                  <CardContent className="space-y-3 px-4">
                    <div className="flex items-center justify-between border-b border-border pb-2.5">
                      <h2 className="text-base font-bold">通知渠道 (Webhook / TG / SMTP)</h2>
                      <span className="font-mono-num text-xs text-text-muted">{channels.length} 个</span>
                    </div>
                    <form onSubmit={handleCreateChannel} className="space-y-2 rounded-md border border-border bg-surface/60 p-3">
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          value={newChName}
                          onChange={(e) => setNewChName(e.target.value)}
                          placeholder="渠道名称 (如: 运维群)"
                          className="h-8 bg-card text-xs shadow-none"
                        />
                        <Select
                          value={newChKind}
                          onValueChange={(v) => setNewChKind(v as ChannelKind)}
                        >
                          <SelectTrigger size="sm" className="w-full bg-card font-mono-num text-xs shadow-none">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="webhook">Webhook</SelectItem>
                            <SelectItem value="telegram">Telegram Bot</SelectItem>
                            <SelectItem value="email">SMTP 邮件</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Input
                        value={newChField1}
                        onChange={(e) => setNewChField1(e.target.value)}
                        placeholder={
                          newChKind === "webhook"
                            ? "https://hooks.example.com/..."
                            : newChKind === "telegram"
                              ? "Telegram Bot Token"
                              : "SMTP 主机与端口 (如 smtp.qq.com:465)"
                        }
                        className="h-8 bg-card font-mono-num text-xs shadow-none"
                      />
                      <Input
                        value={newChField2}
                        onChange={(e) => setNewChField2(e.target.value)}
                        placeholder={
                          newChKind === "webhook"
                            ? "HMAC 签名密钥 Secret (可选)"
                            : newChKind === "telegram"
                              ? "Telegram Chat ID"
                              : "收件人邮箱 (多个逗号分隔)"
                        }
                        className="h-8 bg-card font-mono-num text-xs shadow-none"
                      />
                      {newChKind === "email" && (
                        <Input
                          type="password"
                          value={newChSmtpAuth}
                          onChange={(e) => setNewChSmtpAuth(e.target.value)}
                          placeholder="SMTP 认证 user@domain:password"
                          className="h-8 bg-card font-mono-num text-xs shadow-none"
                        />
                      )}
                      <Button type="submit" size="sm" className="h-8 w-full text-xs">
                        添加通知渠道
                      </Button>
                    </form>

                    <div className="space-y-2">
                      {channels.length === 0 && (
                        <div className="py-4 text-center text-xs text-text-muted">
                          尚未配置通知渠道，添加后可点击“测试”验证真实推送
                        </div>
                      )}
                      {channels.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-2 rounded border border-border bg-surface p-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{c.name}</div>
                            <div className="mt-0.5 truncate font-mono-num text-text-secondary">
                              {c.kind.toUpperCase()} · {c.target_hint}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={testingChannelId === c.id}
                              onClick={() => void handleTestChannel(c.id)}
                              className="h-7 px-2 text-[11px]"
                            >
                              <Send className="size-3" />
                              <span>{testingChannelId === c.id ? "发送中" : "测试"}</span>
                            </Button>
                            <Switch
                              checked={c.enabled}
                              onCheckedChange={async (checked) => {
                                try {
                                  await toggleAlertChannel(c.id, checked);
                                  setChannels((prev) =>
                                    prev.map((x) =>
                                      x.id === c.id ? { ...x, enabled: checked } : x,
                                    ),
                                  );
                                } catch (err) {
                                  toast.error(err instanceof Error ? err.message : "切换失败");
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              title="删除渠道"
                              onClick={() => void handleDeleteChannel(c.id)}
                              className="text-text-muted hover:text-error"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              </section>
            </div>,

            /* 5. 系统与审计 (System) */
            <div key="system" className="space-y-5">
              <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 sm:flex-row sm:items-center">
                <div>
                  <h1 className="text-[26px] leading-tight font-bold tracking-tight">系统与审计</h1>
                  <p className="mt-1 text-[13px] text-text-secondary">
                    控制面全局配置、节点一键接入与不可变操作审计
                  </p>
                </div>
                <Badge
                  variant="secondary"
                  className="self-start rounded-full bg-success/10 px-3 py-1 text-success"
                >
                  <span className="mr-1.5 size-1.5 rounded-full bg-success" />
                  配置同步正常
                </Badge>
              </div>

              <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
                <div className="space-y-5 lg:col-span-7">
                  <Card className="py-5 shadow-none">
                    <CardContent className="space-y-4 px-5">
                      <div className="flex items-center justify-between border-b border-border pb-3">
                        <div className="flex items-center gap-2">
                          <SlidersHorizontal className="size-4 text-primary" />
                          <h2 className="text-base font-bold">站点设置与公开页脱敏策略</h2>
                        </div>
                        <span className="font-mono-num text-xs text-text-muted">GLOBAL_CONFIG</span>
                      </div>

                      <div>
                        <label className="mb-1.5 block text-[13px] text-text-secondary">
                          站点名称
                        </label>
                        <div className="flex items-center gap-2.5">
                          <Input
                            type="text"
                            value={siteNameDraft}
                            onChange={(e) => setSiteNameDraft(e.target.value)}
                            className="flex-1 bg-surface shadow-none"
                          />
                          <Button
                            type="button"
                            onClick={() => {
                              if (!siteNameDraft.trim()) return;
                              void handlePatchSite(
                                { site_name: siteNameDraft.trim() },
                                `站点名称已更新为「${siteNameDraft.trim()}」`,
                              );
                            }}
                          >
                            保存
                          </Button>
                        </div>
                      </div>

                      <div>
                        <span className="mb-1.5 block text-[13px] text-text-secondary">
                          公开脱敏与默认视图策略
                        </span>
                        <div className="divide-y divide-border-subtle rounded-md border border-border bg-surface/50">
                          <div className="flex items-center justify-between px-4 py-3">
                            <div>
                              <div className="text-[13px] font-medium">公开看板隐藏真实 IP</div>
                              <div className="text-xs text-text-secondary">
                                公开页仅展示节点区域与脱敏段（如 137.xx.xx.189）
                              </div>
                            </div>
                            <Switch
                              checked={site.mask_ip_on_public}
                              onCheckedChange={(next) => {
                                void handlePatchSite(
                                  { mask_ip_on_public: next },
                                  next ? "已开启公开看板 IP 脱敏" : "已关闭公开看板 IP 脱敏",
                                );
                              }}
                            />
                          </div>

                          <div className="flex items-center justify-between px-4 py-3">
                            <div>
                              <div className="text-[13px] font-medium">公开看板隐藏账单价格</div>
                              <div className="text-xs text-text-secondary">
                                屏蔽实例月付成本与续费周期
                              </div>
                            </div>
                            <Switch
                              checked={site.mask_billing_on_public}
                              onCheckedChange={(next) => {
                                void handlePatchSite(
                                  { mask_billing_on_public: next },
                                  next ? "已开启公开看板账单脱敏" : "已关闭公开看板账单脱敏",
                                );
                              }}
                            />
                          </div>

                          <div className="flex items-center justify-between px-4 py-3">
                            <div>
                              <div className="text-[13px] font-medium">默认公开看板风格</div>
                              <div className="text-xs text-text-secondary">
                                极简专业状态页 / HAVEN 空间玻璃看板
                              </div>
                            </div>
                            <div className="inline-flex rounded border border-border bg-card p-0.5 text-xs">
                              <Button
                                type="button"
                                size="xs"
                                variant={site.public_view_mode === "minimal" ? "default" : "ghost"}
                                onClick={() =>
                                  void handlePatchSite(
                                    { public_view_mode: "minimal" },
                                    "默认公开看板已切换为极简风",
                                  )
                                }
                              >
                                极简风
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant={site.public_view_mode === "spatial" ? "default" : "ghost"}
                                onClick={() =>
                                  void handlePatchSite(
                                    { public_view_mode: "spatial" },
                                    "默认公开看板已切换为空间玻璃风",
                                  )
                                }
                              >
                                空间玻璃
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="py-5 shadow-none">
                    <CardContent className="space-y-4 px-5">
                      <div className="flex items-center justify-between border-b border-border pb-3">
                        <div className="flex items-center gap-2">
                          <Terminal className="size-4 text-primary" />
                          <h2 className="text-base font-bold">一键 Agent 安装命令生成器</h2>
                        </div>
                        <span className="font-mono-num text-xs text-primary">ENROLL_CLI</span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1 text-xs">
                          <span className="block text-text-secondary">目标分组 (--group)</span>
                          <Select value={installGroup} onValueChange={setInstallGroup}>
                            <SelectTrigger className="w-full bg-surface shadow-none">
                              <SelectValue placeholder="选择分组" />
                            </SelectTrigger>
                            <SelectContent>
                              {Array.from(new Set([...PRESET_GROUPS, ...groups])).map((g) => (
                                <SelectItem key={g} value={g}>
                                  {g}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1 text-xs">
                          <span className="block text-text-secondary">
                            节点标签 (--tags，可多选)
                          </span>
                          <TagMultiSelect
                            options={Array.from(new Set([...PRESET_TAGS, ...allTags]))}
                            value={installTags
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean)}
                            onChange={(next) => setInstallTags(next.join(","))}
                          />
                        </div>
                      </div>

                      <div className="rounded-md border border-border bg-surface p-3.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono-num text-xs text-text-secondary">
                            CLI · ENROLLMENT ({activeEnrollToken ? `${activeEnrollToken.slice(0, 14)}...` : "动态令牌"})
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => void handleRotateEnrollToken()}
                              title="吊销当前注册密钥并生成新密钥"
                            >
                              <RotateCw className="size-3.5" />
                              <span>轮换注册密钥</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                void navigator.clipboard?.writeText(installCommand);
                                setCopiedCmd(true);
                                toast.success("Agent 安装命令已复制到剪贴板");
                                setTimeout(() => setCopiedCmd(false), 1800);
                              }}
                            >
                              {copiedCmd ? (
                                <Check className="size-3.5 text-success" />
                              ) : (
                                <Copy className="size-3.5" />
                              )}
                              <span>{copiedCmd ? "已复制" : "一键复制"}</span>
                            </Button>
                          </div>
                        </div>
                        <pre className="overflow-x-auto font-mono-num text-xs leading-relaxed">
                          <code>{installCommand}</code>
                        </pre>
                      </div>

                      <div className="text-xs text-text-secondary">
                        接入后将自动继承{" "}
                        <strong className="font-mono-num text-primary">
                          {installPreviewProbes.length}
                        </strong>{" "}
                        条探测任务：
                        {installPreviewProbes.map((p) => p.name).join("、") || "无"}
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="py-5 shadow-none">
                    <CardContent className="space-y-4 px-5">
                      <div className="flex items-center justify-between border-b border-border pb-3">
                        <div className="flex items-center gap-2">
                          <KeyRound className="size-4 text-primary" />
                          <h2 className="text-base font-bold">管理员凭据安全 ({adminUsername})</h2>
                        </div>
                        <span className="font-mono-num text-xs text-text-muted">{appVer}</span>
                      </div>
                      <form
                        onSubmit={handleChangePassword}
                        className="grid grid-cols-1 gap-3 sm:grid-cols-3"
                      >
                        <Input
                          type="password"
                          autoComplete="current-password"
                          value={oldPasswordDraft}
                          onChange={(e) => setOldPasswordDraft(e.target.value)}
                          placeholder="当前密码"
                          className="bg-surface shadow-none"
                        />
                        <Input
                          type="password"
                          autoComplete="new-password"
                          value={newPasswordDraft}
                          onChange={(e) => setNewPasswordDraft(e.target.value)}
                          placeholder="新密码 (至少 8 位)"
                          className="bg-surface shadow-none"
                        />
                        <Button type="submit">更新管理员密码</Button>
                      </form>
                    </CardContent>
                  </Card>
                </div>

                <Card className="gap-0 overflow-hidden py-0 shadow-none lg:col-span-5">
                  <CardHeader className="flex-row items-center justify-between gap-2 border-b border-border px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <History className="size-4 text-primary" />
                      <CardTitle className="text-base font-bold">操作审计日志</CardTitle>
                    </div>
                    <Select value={auditActionFilter} onValueChange={setAuditActionFilter}>
                      <SelectTrigger size="sm" className="w-36 bg-surface text-xs shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__all__">全部动作</SelectItem>
                        {auditActionTypes.map((act) => (
                          <SelectItem key={act} value={act}>
                            {act}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </CardHeader>
                  <div className="divide-y divide-border-subtle">
                    {filteredAudits.length === 0 && (
                      <div className="px-5 py-10 text-center text-xs text-text-secondary">
                        暂无匹配的审计日志
                      </div>
                    )}
                    {filteredAudits.map((a) => (
                      <div key={a.id} className="px-5 py-3 transition-colors hover:bg-surface/60">
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-num text-xs text-text-muted">
                              {formatDateTime(a.created_at)}
                            </span>
                            <Badge
                              variant="secondary"
                              className={`rounded font-mono-num text-[11px] ${
                                a.actor === "admin"
                                  ? "bg-primary/10 text-primary"
                                  : "bg-surface text-text-secondary"
                              }`}
                            >
                              {a.actor}
                            </Badge>
                          </div>
                          <Badge variant="outline" className="bg-surface font-mono-num text-[11px]">
                            {a.action}
                          </Badge>
                        </div>
                        <div className="text-[13px]">{a.summary}</div>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            </div>,
          ]}
          </TransitionPanel>
        </main>
      </div>

      <Suspense fallback={null}>
        <NodeDetailDrawer
          node={selectedNode}
          probes={probes}
          rules={rules}
          events={events}
          audits={audits}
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
      <Toaster position="bottom-right" theme={dark ? "dark" : "light"} />
    </div>
  );
}

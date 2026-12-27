import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MotionConfig } from "motion/react";
import {
  ArrowUpCircle,
  ArrowUpDown,
  BadgeCheck,
  Cable,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coins,
  Cpu,
  HardDrive,
  Loader2,
  MemoryStick,
  MoreHorizontal,
  Network,
  PanelRight,
  PanelRightClose,
  Pencil,
  Radar,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
} from "@/components/ui/disclosure";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LangRegion } from "@/components/ui/lang-region";
import { Progress } from "@/components/ui/progress";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import BellToggle from "@/components/ui/react-bits/BellToggle";
import ContextMeter from "@/components/ui/react-bits/ContextMeter";
import type {
  AlertEvent,
  AlertRule,
  AuditLogItem,
  MetricPoint,
  NodeItem,
  ProbeSeries,
  ProbeTask,
  TimelineItem,
} from "../types/contract";
import {
  fetchLatestRelease,
  fetchNodeMetrics,
  fetchNodeProbes,
  fetchNodeTimeline,
  runNodeDiag,
  runNodeOps,
  upgradeNodeAgent,
} from "../api/client";
import {
  useNodeById,
  useNodeNavList,
  type NodeNavEntry,
} from "../stores/telemetryStore";
import { computeTrafficForecast } from "../utils/forecast";
import {
  computeBandwidthPct,
  formatBandwidth,
  formatBytes,
  formatDateTime,
  formatExpiry,
  formatPrice,
  formatShortTime,
  formatUptime,
  matchesSelector,
  trafficTypeLabel,
} from "../utils/format";
import { AgentVersionBadge } from "./AgentVersionBadge";
import { AreaChart, type ChartSeries } from "./AreaChart";
import { NodeConnsCard } from "./NodeConnsCard";
import type { DiagKind } from "./NodeDiagPanel";
import { NodeExtMetricsCard } from "./NodeExtMetricsCard";
import { NodeGpuCard } from "./NodeGpuCard";
import { NodeServicesCard } from "./NodeServicesCard";
import { OsIcon } from "./OsIcon";
import { RegionFlag } from "./RegionFlag";

const NodeDiagPanel = lazy(() =>
  import("./NodeDiagPanel").then((m) => ({ default: m.NodeDiagPanel })),
);
const NodeOpsPanel = lazy(() =>
  import("./NodeOpsPanel").then((m) => ({ default: m.NodeOpsPanel })),
);
const NodeTerminalModal = lazy(() =>
  import("./NodeTerminalModal").then((m) => ({ default: m.NodeTerminalModal })),
);

interface NodeDetailDrawerProps {
  nodeId?: string | null;
  node?: NodeItem | null;
  nodes?: readonly NodeNavEntry[];
  probes: ProbeTask[];
  rules: AlertRule[];
  events: AlertEvent[];
  audits: AuditLogItem[];
  serverVersion?: string;
  readOnly?: boolean;
  maskIp?: boolean;
  spatial?: boolean;
  docked?: boolean;
  onToggleDocked?: () => void;
  activeTab?: DetailTab;
  onTabChange?: (tab: DetailTab) => void;
  onClose: () => void;
  onSelectNode?: (nodeId: string) => void;
  onToggleMute: (nodeId: string) => void;
  onEditNode?: (nodeId: string) => void;
  onDeleteNode?: (nodeId: string) => void;
}

export type DetailTab = "realtime" | "history" | "probes" | "diag" | "policies" | "timeline";

const PROBE_SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"] as const;
const EMPTY_TAGS: string[] = [];

const formatNetValue = (v: number) => formatBytes(v, true);
const formatConnsValue = (v: number) => `${Math.round(v)}`;

function operatorSymbol(op: string): string {
  switch (op) {
    case "gt":
      return ">";
    case "lt":
      return "<";
    case "lte":
      return "≤";
    default:
      return "≥";
  }
}

export function NodeDetailDrawer({
  nodeId: nodeIdProp = null,
  node: nodeProp,
  nodes: nodesProp,
  probes,
  rules,
  events,
  audits,
  serverVersion,
  readOnly = false,
  maskIp = false,
  spatial = false,
  docked = false,
  onToggleDocked,
  activeTab,
  onTabChange,
  onClose,
  onSelectNode,
  onToggleMute,
  onEditNode,
  onDeleteNode,
}: NodeDetailDrawerProps) {
  const storeNode = useNodeById(nodeIdProp);
  const storeNavList = useNodeNavList();
  const node = nodeProp !== undefined ? nodeProp : storeNode;
  const nodes = nodesProp ?? storeNavList;
  const currentNodeId = node?.id ?? null;
  const currentNodeName = node?.name ?? "";
  const currentNodeGroup = node?.group ?? "";
  const currentNodeTagsKey = node ? node.tags.join("\x1d") : "";
  const currentNodeTags = useMemo(
    () => (currentNodeTagsKey ? currentNodeTagsKey.split("\x1d") : EMPTY_TAGS),
    [currentNodeTagsKey],
  );
  const [internalTab, setInternalTab] = useState<DetailTab>(activeTab ?? "realtime");
  const tab = activeTab ?? internalTab;
  const setTab = (next: DetailTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [diagInitialKind, setDiagInitialKind] = useState<DiagKind | undefined>(undefined);
  const [hours, setHours] = useState<1 | 4 | 24>(4);
  const [loadMetric, setLoadMetric] = useState<"cpu" | "ram" | "disk" | "net" | "conns">("cpu");
  const [metricHistory, setMetricHistory] = useState<MetricPoint[]>([]);
  const [pinnedHistoryIdx, setPinnedHistoryIdx] = useState<number | null>(null);
  const [hoverHistoryIdx, setHoverHistoryIdx] = useState<number | null>(null);
  const [probeSeries, setProbeSeries] = useState<ProbeSeries[]>([]);
  const [remoteTimeline, setRemoteTimeline] = useState<TimelineItem[] | null>(null);
  const [loadingCharts, setLoadingCharts] = useState(false);
  const [loadingProbes, setLoadingProbes] = useState(false);
  const loadedProbesKeyRef = useRef<string | null>(null);
  const loadedTimelineKeyRef = useRef<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [upgradingAgent, setUpgradingAgent] = useState(false);
  const [extMetricsOpen, setExtMetricsOpen] = useState(true);
  const dockedAsideRef = useRef<HTMLElement | null>(null);
  const dockedReturnFocusRef = useRef<HTMLElement | null>(null);
  const modalReturnFocusRef = useRef<HTMLElement | null>(null);
  const wasModalOpenRef = useRef(false);
  const isDockedMode = docked && !readOnly;
  const isDockedOpen = isDockedMode && Boolean(node);

  const handleQuickUpgrade = async () => {
    if (!node || upgradingAgent) return;
    setUpgradingAgent(true);
    try {
      const rel = await fetchLatestRelease(true);
      const osRaw = (node.os || "").toLowerCase();
      const osKey = osRaw.includes("darwin") || osRaw.includes("mac")
        ? "darwin"
        : osRaw.includes("win")
          ? "windows"
          : "linux";
      const archRaw = (node.arch || "").toLowerCase();
      const archKey = archRaw.includes("arm64") || archRaw.includes("aarch64") ? "arm64" : "amd64";
      const asset = rel.assets[`${osKey}-${archKey}`];
      if (!asset?.url) {
        toast.error(`最新版本 ${rel.version} 未包含 ${osKey}-${archKey} Agent 二进制`);
        return;
      }
      await upgradeNodeAgent(node.id, {
        version: rel.version,
        url: asset.url,
        sha256: asset.sha256,
      });
      toast.success(`已向「${node.name}」下发 ${rel.version} 升级指令`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "下发升级指令失败");
    } finally {
      setUpgradingAgent(false);
    }
  };

  const nodeIndex = useMemo(
    () => (currentNodeId && nodes.length > 1 ? nodes.findIndex((n) => n.id === currentNodeId) : -1),
    [currentNodeId, nodes],
  );
  const prevNode =
    nodeIndex > 0 ? nodes[nodeIndex - 1] : nodeIndex === 0 ? nodes[nodes.length - 1] : null;
  const nextNode =
    nodeIndex >= 0 && nodes.length > 1 ? nodes[(nodeIndex + 1) % nodes.length] : null;

  const hasNode = currentNodeId !== null;
  const keydownStateRef = useRef({
    isDockedMode,
    terminalOpen,
    confirmDeleteOpen,
    actionsMenuOpen,
    navLength: nodes.length,
    prevNodeId: prevNode?.id ?? null,
    nextNodeId: nextNode?.id ?? null,
    onClose,
    onSelectNode,
  });
  keydownStateRef.current = {
    isDockedMode,
    terminalOpen,
    confirmDeleteOpen,
    actionsMenuOpen,
    navLength: nodes.length,
    prevNodeId: prevNode?.id ?? null,
    nextNodeId: nextNode?.id ?? null,
    onClose,
    onSelectNode,
  };

  useEffect(() => {
    if (activeTab === undefined) {
      setInternalTab("realtime");
    }
    setDiagInitialKind(undefined);
    setConfirmDeleteOpen(false);
    setTerminalOpen(false);
    setActionsMenuOpen(false);
  }, [currentNodeId, readOnly]);

  useLayoutEffect(() => {
    const isModalOpen = !isDockedMode && hasNode;
    if (isModalOpen && !wasModalOpenRef.current) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (active && active !== document.body) {
        modalReturnFocusRef.current = active;
      }
    }
    wasModalOpenRef.current = isModalOpen;
  }, [isDockedMode, hasNode]);

  useEffect(() => {
    if (!isDockedOpen) return;
    return () => {
      const target = dockedReturnFocusRef.current;
      dockedReturnFocusRef.current = null;
      if (target && target.isConnected && typeof target.focus === "function") {
        target.focus();
      }
    };
  }, [isDockedOpen]);

  useEffect(() => {
    if (!isDockedOpen) return;
    const aside = dockedAsideRef.current;
    if (!aside) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active && active !== document.body && !aside.contains(active)) {
      dockedReturnFocusRef.current = active;
    }
    if (!aside.contains(document.activeElement)) {
      aside.focus({ preventScroll: true });
    }
  }, [isDockedOpen, currentNodeId]);

  useEffect(() => {
    if (!currentNodeId) return;
    const interactiveRoleSelector =
      '[role="tab"], [role="tablist"], [role="menu"], [role="menubar"], [role="slider"], [role="listbox"], [role="radiogroup"], [role="combobox"]';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const state = keydownStateRef.current;
      if (state.isDockedMode && e.key === "Escape") {
        if (
          state.terminalOpen ||
          state.confirmDeleteOpen ||
          state.actionsMenuOpen ||
          Boolean(
            document.querySelector(
              '[role="menu"][data-state="open"], [role="listbox"][data-state="open"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
            ),
          )
        ) {
          return;
        }
        e.preventDefault();
        state.onClose();
        return;
      }
      if (!state.onSelectNode || state.navLength < 2 || state.terminalOpen) return;
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          Boolean(target.closest(interactiveRoleSelector)))
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && state.prevNodeId) {
        e.preventDefault();
        state.onSelectNode(state.prevNodeId);
      } else if (e.key === "ArrowRight" && state.nextNodeId) {
        e.preventDefault();
        state.onSelectNode(state.nextNodeId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentNodeId]);

  useEffect(() => {
    setPinnedHistoryIdx(null);
    setHoverHistoryIdx(null);
    if (!node) {
      setMetricHistory([]);
      setLoadingCharts(false);
      return;
    }
    const controller = new AbortController();
    setLoadingCharts(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - hours * 3600;

    fetchNodeMetrics(node.id, fromTS, toTS, undefined, controller.signal)
      .then((pts) => {
        if (!controller.signal.aborted) setMetricHistory(pts ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMetricHistory([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCharts(false);
      });

    return () => {
      controller.abort();
    };
  }, [node?.id, hours]);

  useEffect(() => {
    loadedProbesKeyRef.current = null;
    setProbeSeries([]);
    setLoadingProbes(false);
  }, [node?.id, hours]);

  useEffect(() => {
    if (!node || tab !== "probes") {
      setLoadingProbes(false);
      return;
    }
    const probesKey = `${node.id}:${hours}`;
    if (loadedProbesKeyRef.current === probesKey) {
      setLoadingProbes(false);
      return;
    }
    const controller = new AbortController();
    setLoadingProbes(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - hours * 3600;

    fetchNodeProbes(node.id, fromTS, toTS, controller.signal)
      .then((series) => {
        if (!controller.signal.aborted) {
          loadedProbesKeyRef.current = probesKey;
          setProbeSeries(series ?? []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setProbeSeries([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingProbes(false);
      });

    return () => {
      controller.abort();
    };
  }, [node?.id, hours, tab]);

  useEffect(() => {
    loadedTimelineKeyRef.current = null;
    setRemoteTimeline(null);
  }, [node?.id, readOnly]);

  useEffect(() => {
    if (!node || readOnly || tab !== "timeline") {
      return;
    }
    const timelineKey = node.id;
    if (loadedTimelineKeyRef.current === timelineKey) {
      return;
    }
    const controller = new AbortController();

    fetchNodeTimeline(node.id, 50, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          loadedTimelineKeyRef.current = timelineKey;
          setRemoteTimeline(items ?? []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setRemoteTimeline(null);
      });

    return () => {
      controller.abort();
    };
  }, [node?.id, readOnly, tab]);

  const sortedHistory = useMemo(() => {
    if (metricHistory.length === 0) return [];
    const byTs = new Map<number, MetricPoint>();
    for (const pt of metricHistory) {
      const t = pt.ts > 1_000_000_000_000 ? Math.floor(pt.ts / 1000) : Math.floor(pt.ts);
      byTs.set(t, pt);
    }
    return Array.from(byTs.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, pt]) => pt);
  }, [metricHistory]);

  const realtimeChartSeries = useMemo<ChartSeries[]>(
    () => [
      {
        id: "preview-cpu",
        label: "CPU",
        color: "var(--metric-cpu)",
        points: metricHistory.map((p) => ({ ts: p.ts, value: p.cpu })),
      },
      {
        id: "preview-ram",
        label: "内存",
        color: "var(--metric-ram)",
        points: metricHistory.map((p) => ({
          ts: p.ts,
          value: p.ram_pct,
        })),
      },
    ],
    [metricHistory],
  );

  const historyChartSeries = useMemo<ChartSeries[]>(() => {
    if (loadMetric === "net") {
      return [
        {
          id: "in",
          label: "下行",
          color: "var(--metric-net-in)",
          points: sortedHistory.map((p) => ({
            ts: p.ts,
            value: p.net_in_bps,
          })),
        },
        {
          id: "out",
          label: "上行",
          color: "var(--metric-net-out)",
          dashed: true,
          points: sortedHistory.map((p) => ({
            ts: p.ts,
            value: p.net_out_bps,
          })),
        },
      ];
    }
    if (loadMetric === "conns") {
      return [
        {
          id: "tcp",
          label: "TCP 连接",
          color: "var(--metric-conns)",
          points: sortedHistory.map((p) => ({
            ts: p.ts,
            value: p.tcp_conns ?? 0,
          })),
        },
        {
          id: "udp",
          label: "UDP 连接",
          color: "var(--metric-ram)",
          dashed: true,
          points: sortedHistory.map((p) => ({
            ts: p.ts,
            value: p.udp_conns ?? 0,
          })),
        },
      ];
    }
    return [
      {
        id: loadMetric,
        label: loadMetric === "cpu" ? "CPU" : loadMetric === "ram" ? "内存" : "磁盘",
        color:
          loadMetric === "ram"
            ? "var(--metric-ram)"
            : loadMetric === "disk"
              ? "var(--metric-disk)"
              : "var(--metric-cpu)",
        points: sortedHistory.map((p) => ({
          ts: p.ts,
          value:
            loadMetric === "cpu" ? p.cpu : loadMetric === "ram" ? p.ram_pct : p.disk_pct,
        })),
      },
    ];
  }, [sortedHistory, loadMetric]);

  const probeChartSeries = useMemo<ChartSeries[]>(
    () =>
      probeSeries.map((ps, idx) => ({
        id: ps.task_id,
        label: ps.name,
        color: PROBE_SERIES_COLORS[idx % PROBE_SERIES_COLORS.length],
        points: ps.points.map((pt) => ({
          ts: pt.ts,
          value: pt.latency_ms < 0 ? null : pt.latency_ms,
        })),
      })),
    [probeSeries],
  );

  const maxHistoryIdx = Math.max(0, sortedHistory.length - 1);
  const clampedPinnedHistoryIdx =
    pinnedHistoryIdx !== null ? Math.min(pinnedHistoryIdx, maxHistoryIdx) : null;
  const clampedHoverHistoryIdx =
    hoverHistoryIdx !== null ? Math.min(hoverHistoryIdx, maxHistoryIdx) : null;
  const effectiveHistoryIdx =
    clampedHoverHistoryIdx ?? clampedPinnedHistoryIdx ?? maxHistoryIdx;
  const activeHistoryPoint = sortedHistory[effectiveHistoryIdx] ?? null;

  const matchedProbes = useMemo(
    () =>
      currentNodeId
        ? probes.filter((p) =>
            matchesSelector({ group: currentNodeGroup, tags: currentNodeTags }, p.selector),
          )
        : [],
    [currentNodeId, currentNodeGroup, currentNodeTags, probes],
  );
  const matchedRules = useMemo(
    () =>
      currentNodeId
        ? rules.filter((r) =>
            matchesSelector({ group: currentNodeGroup, tags: currentNodeTags }, r.selector),
          )
        : [],
    [currentNodeId, currentNodeGroup, currentNodeTags, rules],
  );

  const timeline = useMemo<TimelineItem[]>(() => {
    if (!currentNodeId) return [];
    if (remoteTimeline !== null) return remoteTimeline;
    const nodeEvents: TimelineItem[] = events
      .filter((e) => e.node_id === currentNodeId)
      .map((e) => ({
        id: e.id,
        kind: "alert",
        title: e.rule_name,
        detail: e.message,
        severity: e.status === "firing" ? "danger" : "ok",
        ts: e.status === "resolved" && e.resolved_at ? e.resolved_at : e.started_at,
      }));
    const nodeAudits: TimelineItem[] = audits
      .filter((a) => a.target_id === currentNodeId || a.summary.includes(currentNodeName))
      .map((a) => ({
        id: `audit-${a.id}`,
        kind: "audit",
        title: `操作审计 · ${a.action}`,
        detail: `${a.actor}: ${a.summary}`,
        severity: "info",
        ts: a.created_at,
      }));
    return [...nodeEvents, ...nodeAudits].sort((a, b) => b.ts - a.ts);
  }, [currentNodeId, currentNodeName, remoteTimeline, events, audits]);

  const ramPct =
    node && node.mem_total > 0 ? (node.live.ram_used / node.mem_total) * 100 : 0;
  const diskPct =
    node && node.disk_total > 0 ? (node.live.disk_used / node.disk_total) * 100 : 0;
  const isMuted = node
    ? node.status === "muted" || node.muted_until > Math.floor(Date.now() / 1000)
    : false;
  const displayIp = node
    ? maskIp
      ? node.ipv4
        ? node.ipv4.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)/, "$1.xx.xx.$4")
        : "--"
      : node.ipv4 || "--"
    : "--";

  const renderHeaderActions = (currentNode: NodeItem) => (
    <div className="flex shrink-0 items-center gap-1.5">
      {!readOnly && (currentNode.status === "online" || currentNode.status === "muted") && (
        <Button
          type="button"
          size="xs"
          variant="default"
          onClick={() => setTerminalOpen(true)}
          className="h-7 gap-1 rounded-full bg-primary px-2.5 text-xs text-on-primary hover:bg-primary-hover"
          title="打开受控 WebSSH 远程终端（需 Agent 启用 -allow-pty）"
        >
          <Terminal className="size-3.5" />
          <span>终端</span>
        </Button>
      )}
      {!readOnly && (
        <BellToggle
          size="sm"
          pressed={isMuted}
          onChange={() => onToggleMute(currentNode.id)}
          offLabel="静默"
          onLabel="已静默"
          label={isMuted ? "取消维护静默" : "维护静默 2 小时"}
        />
      )}
      {!readOnly && (
        <DropdownMenu open={actionsMenuOpen} onOpenChange={setActionsMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="h-7 gap-1 rounded-full px-2 text-xs"
              title="更多节点操作"
            >
              <MoreHorizontal className="size-3.5" />
              <span className="sr-only sm:not-sr-only">操作</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 text-xs">
            {onEditNode && (
              <DropdownMenuItem onClick={() => onEditNode(currentNode.id)}>
                <Pencil className="size-3.5 text-primary" />
                <span>编辑配置</span>
              </DropdownMenuItem>
            )}
            {(currentNode.status === "online" || currentNode.status === "muted") && (
              <DropdownMenuItem
                disabled={upgradingAgent}
                onClick={() => void handleQuickUpgrade()}
              >
                <ArrowUpCircle className={`size-3.5 text-primary ${upgradingAgent ? "animate-spin" : ""}`} />
                <span>{upgradingAgent ? "升级下发中..." : "升级 Agent"}</span>
              </DropdownMenuItem>
            )}
            {onDeleteNode && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setConfirmDeleteOpen(true)}
                  className="text-error focus:text-error"
                >
                  <Trash2 className="size-3.5" />
                  <span>移除节点</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {!readOnly && onToggleDocked && (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          onClick={onToggleDocked}
          className="hidden size-7 rounded-full text-muted-foreground hover:text-foreground xl:inline-flex"
          title={isDockedMode ? "切换为浮层抽屉" : "停靠为右侧分栏（可边浏览列表边看详情）"}
          aria-label={isDockedMode ? "切换为浮层抽屉" : "停靠为右侧分栏"}
        >
          {isDockedMode ? <PanelRightClose className="size-3.5" /> : <PanelRight className="size-3.5" />}
        </Button>
      )}
      {isDockedMode && (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          onClick={onClose}
          className="size-7 rounded-full text-muted-foreground hover:text-foreground"
          title="关闭详情分栏"
          aria-label="关闭详情分栏"
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );

  const body = node ? (() => {
    const currentNode = node;
    return (
    <>
      {/* 头部资产概要 */}
      {isDockedMode ? (
        <div className="shrink-0 border-b border-border bg-background px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {onSelectNode && nodes.length > 1 && prevNode && nextNode && (
                  <div className="inline-flex items-center rounded-md border border-border bg-surface p-0.5">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title={`上一节点: ${prevNode.name} (Alt+←)`}
                      aria-label={`上一节点: ${prevNode.name}`}
                      onClick={() => onSelectNode(prevNode.id)}
                    >
                      <ChevronLeft className="size-3" />
                    </Button>
                    <span className="px-1 font-mono-num text-[10px] text-muted-foreground">
                      {nodeIndex + 1}/{nodes.length}
                    </span>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title={`下一节点: ${nextNode.name} (Alt+→)`}
                      aria-label={`下一节点: ${nextNode.name}`}
                      onClick={() => onSelectNode(nextNode.id)}
                    >
                      <ChevronRight className="size-3" />
                    </Button>
                  </div>
                )}
                <Badge variant="outline" className="gap-1 rounded bg-surface px-1.5 py-0 font-mono-num text-[11px]">
                  <RegionFlag region={currentNode.region} size="xs" />
                  <span>{currentNode.region || "默认区"}</span>
                </Badge>
                <h2 className="truncate text-base font-bold tracking-tight text-foreground">
                  {currentNode.name}
                </h2>
                <Badge
                  variant="secondary"
                  className={`rounded-full px-2 py-0 text-[11px] font-medium ${
                    isMuted
                      ? "bg-surface-dim text-text-secondary"
                      : currentNode.status === "online"
                        ? "bg-success/10 text-success"
                        : currentNode.status === "grace"
                          ? "bg-warning/10 text-warning"
                          : "bg-error/10 text-error"
                  }`}
                >
                  <span
                    className={`mr-1 size-1.5 rounded-full bg-current ${
                      !isMuted && currentNode.status === "online" ? "beacon-live-dot" : ""
                    }`}
                  />
                  {isMuted
                    ? "已静默"
                    : currentNode.status === "online"
                      ? "在线"
                      : currentNode.status === "grace"
                        ? "宽限期"
                        : "离线"}
                </Badge>
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-1.5 font-mono-num text-[11px] text-text-secondary">
                <OsIcon os={currentNode.os} size="xs" />
                <span>
                  {currentNode.os} · {currentNode.arch} · {currentNode.cpu_cores}核
                  {formatBandwidth(currentNode.bandwidth_mbps) ? ` · ${formatBandwidth(currentNode.bandwidth_mbps)}` : ""}
                  {" · "}{currentNode.group}
                </span>
                <AgentVersionBadge
                  agentVersion={currentNode.agent_version}
                  serverVersion={serverVersion}
                  compact
                />
              </p>
            </div>
            {renderHeaderActions(currentNode)}
          </div>
        </div>
      ) : (
        <SheetHeader
          className={`shrink-0 border-b border-border px-4 pt-3.5 pb-3 pr-11 sm:px-5 sm:pt-4 sm:pb-3.5 sm:pr-12 ${
            spatial ? "bg-white/[0.03]" : "bg-background"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {onSelectNode && nodes.length > 1 && prevNode && nextNode && (
                  <div className="inline-flex items-center rounded-md border border-border bg-surface p-0.5">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title={`上一节点: ${prevNode.name} (Alt+←)`}
                      aria-label={`上一节点: ${prevNode.name}`}
                      onClick={() => onSelectNode(prevNode.id)}
                      className="size-6"
                    >
                      <ChevronLeft className="size-3.5" />
                    </Button>
                    <span className="px-1 font-mono-num text-[11px] text-muted-foreground">
                      {nodeIndex + 1}/{nodes.length}
                    </span>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title={`下一节点: ${nextNode.name} (Alt+→)`}
                      aria-label={`下一节点: ${nextNode.name}`}
                      onClick={() => onSelectNode(nextNode.id)}
                      className="size-6"
                    >
                      <ChevronRight className="size-3.5" />
                    </Button>
                  </div>
                )}
                <Badge variant="outline" className="gap-1.5 rounded bg-surface font-mono-num">
                  <RegionFlag region={currentNode.region} size="xs" />
                  <span>{currentNode.region || "默认区"}</span>
                </Badge>
                <SheetTitle className="truncate text-lg font-bold tracking-tight">
                  {currentNode.name}
                </SheetTitle>
                <Badge
                  variant="secondary"
                  className={`rounded-full font-medium ${
                    isMuted
                      ? "bg-surface-dim text-text-secondary"
                      : currentNode.status === "online"
                        ? "bg-success/10 text-success"
                        : currentNode.status === "grace"
                          ? "bg-warning/10 text-warning"
                          : "bg-error/10 text-error"
                  }`}
                >
                  <span
                    className={`mr-1.5 size-1.5 rounded-full bg-current ${
                      !isMuted && currentNode.status === "online" ? "beacon-live-dot" : ""
                    }`}
                  />
                  {isMuted
                    ? "已静默"
                    : currentNode.status === "online"
                      ? "在线"
                      : currentNode.status === "grace"
                        ? "宽限期"
                        : "离线"}
                </Badge>
                {!readOnly && (
                  <Badge
                    variant="outline"
                    className="rounded-full bg-surface font-mono-num text-text-secondary"
                  >
                    <BadgeCheck className="mr-1 size-3.5 text-primary" />
                    配置 v{currentNode.synced_version}/v{currentNode.config_version}
                  </Badge>
                )}
                {!readOnly && (
                  <AgentVersionBadge
                    agentVersion={currentNode.agent_version}
                    serverVersion={serverVersion}
                  />
                )}
              </div>
              <SheetDescription className="mt-1 flex flex-wrap items-center gap-1.5 font-mono-num text-xs text-text-secondary">
                <OsIcon os={currentNode.os} size="xs" />
                <span>
                  {currentNode.os} · {currentNode.arch} · {currentNode.cpu_cores}核
                  {formatBandwidth(currentNode.bandwidth_mbps) ? ` · ${formatBandwidth(currentNode.bandwidth_mbps)}` : ""}
                  {" · 分组 "}{currentNode.group}
                  {currentNode.isp ? ` · ${currentNode.isp}` : ""}
                  {currentNode.asn ? ` (${currentNode.asn})` : ""} ·{" "}
                </span>
                {currentNode.tags.map((t) => (
                  <span key={t} className="mr-1.5 text-primary">
                    #{t}
                  </span>
                ))}
              </SheetDescription>
            </div>
            {renderHeaderActions(currentNode)}
          </div>
        </SheetHeader>
      )}

            {/* 对象中心聚合 Tabs */}
            <Tabs
              value={tab}
              onValueChange={(v) => setTab(v as DetailTab)}
              className="flex min-h-0 flex-1 flex-col gap-0"
            >
              <div
                className={`relative shrink-0 overflow-x-auto no-scrollbar border-b border-border ${
                  docked ? "px-4" : "px-2 sm:px-6"
                } ${spatial ? "bg-white/[0.02]" : "bg-surface/60"}`}
              >
                <TabsList
                  variant="line"
                  className={`h-auto w-full min-w-0 justify-between bg-transparent p-0 sm:w-max sm:min-w-full sm:justify-start ${
                    docked ? "gap-3" : "gap-1 sm:gap-5"
                  }`}
                >
                  <TabsTrigger value="realtime" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                    <span className={docked ? "inline" : "sm:hidden"}>实时</span>
                    {!docked && <span className="hidden sm:inline">实时与账本</span>}
                  </TabsTrigger>
                  <TabsTrigger value="history" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                    <span className={docked ? "inline" : "sm:hidden"}>负载</span>
                    {!docked && <span className="hidden sm:inline">历史负载</span>}
                  </TabsTrigger>
                  <TabsTrigger value="probes" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                    <span className={docked ? "inline" : "sm:hidden"}>{`探测(${matchedProbes.length})`}</span>
                    {!docked && <span className="hidden sm:inline">{`延迟探测 (${matchedProbes.length})`}</span>}
                  </TabsTrigger>
                  {!readOnly && (
                    <TabsTrigger value="diag" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                      <span className={docked ? "inline" : "sm:hidden"}>诊断</span>
                      {!docked && <span className="hidden sm:inline">诊断与运维</span>}
                    </TabsTrigger>
                  )}
                  {!readOnly && (
                    <TabsTrigger value="policies" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                      <span className={docked ? "inline" : "sm:hidden"}>{`策略(${matchedRules.length})`}</span>
                      {!docked && <span className="hidden sm:inline">{`命中策略 (${matchedRules.length})`}</span>}
                    </TabsTrigger>
                  )}
                  {!readOnly && (
                    <TabsTrigger value="timeline" className={`shrink-0 whitespace-nowrap py-2.5 sm:py-3 ${docked ? "text-xs" : "px-1 text-[11px] sm:px-2 sm:text-sm"}`}>
                      <span className={docked ? "inline" : "sm:hidden"}>{`事件(${timeline.length})`}</span>
                      {!docked && <span className="hidden sm:inline">{`事件时间线 (${timeline.length})`}</span>}
                    </TabsTrigger>
                  )}
                </TabsList>
              </div>

              <div
                className={`flex-1 overflow-y-auto beacon-scroll p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 ${
                  spatial ? "bg-transparent" : "bg-surface/40"
                }`}
              >
                <TabsContent value="realtime" className="animate-beacon-enter mt-0 space-y-4">
                  <div className={docked ? "grid grid-cols-2 gap-3" : "grid grid-cols-2 gap-3 sm:grid-cols-4"}>
                    <Card className="py-3.5 shadow-none">
                      <CardContent className="px-3.5">
                        <div className="flex items-center justify-between text-xs text-text-secondary">
                          <span>CPU 负载</span>
                          <Cpu className="size-4 text-metric-cpu" />
                        </div>
                        <div className="mt-2 font-mono-num text-xl font-bold">
                          {node.live.cpu.toFixed(1)}%
                        </div>
                        <div className="mt-0.5 font-mono-num text-xs text-text-muted">
                          Load1: {node.live.load1.toFixed(2)}
                        </div>
                      </CardContent>
                    </Card>

                    <Card className="py-3.5 shadow-none">
                      <CardContent className="px-3.5">
                        <div className="flex items-center justify-between text-xs text-text-secondary">
                          <span>内存占用</span>
                          <MemoryStick className="size-4 text-metric-ram" />
                        </div>
                        <div className="mt-2 font-mono-num text-xl font-bold">
                          {ramPct.toFixed(1)}%
                        </div>
                        <div className="mt-0.5 font-mono-num text-xs text-text-muted">
                          {formatBytes(node.live.ram_used)} / {formatBytes(node.mem_total)}
                        </div>
                      </CardContent>
                    </Card>

                    <Card className="py-3.5 shadow-none">
                      <CardContent className="px-3.5">
                        <div className="flex items-center justify-between text-xs text-text-secondary">
                          <span>磁盘占用</span>
                          <HardDrive className="size-4 text-metric-disk" />
                        </div>
                        <div className="mt-2 font-mono-num text-xl font-bold">
                          {diskPct.toFixed(1)}%
                        </div>
                        <div className="mt-0.5 font-mono-num text-xs text-text-muted">
                          {formatBytes(node.live.disk_used)} / {formatBytes(node.disk_total)}
                        </div>
                      </CardContent>
                    </Card>

                    <Card className="py-3.5 shadow-none">
                      <CardContent className="px-3.5">
                        <div className="flex items-center justify-between text-xs text-text-secondary">
                          <span>运行时长</span>
                          <Clock className="size-4 text-success" />
                        </div>
                        <div className="mt-2 font-mono-num text-xl font-bold">
                          {formatUptime(node.live.uptime)}
                        </div>
                        <div className="mt-0.5 font-mono-num text-xs text-text-muted">
                          {displayIp}
                        </div>
                      </CardContent>
                    </Card>
                  </div>

                  <Card className="py-4 shadow-none">
                    <CardContent className="space-y-3 px-4">
                      <h3 className="text-sm font-bold">资源构成</h3>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <ContextMeter
                          title="内存"
                          limit={Math.max(1, node.mem_total)}
                          items={[
                            { label: "已用", tokens: node.live.ram_used, color: "var(--metric-ram)" },
                          ]}
                          formatValue={(v) => formatBytes(v)}
                          style={{ width: "100%" }}
                          radius={14}
                        />
                        <ContextMeter
                          title="磁盘"
                          limit={Math.max(1, node.disk_total)}
                          items={[
                            { label: "已用", tokens: node.live.disk_used, color: "var(--metric-disk)" },
                          ]}
                          formatValue={(v) => formatBytes(v)}
                          style={{ width: "100%" }}
                          radius={14}
                        />
                        <ContextMeter
                          title="本月流量"
                          unlimited={node.traffic_limit <= 0}
                          used={node.quota_used}
                          limit={Math.max(
                            1,
                            node.traffic_limit > 0
                              ? node.traffic_limit
                              : (node.period_in ?? 0) + (node.period_out ?? 0),
                          )}
                          items={[
                            { label: "下行", tokens: node.period_in ?? 0, color: "var(--metric-net-in)" },
                            { label: "上行", tokens: node.period_out ?? 0, color: "var(--metric-net-out)" },
                          ]}
                          formatValue={(v) => formatBytes(v)}
                          style={{ width: "100%" }}
                          radius={14}
                        />
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="py-4 shadow-none">
                    <CardContent className="space-y-3 px-4">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Network className="size-4 text-metric-traffic" />
                          <h3 className="text-sm font-bold">月度流量账本</h3>
                        </div>
                        <span className="text-xs text-text-muted">
                          {formatBandwidth(node.bandwidth_mbps) ? `${formatBandwidth(node.bandwidth_mbps)} 带宽` : ""}
                          {(() => {
                            const bwPct = node.status !== "offline" ? computeBandwidthPct(node.live.net_in_bps, node.live.net_out_bps, node.bandwidth_mbps) : null;
                            return bwPct !== null ? ` (当前 ${bwPct}%)` : "";
                          })()}
                          {formatBandwidth(node.bandwidth_mbps) ? " · " : ""}
                          每月 {node.traffic_reset_day} 日重置 ·{" "}
                          {trafficTypeLabel(node.traffic_limit_type)}聚合
                        </span>
                      </div>
                      <Progress
                        value={node.traffic_limit > 0 ? Math.min(100, node.quota_pct) : undefined}
                        variant="traffic"
                        aria-label={`${node.name} 月度流量配额`}
                        aria-valuetext={
                          node.traffic_limit > 0
                            ? undefined
                            : `已用 ${formatBytes(node.quota_used)}，无限制`
                        }
                        className="h-2 bg-surface-container"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-xs">
                        <div>
                          已用{" "}
                          <span className="font-bold text-metric-traffic">
                            {formatBytes(node.quota_used)}
                          </span>{" "}
                          <span className="text-text-secondary">
                            /{" "}
                            {node.traffic_limit > 0
                              ? formatBytes(node.traffic_limit)
                              : "无限制"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                          <span className="text-text-secondary">
                            累计 ↑{formatBytes(node.period_out ?? 0)} ↓
                            {formatBytes(node.period_in ?? 0)}
                          </span>
                          <span className="text-metric-net-out">
                            ↑ {formatBytes(node.live.net_out_bps, true)}
                          </span>
                          <span className="text-metric-net-in">
                            ↓ {formatBytes(node.live.net_in_bps, true)}
                          </span>
                        </div>
                      </div>
                      {node.traffic_limit > 0 && (() => {
                        const fc = computeTrafficForecast(
                          node.quota_used,
                          node.traffic_limit,
                          node.traffic_reset_day || 1,
                        );
                        return (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface px-3 py-1.5 font-mono-num text-xs">
                            <span className="text-text-secondary">
                              日均消耗 {formatBytes(fc.dailyAvgBytes)}/天 · 周期预计 {fc.projectedPct}%
                            </span>
                            {fc.daysUntilExhausted === 0 ? (
                              <span className="font-semibold text-error">当月配额已用尽</span>
                            ) : fc.willExceed && fc.daysUntilExhausted > 0 ? (
                              <span className="font-semibold text-warning">
                                预计约 {fc.daysUntilExhausted} 天后耗尽
                              </span>
                            ) : (
                              <span className="text-success">
                                周期剩余 {fc.daysRemaining} 天 · 配额充足
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </CardContent>
                  </Card>

                  {(node.provider ||
                    (node.price && node.price > 0) ||
                    (node.expired_at && node.expired_at > 0) ||
                    node.auto_renew ||
                    node.remark) && (() => {
                    const exp = formatExpiry(node.expired_at);
                    const priceText = formatPrice(node.price, node.currency, node.billing_cycle);
                    return (
                      <Card className="py-4 shadow-none">
                        <CardContent className="space-y-2.5 px-4">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Coins className="size-4 text-primary" />
                              <h3 className="text-sm font-bold">资产账单与到期信息</h3>
                            </div>
                            {node.auto_renew && (
                              <Badge
                                variant="secondary"
                                className="rounded-full bg-success/10 text-xs text-success"
                              >
                                自动续费已开启
                              </Badge>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                            {node.provider && (
                              <div>
                                <div className="text-text-muted">服务商</div>
                                <div className="mt-0.5 font-medium">{node.provider}</div>
                              </div>
                            )}
                            {priceText && (
                              <div>
                                <div className="text-text-muted">费用周期</div>
                                <div className="mt-0.5 font-mono-num font-semibold text-primary">
                                  {priceText}
                                </div>
                              </div>
                            )}
                            {exp.dateStr && (
                              <div>
                                <div className="text-text-muted">到期时间</div>
                                <div
                                  className={`mt-0.5 font-mono-num font-medium ${
                                    exp.urgent ? "text-warning" : ""
                                  }`}
                                >
                                  {exp.dateStr} ({exp.label})
                                </div>
                              </div>
                            )}
                          </div>
                          {node.remark && (
                            <div className="rounded border border-border-subtle bg-surface px-3 py-2 text-xs text-text-secondary">
                              备注：{node.remark}
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })()}

                  <NodeConnsCard
                    stats={node.live.net_conns}
                    tcpTotal={node.live.tcp_conns}
                    udpTotal={node.live.udp_conns}
                    canInspect={!readOnly && (node.status === "online" || node.status === "muted")}
                    onInspect={() => {
                      setDiagInitialKind("conns");
                      setTab("diag");
                    }}
                  />
                  <NodeGpuCard gpus={node.live.gpus} />
                  <NodeServicesCard ext={node.live.ext} />
                  {node.live.ext && Object.keys(node.live.ext).length > 0 && (
                    <Disclosure
                      open={extMetricsOpen}
                      onOpenChange={setExtMetricsOpen}
                      transition={{ duration: 0.2, ease: "easeInOut" }}
                      className="rounded-xl border border-border bg-card"
                    >
                      <DisclosureTrigger>
                        <button
                          type="button"
                          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-foreground transition-colors hover:bg-surface/60"
                        >
                          <span>扩展采集指标 ({Object.keys(node.live.ext).length})</span>
                          <ChevronDown
                            className={`size-4 text-muted-foreground transition-transform duration-200 ${
                              extMetricsOpen ? "rotate-180" : ""
                            }`}
                          />
                        </button>
                      </DisclosureTrigger>
                      <DisclosureContent className="px-3 pb-3">
                        <NodeExtMetricsCard ext={node.live.ext} />
                      </DisclosureContent>
                    </Disclosure>
                  )}

                  <Card className="py-4 shadow-none">
                    <CardContent className="space-y-3 px-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold">CPU 与内存遥测趋势</h3>
                          <div className="mt-1 flex items-center gap-4 text-xs text-text-secondary">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="size-2 rounded-full bg-metric-cpu" />
                              CPU 使用率 (%)
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <span className="size-2 rounded-full bg-metric-ram" />
                              内存占用 (%)
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {loadingCharts && (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Loader2 className="size-3 animate-spin" />
                              <span>加载中</span>
                            </span>
                          )}
                          <div className="inline-flex items-center rounded border border-border bg-surface p-0.5">
                            {([1, 4, 24] as const).map((h) => (
                              <Button
                                key={h}
                                type="button"
                                size="xs"
                                aria-pressed={hours === h}
                                variant={hours === h ? "outline" : "ghost"}
                                onClick={() => setHours(h)}
                                className={`font-mono-num ${
                                  hours === h ? "bg-card text-primary shadow-2xs" : ""
                                }`}
                              >
                                {h}h
                              </Button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <AreaChart
                        height={190}
                        maxY={100}
                        ariaLabel={`${node.name} CPU 与内存趋势图`}
                        syncKey={`node-detail-${node.id}`}
                        series={realtimeChartSeries}
                      />
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="history" className="animate-beacon-enter mt-0">
                  <Card className="py-4 shadow-none">
                    <CardContent className="space-y-4 px-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex rounded border border-border bg-surface p-0.5">
                          {(
                            [
                              ["cpu", "CPU", Cpu],
                              ["ram", "内存", MemoryStick],
                              ["disk", "磁盘", HardDrive],
                              ["net", "网络", ArrowUpDown],
                              ["conns", "连接数", Cable],
                            ] as const
                          ).map(([k, lbl, MetricIcon]) => (
                            <Button
                              key={k}
                              type="button"
                              size="xs"
                              aria-pressed={loadMetric === k}
                              variant={loadMetric === k ? "outline" : "ghost"}
                              onClick={() => setLoadMetric(k)}
                              className={`gap-1 ${
                                loadMetric === k ? "bg-card text-primary shadow-2xs" : ""
                              }`}
                            >
                              <MetricIcon className="size-3" />
                              <span>{lbl}</span>
                            </Button>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          {loadingCharts && (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Loader2 className="size-3 animate-spin" />
                              <span>加载中</span>
                            </span>
                          )}
                          <div className="inline-flex rounded border border-border bg-surface p-0.5">
                            {([1, 4, 24] as const).map((h) => (
                              <Button
                                key={h}
                                type="button"
                                size="xs"
                                aria-pressed={hours === h}
                                variant={hours === h ? "outline" : "ghost"}
                                onClick={() => setHours(h)}
                                className={`font-mono-num ${
                                  hours === h ? "bg-card text-primary shadow-2xs" : ""
                                }`}
                              >
                                {h}h
                              </Button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {metricHistory.length > 0 && (() => {
                        if (loadMetric === "net") {
                          const inVals = metricHistory.map((p) => p.net_in_bps);
                          const outVals = metricHistory.map((p) => p.net_out_bps);
                          const inMax = Math.max(...inVals);
                          const inAvg = inVals.reduce((a, b) => a + b, 0) / inVals.length;
                          const outMax = Math.max(...outVals);
                          const outAvg = outVals.reduce((a, b) => a + b, 0) / outVals.length;
                          return (
                            <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs">
                              <Badge variant="secondary" className="bg-surface font-normal text-foreground">
                                下行均值 {formatBytes(inAvg, true)} · 峰值 {formatBytes(inMax, true)}
                              </Badge>
                              <Badge variant="outline" className="font-normal text-muted-foreground">
                                上行均值 {formatBytes(outAvg, true)} · 峰值 {formatBytes(outMax, true)}
                              </Badge>
                            </div>
                          );
                        }
                        if (loadMetric === "conns") {
                          const tcpVals = metricHistory.map((p) => p.tcp_conns ?? 0);
                          const udpVals = metricHistory.map((p) => p.udp_conns ?? 0);
                          const tcpMax = Math.max(...tcpVals);
                          const tcpAvg = Math.round(tcpVals.reduce((a, b) => a + b, 0) / tcpVals.length);
                          const udpMax = Math.max(...udpVals);
                          const udpAvg = Math.round(udpVals.reduce((a, b) => a + b, 0) / udpVals.length);
                          return (
                            <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs">
                              <Badge variant="secondary" className="bg-surface font-normal text-foreground">
                                TCP 均值 {tcpAvg} · 峰值 {tcpMax}
                              </Badge>
                              <Badge variant="outline" className="font-normal text-muted-foreground">
                                UDP 均值 {udpAvg} · 峰值 {udpMax}
                              </Badge>
                            </div>
                          );
                        }
                        const vals = metricHistory.map((p) =>
                          loadMetric === "cpu" ? p.cpu : loadMetric === "ram" ? p.ram_pct : p.disk_pct,
                        );
                        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
                        const max = Math.max(...vals);
                        return (
                          <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs">
                            <Badge variant="secondary" className="bg-surface font-normal text-foreground">
                              区间均值 {avg.toFixed(1)}%
                            </Badge>
                            <Badge variant="outline" className="font-normal text-muted-foreground">
                              区间峰值 {max.toFixed(1)}%
                            </Badge>
                          </div>
                        );
                      })()}

                      <AreaChart
                        height={260}
                        ariaLabel={`${node.name} 历史监控趋势图`}
                        syncKey={`node-detail-${node.id}`}
                        activeIndex={clampedHoverHistoryIdx ?? clampedPinnedHistoryIdx}
                        onActiveIndexChange={setHoverHistoryIdx}
                        onPinIndex={setPinnedHistoryIdx}
                        maxY={loadMetric === "net" || loadMetric === "conns" ? undefined : 100}
                        formatValue={
                          loadMetric === "net"
                            ? formatNetValue
                            : loadMetric === "conns"
                              ? formatConnsValue
                              : undefined
                        }
                        series={historyChartSeries}
                      />

                      {activeHistoryPoint && sortedHistory.length > 0 && (() => {
                        const isHovering = clampedHoverHistoryIdx !== null;
                        const isPinned = !isHovering && clampedPinnedHistoryIdx !== null;
                        const cpuPct = Math.min(100, Math.max(0, activeHistoryPoint.cpu));
                        const ramPctAt = Math.min(100, Math.max(0, activeHistoryPoint.ram_pct));
                        const diskPctAt = Math.min(100, Math.max(0, activeHistoryPoint.disk_pct));
                        const inBps = Math.max(0, activeHistoryPoint.net_in_bps);
                        const outBps = Math.max(0, activeHistoryPoint.net_out_bps);
                        const totalBps = inBps + outBps;
                        const inShare = totalBps > 0 ? (inBps / totalBps) * 100 : 0;
                        const outShare = totalBps > 0 ? 100 - inShare : 0;
                        const bwPctAt = computeBandwidthPct(inBps, outBps, node.bandwidth_mbps);
                        const tcpAt = Math.max(0, activeHistoryPoint.tcp_conns ?? 0);
                        const udpAt = Math.max(0, activeHistoryPoint.udp_conns ?? 0);
                        const totalConns = tcpAt + udpAt;
                        const tcpShare = totalConns > 0 ? (tcpAt / totalConns) * 100 : 0;
                        const udpShare = totalConns > 0 ? 100 - tcpShare : 0;

                        const primaryPct =
                          loadMetric === "cpu"
                            ? cpuPct
                            : loadMetric === "ram"
                              ? ramPctAt
                              : diskPctAt;
                        const primaryFreePct = Math.max(0, 100 - primaryPct);
                        const primaryColor =
                          loadMetric === "ram"
                            ? "var(--metric-ram)"
                            : loadMetric === "disk"
                              ? "var(--metric-disk)"
                              : "var(--metric-cpu)";
                        const primaryLabel =
                          loadMetric === "cpu"
                            ? "CPU 占用"
                            : loadMetric === "ram"
                              ? "内存占用"
                              : "磁盘占用";
                        const historyMetricSummary =
                          loadMetric === "net"
                            ? `下行 ${formatBytes(inBps, true)} (${inShare.toFixed(1)}%)，上行 ${formatBytes(outBps, true)} (${outShare.toFixed(1)}%)`
                            : loadMetric === "conns"
                              ? `TCP ${tcpAt} (${tcpShare.toFixed(1)}%)，UDP ${udpAt} (${udpShare.toFixed(1)}%)，总连接 ${totalConns}`
                              : `${primaryLabel} ${primaryPct.toFixed(1)}%`;
                        const historySliderValueText = `${formatDateTime(activeHistoryPoint.ts)}，${historyMetricSummary}（${effectiveHistoryIdx + 1}/${sortedHistory.length}）`;

                        return (
                          <div className="space-y-3 rounded-xl border border-border-subtle bg-surface/65 p-3.5">
                            {/* 时刻标题与重置 */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                  variant="secondary"
                                  className={`rounded-full px-2 py-0 text-[11px] font-medium ${
                                    isHovering
                                      ? "bg-primary/15 text-primary"
                                      : isPinned
                                        ? "bg-warning/15 text-warning"
                                        : "bg-surface-dim text-text-secondary"
                                  }`}
                                >
                                  {isHovering ? "悬停预览" : isPinned ? "已锁定时刻" : "最新采样"}
                                </Badge>
                                <span className="font-mono-num text-xs font-semibold text-foreground">
                                  {formatDateTime(activeHistoryPoint.ts)}
                                </span>
                                <span className="font-mono-num text-[11px] text-text-muted">
                                  {effectiveHistoryIdx + 1} / {sortedHistory.length}
                                </span>
                              </div>
                              {clampedPinnedHistoryIdx !== null && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => {
                                    setPinnedHistoryIdx(null);
                                    setHoverHistoryIdx(null);
                                  }}
                                  className="h-6 px-2 text-[11px] text-primary hover:bg-primary/10"
                                >
                                  回到最新
                                </Button>
                              )}
                            </div>

                            {/* 时间轴滑块 */}
                            {sortedHistory.length > 1 && (
                              <div className="space-y-1">
                                <input
                                  type="range"
                                  aria-label="滑动查看历史时刻占比"
                                  aria-valuetext={historySliderValueText}
                                  min={0}
                                  max={maxHistoryIdx}
                                  value={effectiveHistoryIdx}
                                  onChange={(e) => {
                                    const nextIdx = Number(e.target.value);
                                    setHoverHistoryIdx(null);
                                    setPinnedHistoryIdx(nextIdx);
                                  }}
                                  className="h-2 w-full cursor-pointer appearance-none rounded-full bg-surface-container accent-primary"
                                />
                                <div className="flex items-center justify-between font-mono-num text-[11px] text-text-muted">
                                  <span>{formatShortTime(sortedHistory[0].ts)}</span>
                                  <span className="text-[10px]">滑动或悬停图表查看任意时刻占比 · 点击图表可锁定</span>
                                  <span>{formatShortTime(sortedHistory[maxHistoryIdx].ts)}</span>
                                </div>
                              </div>
                            )}

                            {/* 当前指标占比可视化 */}
                            {loadMetric === "net" ? (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <div className="flex items-center gap-3 text-xs">
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      <span
                                        className="size-2 rounded-full"
                                        style={{ background: "var(--metric-net-in)" }}
                                      />
                                      下行 {formatBytes(inBps, true)}
                                      <span className="font-mono-num font-bold text-metric-net-in">
                                        ({inShare.toFixed(1)}%)
                                      </span>
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      <span
                                        className="size-2 rounded-full"
                                        style={{ background: "var(--metric-net-out)" }}
                                      />
                                      上行 {formatBytes(outBps, true)}
                                      <span className="font-mono-num font-bold text-metric-net-out">
                                        ({outShare.toFixed(1)}%)
                                      </span>
                                    </span>
                                  </div>
                                  <span className="font-mono-num text-xs text-text-secondary">
                                    总吞吐 {formatBytes(totalBps, true)}
                                    {bwPctAt !== null ? ` · 带宽占比 ${bwPctAt}%` : ""}
                                  </span>
                                </div>
                                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-container">
                                  <div
                                    className="h-full transition-[width] duration-150"
                                    style={{
                                      width: `${inShare}%`,
                                      background: "var(--metric-net-in)",
                                    }}
                                  />
                                  <div
                                    className="h-full transition-[width] duration-150"
                                    style={{
                                      width: `${outShare}%`,
                                      background: "var(--metric-net-out)",
                                    }}
                                  />
                                </div>
                              </div>
                            ) : loadMetric === "conns" ? (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <div className="flex items-center gap-3 text-xs">
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      <span
                                        className="size-2 rounded-full"
                                        style={{ background: "var(--metric-conns)" }}
                                      />
                                      TCP {tcpAt}
                                      <span className="font-mono-num font-bold">
                                        ({tcpShare.toFixed(1)}%)
                                      </span>
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      <span
                                        className="size-2 rounded-full"
                                        style={{ background: "var(--metric-ram)" }}
                                      />
                                      UDP {udpAt}
                                      <span className="font-mono-num font-bold">
                                        ({udpShare.toFixed(1)}%)
                                      </span>
                                    </span>
                                  </div>
                                  <span className="font-mono-num text-xs text-text-secondary">
                                    总连接 {totalConns}
                                  </span>
                                </div>
                                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-container">
                                  <div
                                    className="h-full transition-[width] duration-150"
                                    style={{
                                      width: `${tcpShare}%`,
                                      background: "var(--metric-conns)",
                                    }}
                                  />
                                  <div
                                    className="h-full transition-[width] duration-150"
                                    style={{
                                      width: `${udpShare}%`,
                                      background: "var(--metric-ram)",
                                    }}
                                  />
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <div className="flex items-baseline gap-2">
                                    <span className="text-xs font-medium text-text-secondary">
                                      {primaryLabel}
                                    </span>
                                    <span
                                      className="font-mono-num text-lg font-bold"
                                      style={{ color: primaryColor }}
                                    >
                                      {primaryPct.toFixed(1)}%
                                    </span>
                                    <span className="font-mono-num text-xs text-text-muted">
                                      空闲 {primaryFreePct.toFixed(1)}%
                                    </span>
                                  </div>
                                  <span className="font-mono-num text-xs text-text-secondary">
                                    {loadMetric === "cpu"
                                      ? `Load1 ${activeHistoryPoint.load1.toFixed(2)}`
                                      : loadMetric === "ram" && node.mem_total > 0
                                        ? `${formatBytes((node.mem_total * ramPctAt) / 100)} / ${formatBytes(node.mem_total)}`
                                        : loadMetric === "disk" && node.disk_total > 0
                                          ? `${formatBytes((node.disk_total * diskPctAt) / 100)} / ${formatBytes(node.disk_total)}`
                                          : ""}
                                  </span>
                                </div>
                                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-container">
                                  <div
                                    className="h-full rounded-full transition-[width] duration-150"
                                    style={{
                                      width: `${primaryPct}%`,
                                      background: primaryColor,
                                    }}
                                  />
                                </div>
                              </div>
                            )}

                            {/* 该时刻三大资源占比速览 */}
                            <div className="grid grid-cols-3 gap-2 pt-0.5">
                              {(
                                [
                                  ["cpu", "CPU", cpuPct, "var(--metric-cpu)"],
                                  ["ram", "内存", ramPctAt, "var(--metric-ram)"],
                                  ["disk", "磁盘", diskPctAt, "var(--metric-disk)"],
                                ] as const
                              ).map(([k, lbl, pctVal, color]) => (
                                <button
                                  key={k}
                                  type="button"
                                  aria-pressed={loadMetric === k}
                                  onClick={() => setLoadMetric(k)}
                                  className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                                    loadMetric === k
                                      ? "border-primary/40 bg-card text-foreground shadow-2xs"
                                      : "border-border-subtle bg-card/50 text-text-secondary hover:bg-card"
                                  }`}
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className="size-2 rounded-full"
                                      style={{ background: color }}
                                    />
                                    <span>{lbl}</span>
                                  </span>
                                  <span className="font-mono-num font-semibold text-foreground">
                                    {pctVal.toFixed(1)}%
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="probes" className="animate-beacon-enter mt-0 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-text-secondary">
                      以下探测任务由标签/分组选择器自动匹配并下发至该节点
                    </div>
                    <div className="flex items-center gap-2">
                      {loadingProbes && (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Loader2 className="size-3 animate-spin" />
                          <span>加载中</span>
                        </span>
                      )}
                      <div className="inline-flex rounded border border-border bg-surface p-0.5">
                        {([1, 4, 24] as const).map((h) => (
                          <Button
                            key={h}
                            type="button"
                            size="xs"
                            aria-pressed={hours === h}
                            variant={hours === h ? "outline" : "ghost"}
                            onClick={() => setHours(h)}
                            className={`font-mono-num ${
                              hours === h ? "bg-card text-primary shadow-2xs" : ""
                            }`}
                          >
                            {h}h
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {probeSeries.map((ps, idx) => (
                      <Card key={ps.task_id} className="py-3.5 shadow-none">
                        <CardContent className="px-3.5 font-mono-num text-xs">
                          <div className="flex items-center justify-between font-sans font-semibold">
                            <span>{ps.name}</span>
                            <Badge variant="outline" className="font-mono-num text-xs uppercase">
                              {ps.kind}
                            </Badge>
                          </div>
                          <div className="mt-2 flex items-baseline justify-between">
                            <span
                              className="text-lg font-bold"
                              style={{
                                color: ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"][idx % 3],
                              }}
                            >
                              {ps.avg_ms} ms
                            </span>
                            <span
                              className={
                                ps.loss_pct >= 2 ? "text-error" : "text-text-secondary"
                              }
                            >
                              丢包 {ps.loss_pct}%
                            </span>
                          </div>
                          {typeof ps.cert_days_left === "number" && (
                            <div className="mt-1.5 flex items-center gap-1">
                              <Badge
                                variant="outline"
                                className={`px-1.5 py-0 font-mono-num text-[11px] ${
                                  ps.cert_days_left <= 14
                                    ? "border-warning/40 text-warning"
                                    : "border-success/40 text-success"
                                }`}
                              >
                                <ShieldCheck className="mr-1 size-3" />
                                SSL 剩 {ps.cert_days_left} 天
                              </Badge>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    ))}
                  </div>

                  <Card className="py-4 shadow-none">
                    <CardContent className="px-4">
                      <AreaChart
                        height={220}
                        unit=" ms"
                        ariaLabel={`${node.name} 网络探测延迟趋势图`}
                        syncKey={`node-detail-${node.id}`}
                        series={probeChartSeries}
                      />
                    </CardContent>
                  </Card>
                </TabsContent>

                {!readOnly && (
                  <TabsContent value="diag" className="animate-beacon-enter mt-0 space-y-4">
                    {tab === "diag" && (
                      <Suspense
                        fallback={
                          <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
                            <Loader2 className="mr-2 size-4 animate-spin" />
                            <span>加载诊断与运维工具...</span>
                          </div>
                        }
                      >
                        <NodeDiagPanel
                          nodeId={node.id}
                          online={node.status === "online" || node.status === "muted"}
                          initialKind={diagInitialKind}
                          onRun={(req) => runNodeDiag(node.id, req)}
                        />
                        <NodeOpsPanel
                          online={node.status === "online" || node.status === "muted"}
                          onRun={(req) => runNodeOps(node.id, req)}
                        />
                      </Suspense>
                    )}
                  </TabsContent>
                )}

                {!readOnly && (
                  <TabsContent value="policies" className="animate-beacon-enter mt-0 space-y-4">
                    <div>
                      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-text-secondary uppercase">
                        <Radar className="size-3.5 text-primary" /> 自动命中的探测任务
                      </h3>
                      <div className="space-y-2">
                        {matchedProbes.map((p) => (
                          <Card key={p.id} className="py-3 shadow-none">
                            <CardContent className="flex items-center justify-between px-4 text-xs">
                              <div>
                                <div className="font-semibold">{p.name}</div>
                                <div className="mt-0.5 font-mono-num text-text-secondary">
                                  {p.kind.toUpperCase()} · {p.target} · 每 {p.interval_sec}s
                                </div>
                              </div>
                              <Badge
                                variant="secondary"
                                className="rounded-full bg-success/10 font-mono-num text-success"
                              >
                                已下发 v{node.synced_version}
                              </Badge>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    </div>

                    <div>
                      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-text-secondary uppercase">
                        <ShieldCheck className="size-3.5 text-primary" /> 自动命中的告警规则
                      </h3>
                      <div className="space-y-2">
                        {matchedRules.map((r) => (
                          <Card key={r.id} className="py-3 shadow-none">
                            <CardContent className="flex items-center justify-between px-4 text-xs">
                              <div>
                                <div className="font-semibold">{r.name}</div>
                                <div className="mt-0.5 font-mono-num text-text-secondary">
                                  指标 {r.metric} {operatorSymbol(r.operator)} {r.threshold} · 持续{" "}
                                  {r.duration_sec}s 触发
                                </div>
                              </div>
                              <Badge variant="outline" className="text-text-secondary">
                                {r.notify_recovery ? "含恢复通知" : "仅触发"}
                              </Badge>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    </div>
                  </TabsContent>
                )}

                {!readOnly && (
                  <TabsContent value="timeline" className="animate-beacon-enter mt-0 space-y-2.5">
                    {timeline.length === 0 ? (
                      <Card className="py-6 shadow-none">
                        <CardContent className="text-center text-xs text-text-secondary">
                          暂无关联事件或操作审计记录
                        </CardContent>
                      </Card>
                    ) : (
                      timeline.map((item) => (
                        <Card key={item.id} className="py-3 shadow-none">
                          <CardContent className="flex gap-3 px-4 text-xs">
                            <span
                              className={`mt-1 size-2 shrink-0 rounded-full ${
                                item.severity === "danger"
                                  ? "bg-error"
                                  : item.severity === "ok"
                                    ? "bg-success"
                                    : "bg-primary"
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold">{item.title}</span>
                                <span className="shrink-0 font-mono-num text-xs text-text-muted">
                                  {formatDateTime(item.ts)}
                                </span>
                              </div>
                              <p className="mt-1 text-text-secondary">{item.detail}</p>
                            </div>
                          </CardContent>
                        </Card>
                      ))
                    )}
                  </TabsContent>
                )}
              </div>
            </Tabs>
    </>
    );
  })() : null;

  return (
    <MotionConfig
      reducedMotion="user"
      transition={{ type: "spring", stiffness: 320, damping: 30, mass: 0.9 }}
    >
      {isDockedMode ? (
        node ? (
          <LangRegion lang="zh-CN" asChild>
            <aside
              ref={dockedAsideRef}
              tabIndex={-1}
              aria-label={`节点详情：${node.name}`}
              className="sticky top-0 flex h-dvh w-[480px] shrink-0 flex-col overflow-hidden border-l border-border bg-card shadow-sm outline-none 2xl:w-[560px]"
            >
              {body}
            </aside>
          </LangRegion>
        ) : null
      ) : (
        <Sheet open={Boolean(node)} onOpenChange={(open) => !open && onClose()}>
          <LangRegion lang="zh-CN" asChild>
            <SheetContent
              side="right"
              onCloseAutoFocus={(e) => {
                const target = modalReturnFocusRef.current;
                modalReturnFocusRef.current = null;
                if (target && target.isConnected && typeof target.focus === "function") {
                  e.preventDefault();
                  target.focus();
                }
              }}
              className={`w-full gap-0 overflow-hidden rounded-l-2xl p-0 sm:inset-y-3 sm:right-3 sm:h-[calc(100dvh-1.5rem)] sm:max-w-[760px] sm:rounded-2xl sm:border ${spatial ? "spatial-drawer" : ""}`}
            >
              {body}
            </SheetContent>
          </LangRegion>
        </Sheet>
      )}

    {node && !readOnly && terminalOpen && (
      <Suspense fallback={null}>
        <NodeTerminalModal
          open={terminalOpen}
          nodeId={node.id}
          nodeName={node.name}
          onOpenChange={setTerminalOpen}
        />
      </Suspense>
    )}

    {node && onDeleteNode && (
      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="确认移除节点资产"
        description={`将永久移除节点「${node.name}」及其相关历史采样与流量账本数据，此操作不可撤销。`}
        confirmLabel="确认移除"
        destructive
        onConfirm={() => {
          const id = node.id;
          setConfirmDeleteOpen(false);
          onDeleteNode(id);
        }}
      />
    )}
    </MotionConfig>
  );
}

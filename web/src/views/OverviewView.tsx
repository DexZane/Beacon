import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  GitCompareArrows,
  Loader2,
  Server,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchNodeMetrics } from "../api/client";
import { AgentVersionBadge } from "../components/AgentVersionBadge";
import { BillingSummaryCard } from "../components/BillingSummaryCard";
import type { AlertEvent, NodeItem, ProbeTask, SiteSettings } from "../types/contract";
import { formatBytes, formatDateTime, trafficTypeLabel } from "../utils/format";

export type OverviewTimeWindow = "15m" | "1h" | "6h" | "24h" | "Live";

interface OverviewViewProps {
  active: boolean;
  site: SiteSettings;
  nodes: NodeItem[];
  searchFilteredNodes: NodeItem[];
  probes: ProbeTask[];
  events: AlertEvent[];
  searchQuery: string;
  serverVersion: string;
  timeWindow: OverviewTimeWindow;
  onTimeWindowChange: (w: OverviewTimeWindow) => void;
  onClearSearch: () => void;
  onSelectNode: (id: string) => void;
  onRenewNode?: (node: NodeItem) => Promise<void>;
  onOpenCompare: () => void;
  onNavigateDomain: (domain: "fleet" | "alerting") => void;
}

const WINDOW_SECONDS: Record<Exclude<OverviewTimeWindow, "Live">, number> = {
  "15m": 900,
  "1h": 3600,
  "6h": 21600,
  "24h": 86400,
};

interface HistSummary {
  cpuAvg: number;
  ramAvg: number;
  inBpsAvg: number;
  outBpsAvg: number;
}

export function OverviewView({
  active,
  nodes,
  searchFilteredNodes,
  probes,
  events,
  searchQuery,
  serverVersion,
  timeWindow,
  onTimeWindowChange,
  onClearSearch,
  onSelectNode,
  onRenewNode,
  onOpenCompare,
  onNavigateDomain,
}: OverviewViewProps) {
  const [histByNode, setHistByNode] = useState<Record<string, HistSummary>>({});
  const [loadingHist, setLoadingHist] = useState(false);

  const nodeIdsKey = useMemo(() => nodes.map((n) => n.id).join(","), [nodes]);

  useEffect(() => {
    if (!active || timeWindow === "Live" || nodes.length === 0) {
      setLoadingHist(false);
      return;
    }
    let cancelled = false;
    setLoadingHist(true);

    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - WINDOW_SECONDS[timeWindow];
    const stepSec = timeWindow === "24h" ? 300 : timeWindow === "6h" ? 120 : 30;

    Promise.all(
      nodes.map(async (n) => {
        try {
          const pts = await fetchNodeMetrics(n.id, fromSec, nowSec, stepSec);
          if (!pts || pts.length === 0) return [n.id, null] as const;
          let cpuSum = 0;
          let ramSum = 0;
          let inSum = 0;
          let outSum = 0;
          for (const p of pts) {
            cpuSum += p.cpu;
            ramSum += p.ram_pct;
            inSum += p.net_in_bps;
            outSum += p.net_out_bps;
          }
          const len = pts.length;
          return [
            n.id,
            {
              cpuAvg: cpuSum / len,
              ramAvg: ramSum / len,
              inBpsAvg: inSum / len,
              outBpsAvg: outSum / len,
            } satisfies HistSummary,
          ] as const;
        } catch {
          return [n.id, null] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, HistSummary> = {};
      for (const [id, summary] of pairs) {
        if (summary) next[id] = summary;
      }
      setHistByNode(next);
      setLoadingHist(false);
    });

    return () => {
      cancelled = true;
    };
  }, [active, timeWindow, nodeIdsKey, nodes]);

  const metrics = useMemo(() => {
    let onlineCount = 0;
    let offlineCount = 0;
    let cpuSum = 0;
    let ramPctSum = 0;
    let totalInBps = 0;
    let totalOutBps = 0;

    for (const n of nodes) {
      if (n.status === "online" || n.status === "muted" || n.status === "grace") {
        onlineCount++;
      } else {
        offlineCount++;
      }
      const hist = timeWindow !== "Live" ? histByNode[n.id] : undefined;
      if (hist) {
        cpuSum += hist.cpuAvg;
        ramPctSum += hist.ramAvg;
        totalInBps += hist.inBpsAvg;
        totalOutBps += hist.outBpsAvg;
      } else if (n.status !== "offline") {
        cpuSum += n.live.cpu;
        ramPctSum += n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
        totalInBps += n.live.net_in_bps;
        totalOutBps += n.live.net_out_bps;
      }
    }

    const activeSampleCount =
      timeWindow !== "Live"
        ? Math.max(1, Object.keys(histByNode).length || onlineCount)
        : Math.max(1, onlineCount);

    const firingCount = events.filter((e) => e.status === "firing").length;
    return {
      onlineCount,
      offlineCount,
      avgCpu: nodes.length > 0 ? cpuSum / activeSampleCount : 0,
      avgRamPct: nodes.length > 0 ? ramPctSum / activeSampleCount : 0,
      totalInBps,
      totalOutBps,
      firingCount,
    };
  }, [nodes, events, timeWindow, histByNode]);

  const recentEvents = useMemo(() => events.slice(0, 8), [events]);

  const statusPill = (status: NodeItem["status"]) => {
    switch (status) {
      case "online":
        return { dot: "bg-success", label: "在线", tone: "text-success" };
      case "grace":
        return { dot: "bg-warning", label: "宽限", tone: "text-warning" };
      case "muted":
        return { dot: "bg-muted-foreground", label: "已静默", tone: "text-muted-foreground" };
      default:
        return { dot: "bg-error", label: "离线", tone: "text-error" };
    }
  };

  const nodeHealthTone = (n: NodeItem): { cls: string; tip: string } => {
    if (n.status === "offline") {
      return { cls: "bg-error/85 ring-error/30", tip: `${n.name} · 离线` };
    }
    if (n.status === "muted") {
      return { cls: "bg-muted-foreground/45 ring-border", tip: `${n.name} · 已静默` };
    }
    const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
    const diskPct = n.disk_total > 0 ? (n.live.disk_used / n.disk_total) * 100 : 0;
    const maxPct = Math.max(n.live.cpu, ramPct, diskPct);
    if (n.status === "grace" || maxPct >= 85) {
      return {
        cls: "bg-warning/85 ring-warning/30",
        tip: `${n.name} · 负载 ${maxPct.toFixed(0)}%`,
      };
    }
    return {
      cls: "bg-success/85 ring-success/25",
      tip: `${n.name} · 正常 (${n.live.cpu.toFixed(0)}% CPU)`,
    };
  };

  return (
    <div className="space-y-5">
      {/* Page Header + Time Window Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            基础设施总览
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {timeWindow === "Live"
              ? "实时遥测数据流 · 秒级状态同步"
              : `窗口均值统计 · 过去 ${timeWindow}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-border bg-card p-0.5">
            {(["Live", "15m", "1h", "6h", "24h"] as OverviewTimeWindow[]).map((w) => {
              const selected = timeWindow === w;
              return (
                <button
                  key={w}
                  type="button"
                  onClick={() => onTimeWindowChange(w)}
                  className={`rounded-sm px-2.5 py-1 font-mono-num text-xs transition-colors ${
                    selected
                      ? "bg-surface-dim font-semibold text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {w}
                </button>
              );
            })}
          </div>

          {loadingHist && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>采样中</span>
            </span>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenCompare}
            className="h-8 gap-1.5 rounded-md border-border bg-card text-xs"
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            <span>节点对比</span>
          </Button>
        </div>
      </div>

      {/* 4 Precision KPI Metric Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="apple-card border-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>在线节点</span>
              <Server className="h-4 w-4 text-muted-foreground" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-foreground">
                {metrics.onlineCount}
              </span>
              <span className="font-mono-num text-sm text-muted-foreground">
                / {nodes.length}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs">
              <span
                className={`rounded-sm px-1.5 py-0.5 font-medium ${
                  metrics.offlineCount === 0
                    ? "bg-success/10 text-success"
                    : "bg-error/10 text-error"
                }`}
              >
                {metrics.offlineCount === 0
                  ? "全网在线"
                  : `${metrics.offlineCount} 台离线`}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card className="apple-card border-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>平均资源水位</span>
              <Activity className="h-4 w-4 text-muted-foreground" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-foreground">
                {metrics.avgCpu.toFixed(1)}%
              </span>
              <span className="text-xs text-muted-foreground">CPU</span>
            </div>
            <div className="mt-2 space-y-1">
              <Progress value={Math.min(100, metrics.avgCpu)} className="h-1.5" />
              <div className="flex justify-between font-mono-num text-xs text-muted-foreground">
                <span>内存均值</span>
                <span>{metrics.avgRamPct.toFixed(1)}%</span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="apple-card border-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>全网聚合吞吐</span>
              <span className="font-mono-num text-xs text-muted-foreground">
                {probes.length} 项探测
              </span>
            </div>
            <div className="mt-2 space-y-1 font-mono-num">
              <div className="flex items-baseline justify-between">
                <span className="text-xs text-muted-foreground">下行 ↓</span>
                <span className="text-lg font-semibold text-foreground">
                  {formatBytes(metrics.totalInBps, true)}
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-xs text-muted-foreground">上行 ↑</span>
                <span className="text-sm font-medium text-foreground">
                  {formatBytes(metrics.totalOutBps, true)}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="apple-card border-0">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>活跃告警</span>
              {metrics.firingCount === 0 ? (
                <ShieldCheck className="h-4 w-4 text-success" />
              ) : (
                <AlertCircle className="h-4 w-4 text-error" />
              )}
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono-num text-2xl font-semibold text-foreground">
                {metrics.firingCount}
              </span>
              <span className="text-xs text-muted-foreground">条触发中</span>
            </div>
            <div className="mt-2 flex items-center justify-between">
              <span
                className={`rounded-sm px-1.5 py-0.5 text-xs font-medium ${
                  metrics.firingCount === 0
                    ? "bg-success/10 text-success"
                    : "bg-error/10 text-error"
                }`}
              >
                {metrics.firingCount === 0 ? "系统状态健康" : "需立即关注"}
              </span>
              <button
                type="button"
                onClick={() => onNavigateDomain("alerting")}
                className="text-xs font-medium text-primary hover:underline"
              >
                告警中心 →
              </button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Node Health Heatmap Strip */}
      {nodes.length > 0 && (
        <Card className="apple-card border-0">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <span>节点健康热力图</span>
              <span className="text-muted-foreground">
                ({nodes.length} 台 · 点击方块查看详情)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {nodes.map((n) => {
                const { cls, tip } = nodeHealthTone(n);
                return (
                  <button
                    key={n.id}
                    type="button"
                    title={tip}
                    onClick={() => onSelectNode(n.id)}
                    className={`h-4 w-4 rounded-sm ring-1 transition-transform hover:scale-125 ${cls}`}
                  />
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Billing & Traffic Exhaustion Forecast Overview */}
      <BillingSummaryCard
        nodes={nodes}
        onSelectNode={onSelectNode}
        onRenewNode={onRenewNode}
      />

      {/* Main Content Split: Snapshot Table + Recent Events */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <Card className="apple-card border-0 xl:col-span-8">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <div>
              <CardTitle className="text-sm font-semibold">节点实时快照</CardTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                展示 {searchFilteredNodes.length} 台主机运行与配额使用情况
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onNavigateDomain("fleet")}
              className="h-7 text-xs text-primary"
            >
              管理全部节点 →
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {searchFilteredNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">
                  {searchQuery ? `未找到匹配 “${searchQuery}” 的节点` : "暂未接入任何主机"}
                </p>
                {searchQuery && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onClearSearch}
                    className="h-7 text-xs"
                  >
                    清除筛选条件
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-surface/60 hover:bg-surface/60">
                      <TableHead className="text-xs font-medium">节点</TableHead>
                      <TableHead className="text-xs font-medium">状态</TableHead>
                      <TableHead className="text-xs font-medium">CPU</TableHead>
                      <TableHead className="text-xs font-medium">内存</TableHead>
                      <TableHead className="text-xs font-medium">实时速率</TableHead>
                      <TableHead className="text-xs font-medium">月度流量</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {searchFilteredNodes.map((n) => {
                      const sp = statusPill(n.status);
                      const ramPct =
                        n.mem_total > 0
                          ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
                          : 0;
                      const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
                      const unlimited = n.traffic_limit <= 0;

                      return (
                        <TableRow
                          key={n.id}
                          onClick={() => onSelectNode(n.id)}
                          className="cursor-pointer transition-colors hover:bg-surface/70"
                        >
                          <TableCell className="py-2.5">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-foreground">{n.name}</span>
                              <AgentVersionBadge
                                agentVersion={n.agent_version}
                                serverVersion={serverVersion}
                                compact
                              />
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span>{n.region || "默认区"}</span>
                              {n.group && <span>· {n.group}</span>}
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5">
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${sp.tone}`}>
                              <span className={`h-2 w-2 rounded-full ${sp.dot}`} />
                              {sp.label}
                            </span>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            <div className="w-20 space-y-1">
                              <div>{n.live.cpu.toFixed(1)}%</div>
                              <Progress value={Math.min(100, n.live.cpu)} className="h-1" />
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            <div className="w-20 space-y-1">
                              <div>{ramPct.toFixed(1)}%</div>
                              <Progress value={ramPct} className="h-1" />
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            <div className="text-foreground">
                              ↓ {formatBytes(n.live.net_in_bps, true)}
                            </div>
                            <div className="text-muted-foreground">
                              ↑ {formatBytes(n.live.net_out_bps, true)}
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5 font-mono-num text-xs">
                            {unlimited ? (
                              <div>
                                <div className="text-foreground">
                                  {formatBytes(periodUsed)}
                                </div>
                                <div className="text-muted-foreground">不限配额</div>
                              </div>
                            ) : (
                              <div className="w-28 space-y-1">
                                <div className="flex justify-between">
                                  <span>{formatBytes(n.quota_used)}</span>
                                  <span className="text-muted-foreground">
                                    {n.quota_pct.toFixed(0)}%
                                  </span>
                                </div>
                                <Progress
                                  value={Math.min(100, n.quota_pct)}
                                  className="h-1"
                                />
                                <div className="text-muted-foreground">
                                  / {formatBytes(n.traffic_limit)} ({trafficTypeLabel(n.traffic_limit_type)})
                                </div>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent Events Card (capped at 8, --success for resolved) */}
        <Card className="apple-card border-0 xl:col-span-4">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <CardTitle className="text-sm font-semibold">最近事件流</CardTitle>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onNavigateDomain("alerting")}
              className="h-7 text-xs text-primary"
            >
              全部事件 →
            </Button>
          </CardHeader>
          <CardContent className="p-4">
            {recentEvents.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <CheckCircle2 className="h-7 w-7 text-success" />
                <p className="text-sm font-medium text-foreground">暂无近期告警事件</p>
                <p className="text-xs text-muted-foreground">
                  所有监控规则与探针指标均处于正常阈值内
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {recentEvents.map((ev) => {
                  const isFiring = ev.status === "firing";
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => onSelectNode(ev.node_id)}
                      className="flex w-full items-start gap-3 rounded-md border border-border bg-surface/40 p-2.5 text-left transition-colors hover:bg-surface"
                    >
                      <span
                        className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                          isFiring ? "bg-error" : "bg-success"
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-foreground">
                            {ev.rule_name}
                          </span>
                          <Badge
                            variant="outline"
                            className={`h-5 shrink-0 border-0 px-1.5 text-xs ${
                              isFiring
                                ? "bg-error/10 text-error"
                                : "bg-success/10 text-success"
                            }`}
                          >
                            {isFiring ? "告警中" : "已恢复"}
                          </Badge>
                        </div>
                        <div className="mt-0.5 truncate text-xs text-muted-foreground">
                          {ev.node_name} · {ev.message}
                        </div>
                        <div className="mt-1 font-mono-num text-xs text-text-muted">
                          {formatDateTime(ev.resolved_at || ev.started_at)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

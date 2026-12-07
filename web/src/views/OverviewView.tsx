import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows, RefreshCw } from "lucide-react";
import { AnimatedBackground } from "@/components/ui/animated-background";
import { AnimatedGroup } from "@/components/ui/animated-group";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NumberTicker } from "@/components/ui/number-ticker";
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
import type { AlertEvent, NodeItem, ProbeTask, SiteSettings } from "../types/contract";
import { formatBytes, formatDateTime } from "../utils/format";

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
  onOpenCompare: () => void;
  onNavigateDomain: (domain: "fleet" | "alerting") => void;
}

export function OverviewView({
  active,
  site,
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
  onOpenCompare,
  onNavigateDomain,
}: OverviewViewProps) {
  const [overviewFilter, setOverviewFilter] = useState<"all" | "online" | "alert">("all");
  const [windowAverages, setWindowAverages] = useState<
    Record<string, { cpu: number; ramPct: number; diskPct: number }>
  >({});

  const nowUnix = Math.floor(Date.now() / 1000);
  const firingEvents = useMemo(
    () => events.filter((e) => e.status === "firing"),
    [events],
  );
  const onlineCount = nodes.filter(
    (n) => n.status === "online" || n.status === "muted",
  ).length;
  const degradedCount = nodes.filter(
    (n) => n.status === "grace" || n.status === "offline",
  ).length;
  const totalUp = nodes.reduce((s, n) => s + n.live.net_out_bps, 0);
  const totalDown = nodes.reduce((s, n) => s + n.live.net_in_bps, 0);

  const overviewNodes = useMemo(() => {
    if (overviewFilter === "online") {
      return searchFilteredNodes.filter(
        (n) => n.status === "online" || n.status === "muted",
      );
    }
    if (overviewFilter === "alert") {
      return searchFilteredNodes.filter(
        (n) => n.status === "grace" || n.status === "offline",
      );
    }
    return searchFilteredNodes;
  }, [searchFilteredNodes, overviewFilter]);

  const nodeIdsKey = nodes.map((n) => n.id).join(",");

  useEffect(() => {
    if (!active || timeWindow === "Live" || nodes.length === 0) {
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
  }, [active, timeWindow, nodeIdsKey]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-[26px] leading-tight font-bold tracking-tight">全局大盘</h1>
          <p className="mt-1 text-[13px] text-text-secondary">
            多区域基础设施实时遥测、带宽吞吐与事件状态总览
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {nodes.length >= 2 && (
            <Button type="button" size="sm" variant="outline" onClick={onOpenCompare}>
              <GitCompareArrows className="size-3.5 text-primary" />
              <span>多节点对比</span>
            </Button>
          )}
          <div className="inline-flex items-center rounded border border-border bg-surface p-0.5">
            <AnimatedBackground
              defaultValue={timeWindow}
              onValueChange={(w) => {
                if (w) onTimeWindowChange(w as OverviewTimeWindow);
              }}
              transition={{ type: "spring", stiffness: 460, damping: 36 }}
              className="rounded-sm border border-border bg-card shadow-2xs"
            >
              {(["15m", "1h", "6h", "24h", "Live"] as const).map((w) => {
                const isCur = timeWindow === w;
                return (
                  <button
                    key={w}
                    data-id={w}
                    type="button"
                    className={`inline-flex h-6 items-center rounded-sm px-2.5 font-mono-num text-xs font-medium transition-colors ${
                      isCur ? "text-primary" : "text-text-secondary hover:text-foreground"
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
              <Badge variant="secondary" className="rounded-full bg-error/10 text-error">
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
              <Badge variant="secondary" className="rounded-full bg-primary/10 text-primary">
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
              onClick={() => onNavigateDomain("fleet")}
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
                          onClearSearch();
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
                    onClick={() => onSelectNode(n.id)}
                    className="cursor-pointer hover:bg-surface/70"
                  >
                    <TableCell className="pl-4 font-semibold">
                      <div className="flex items-center gap-1.5">
                        <span>{n.name}</span>
                        <AgentVersionBadge
                          agentVersion={n.agent_version}
                          serverVersion={serverVersion}
                          compact
                        />
                      </div>
                    </TableCell>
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
                            {n.traffic_limit > 0 ? formatBytes(n.traffic_limit) : "不限"}
                          </span>
                        </div>
                        <Progress
                          value={n.traffic_limit > 0 ? Math.min(100, n.quota_pct) : 15}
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
              onClick={() => onNavigateDomain("alerting")}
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
                onClick={() => onSelectNode(ev.node_id)}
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
    </div>
  );
}

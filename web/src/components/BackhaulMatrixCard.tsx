import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw, Route } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fetchNodesBackhaul, refreshNodesBackhaul } from "../api/client";
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import type { BackhaulOverviewResponse, BackhaulRouteEntry } from "../types/contract";
import { startVisibilityGatedInterval } from "../utils/batchAsync";
import { formatDateTime } from "../utils/format";
import { isAbortError } from "../utils/historicalSummary";
import { RegionFlag } from "./RegionFlag";

interface BackhaulMatrixCardProps {
  active: boolean;
  onSelectNode: (id: string) => void;
}

function gradeBadgeClass(grade: BackhaulRouteEntry["grade"]): string {
  if (grade === "premium") {
    return "border-success/35 bg-success/12 text-success";
  }
  if (grade === "standard") {
    return "border-warning/35 bg-warning/12 text-warning";
  }
  return "border-border bg-surface text-muted-foreground";
}

function findCarrier(routes: BackhaulRouteEntry[], code: string): BackhaulRouteEntry | undefined {
  return routes.find((r) => r.code.toLowerCase() === code);
}

function CarrierCell({ entry }: { entry?: BackhaulRouteEntry }) {
  if (!entry) {
    return <span className="font-mono-num text-xs text-muted-foreground">--</span>;
  }
  return (
    <div className="flex flex-col items-start gap-0.5">
      <Badge
        variant="outline"
        className={`max-w-[200px] truncate rounded-full px-2 py-0.5 text-[11px] font-medium ${gradeBadgeClass(entry.grade)}`}
        title={entry.route}
      >
        {entry.route}
      </Badge>
      <span className="font-mono-num text-[11px] text-muted-foreground">
        {entry.city} · {entry.hops} 跳
      </span>
    </div>
  );
}

export function BackhaulMatrixCard({ active, onSelectNode }: BackhaulMatrixCardProps) {
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);
  const [data, setData] = useState<BackhaulOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const load = useCallback(async (silent = false) => {
    if (silent && inFlightRef.current) return;
    if (!silent) {
      abortControllerRef.current?.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;
    if (!silent) setLoading(true);
    try {
      const res = await fetchNodesBackhaul(controller.signal);
      if (controller.signal.aborted || abortControllerRef.current !== controller) return;
      setData(res);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      if (!silent && abortControllerRef.current === controller) setData(null);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        inFlightRef.current = false;
        if (!silent) setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active) {
      clearRefreshTimer();
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
      setLoading(false);
      return;
    }
    void load();
    return () => {
      clearRefreshTimer();
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
    };
  }, [active, clearRefreshTimer, load]);

  useEffect(() => {
    if (!active || !data?.running) return;
    return startVisibilityGatedInterval({
      intervalMs: 3000,
      onTick: () => {
        void load(true);
      },
    });
  }, [active, data?.running, load]);

  const handleRefreshAll = async () => {
    if (triggering || data?.running) return;
    setTriggering(true);
    try {
      const res = await refreshNodesBackhaul();
      if (!activeRef.current) return;
      if (res.started) {
        toast.success("已触发全机群三网回程检测，结果将自动刷新");
        setData((prev) =>
          prev
            ? { ...prev, running: true }
            : { running: true, last_checked_at: 0, items: [] },
        );
      } else {
        toast.info("三网回程检测正在进行中，请稍候");
      }
      clearRefreshTimer();
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        if (activeRef.current && document.visibilityState === "visible") {
          void load(true);
        }
      }, 1800);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "触发三网回程检测失败");
    } finally {
      setTriggering(false);
    }
  };

  const items = data?.items ?? [];
  const checkedCount = items.filter((item) => item.routes.length > 0).length;
  const downgradeCount = items.filter((item) => Boolean(item.last_downgrade_summary)).length;

  return (
    <Card className="m3-outlined-card gap-0 overflow-hidden py-0">
      <CardHeader className="flex-col items-start justify-between gap-2.5 border-b border-border px-4 py-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <Route className="size-4 text-primary" />
          <CardTitle className="whitespace-nowrap text-sm font-semibold">
            全机群三网回程总览矩阵
          </CardTitle>
          <Badge
            variant="secondary"
            className="whitespace-nowrap rounded-full bg-primary-container font-mono-num text-xs text-on-primary-container"
          >
            已缓存 {checkedCount}/{items.length}
          </Badge>
          {downgradeCount > 0 && (
            <Badge
              variant="secondary"
              className="whitespace-nowrap rounded-full bg-warning/12 font-mono-num text-xs text-warning"
            >
              <AlertTriangle className="mr-1 size-3" />
              {downgradeCount} 台线路降级
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.last_checked_at ? (
            <span className="font-mono-num text-xs text-muted-foreground">
              最近巡检 {formatDateTime(data.last_checked_at)}
            </span>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={triggering || Boolean(data?.running)}
            onClick={() => void handleRefreshAll()}
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
          >
            <RefreshCw
              className={`size-3.5 text-primary ${
                triggering || data?.running ? "animate-spin" : ""
              }`}
            />
            <span>{data?.running ? "全量检测中..." : "一键全量检测"}</span>
          </Button>
        </div>
      </CardHeader>

      {loading && items.length === 0 ? (
        <CardContent className="py-8 text-center text-xs text-muted-foreground">
          正在加载三网回程缓存...
        </CardContent>
      ) : items.length === 0 ? (
        <CardContent className="py-8 text-center text-xs text-muted-foreground">
          暂无在线节点可供三网回程检测
        </CardContent>
      ) : !isDesktop ? (
        /* Mobile stacked list */
        <div className="divide-y divide-border">
            {items.map((item) => {
              const ct = findCarrier(item.routes, "ct");
              const cu = findCarrier(item.routes, "cu");
              const cm = findCarrier(item.routes, "cm");
              return (
                <div key={item.node_id} className="space-y-2 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectNode(item.node_id)}
                      className="flex min-h-6 min-w-6 max-w-full items-center gap-1.5 text-left font-semibold text-foreground hover:text-primary"
                    >
                      <RegionFlag region={item.region} size="xs" />
                      <span className="whitespace-normal break-words">{item.node_name}</span>
                      <span className="shrink-0 font-normal text-muted-foreground">
                        ({item.group})
                      </span>
                    </button>
                    <span className="shrink-0 font-mono-num text-[11px] text-muted-foreground">
                      {item.checked_at ? formatDateTime(item.checked_at) : "未检测"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5">
                    {(
                      [
                        ["电信", ct],
                        ["联通", cu],
                        ["移动", cm],
                      ] as const
                    ).map(([label, entry]) => (
                      <div
                        key={label}
                        className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface/50 px-2.5 py-1.5"
                      >
                        <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
                        {entry ? (
                          <div className="flex min-w-0 items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className={`max-w-[180px] truncate rounded-full px-2 py-0 text-[11px] ${gradeBadgeClass(entry.grade)}`}
                            >
                              {entry.route}
                            </Badge>
                            <span className="shrink-0 font-mono-num text-[11px] text-muted-foreground">
                              {entry.hops}跳
                            </span>
                          </div>
                        ) : (
                          <span className="font-mono-num text-muted-foreground">--</span>
                        )}
                      </div>
                    ))}
                  </div>
                  {item.last_downgrade_summary && (
                    <div className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1 text-[11px] text-warning">
                      <AlertTriangle className="size-3 shrink-0" />
                      <span className="truncate">{item.last_downgrade_summary}</span>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      ) : (
        /* Desktop 3-carrier matrix table */
        <div>
            <Table containerClassName="max-h-[420px] overflow-auto beacon-scroll">
              <TableCaption className="sr-only">三网回程线路质量矩阵</TableCaption>
              <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
                <TableRow className="bg-surface/80 hover:bg-surface/80">
                  <TableHead className="whitespace-nowrap pl-4 text-xs font-medium text-muted-foreground">
                    节点
                  </TableHead>
                  <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">
                    电信 (CT)
                  </TableHead>
                  <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">
                    联通 (CU)
                  </TableHead>
                  <TableHead className="whitespace-nowrap text-xs font-medium text-muted-foreground">
                    移动 (CM)
                  </TableHead>
                  <TableHead className="whitespace-nowrap pr-4 text-right text-xs font-medium text-muted-foreground">
                    检测状态
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="text-xs">
                {items.map((item) => {
                  const ct = findCarrier(item.routes, "ct");
                  const cu = findCarrier(item.routes, "cu");
                  const cm = findCarrier(item.routes, "cm");
                  return (
                    <TableRow key={item.node_id} className="hover:bg-surface/60">
                      <TableCell className="pl-4">
                        <button
                          type="button"
                          onClick={() => onSelectNode(item.node_id)}
                          className="flex min-h-6 min-w-6 items-center gap-2 text-left font-semibold text-foreground transition-colors hover:text-primary"
                        >
                          <RegionFlag region={item.region} size="xs" />
                          <span className="whitespace-normal break-words">{item.node_name}</span>
                          <Badge
                            variant="outline"
                            className="rounded-sm px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
                          >
                            {item.group}
                          </Badge>
                        </button>
                      </TableCell>
                      <TableCell>
                        <CarrierCell entry={ct} />
                      </TableCell>
                      <TableCell>
                        <CarrierCell entry={cu} />
                      </TableCell>
                      <TableCell>
                        <CarrierCell entry={cm} />
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <div className="flex flex-col items-end gap-0.5">
                          <span className="font-mono-num text-[11px] text-muted-foreground">
                            {item.checked_at ? formatDateTime(item.checked_at) : "未检测"}
                          </span>
                          {item.last_downgrade_summary && (
                            <span
                              className="inline-flex max-w-[220px] items-center gap-1 truncate text-[11px] font-medium text-warning"
                              title={item.last_downgrade_summary}
                            >
                              <AlertTriangle className="size-3 shrink-0" />
                              <span className="truncate">{item.last_downgrade_summary}</span>
                            </span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
        </div>
      )}
    </Card>
  );
}

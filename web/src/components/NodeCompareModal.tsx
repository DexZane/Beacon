import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cpu,
  GitCompareArrows,
  HardDrive,
  MemoryStick,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LangRegion } from "@/components/ui/lang-region";
import { fetchNodeMetrics } from "../api/client";
import { useNodesMeta, type NodeMetaItem } from "../stores/telemetryStore";
import type { MetricPoint } from "../types/contract";
import { resolveSeriesDashPattern } from "../utils/areaChart";
import { formatBytes } from "../utils/format";
import { AreaChart, type ChartSeries } from "./AreaChart";
import { RegionFlag } from "./RegionFlag";
import { SeriesLineSwatch } from "./SeriesLineSwatch";

interface NodeCompareModalProps {
  open: boolean;
  nodes?: readonly NodeMetaItem[];
  initialNodeIds?: string[];
  onClose: () => void;
}

type CompareMetric = "cpu" | "ram" | "disk" | "net_in" | "net_out";

const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];

const formatNetValue = (v: number) => formatBytes(v, true);

function extractMetric(pt: MetricPoint, metric: CompareMetric): number {
  switch (metric) {
    case "cpu":
      return pt.cpu;
    case "ram":
      return pt.ram_pct;
    case "disk":
      return pt.disk_pct;
    case "net_in":
      return pt.net_in_bps;
    case "net_out":
      return pt.net_out_bps;
  }
}

export function NodeCompareModal({
  open,
  nodes: nodesProp,
  initialNodeIds,
  onClose,
}: NodeCompareModalProps) {
  const storeNodes = useNodesMeta();
  const nodes = nodesProp ?? storeNodes;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [metric, setMetric] = useState<CompareMetric>("cpu");
  const [hours, setHours] = useState<1 | 4 | 24>(4);
  const [loading, setLoading] = useState(false);
  const [rawData, setRawData] = useState<Record<string, MetricPoint[]>>({});
  const metricsCacheRef = useRef<Map<string, MetricPoint[]>>(new Map());

  useEffect(() => {
    if (!open) return;
    if (initialNodeIds && initialNodeIds.length >= 2) {
      setSelectedIds(initialNodeIds.slice(0, 6));
    } else {
      setSelectedIds(nodes.slice(0, Math.min(3, nodes.length)).map((n) => n.id));
    }
  }, [open, initialNodeIds?.join(",")]);

  useEffect(() => {
    if (!open || selectedIds.length < 2) {
      if (!open) {
        metricsCacheRef.current.clear();
      }
      setRawData({});
      setLoading(false);
      return;
    }
    const cache = metricsCacheRef.current;
    const nextData: Record<string, MetricPoint[]> = {};
    const missingIds: string[] = [];
    for (const id of selectedIds) {
      const cached = cache.get(`${hours}:${id}`);
      if (cached !== undefined) {
        nextData[id] = cached;
      } else {
        missingIds.push(id);
      }
    }
    if (missingIds.length === 0) {
      setRawData(nextData);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setRawData(nextData);
    setLoading(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - hours * 3600;
    const stepSec = hours === 1 ? 60 : hours === 4 ? 180 : 600;

    Promise.all(
      missingIds.map(async (id) => {
        try {
          const pts = await fetchNodeMetrics(id, fromTS, toTS, stepSec, controller.signal);
          return [id, pts ?? [], true] as const;
        } catch {
          return [id, [] as MetricPoint[], false] as const;
        }
      }),
    )
      .then((entries) => {
        if (controller.signal.aborted) return;
        const merged: Record<string, MetricPoint[]> = { ...nextData };
        for (const [id, pts, ok] of entries) {
          if (ok) {
            cache.set(`${hours}:${id}`, pts);
          }
          merged[id] = pts;
        }
        setRawData(merged);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [open, selectedIds.join(","), hours]);

  const toggleNode = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

  const selectedNodeNamesKey = selectedIds
    .map((id) => `${id}\0${nodes.find((n) => n.id === id)?.name ?? id}`)
    .join("\n");

  const selectedNodeNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const id of selectedIds) {
      const node = nodes.find((n) => n.id === id);
      map.set(id, node?.name ?? id);
    }
    return map;
  }, [selectedNodeNamesKey]);

  const { chartSeries, stats } = useMemo(() => {
    const bucketSec = hours === 1 ? 60 : hours === 4 ? 180 : 600;
    const tsSet = new Set<number>();
    const nodeBucketMap = new Map<string, Map<number, number>>();

    for (const id of selectedIds) {
      const pts = rawData[id] ?? [];
      const bMap = new Map<number, number>();
      for (const p of pts) {
        const b = Math.round(p.ts / bucketSec) * bucketSec;
        tsSet.add(b);
        bMap.set(b, extractMetric(p, metric));
      }
      nodeBucketMap.set(id, bMap);
    }

    const timeline = Array.from(tsSet).sort((a, b) => a - b);
    const series: ChartSeries[] = [];
    const statList: Array<{
      id: string;
      name: string;
      color: string;
      dashPattern?: number[];
      avg: number;
      max: number;
    }> = [];

    selectedIds.forEach((id, idx) => {
      const name = selectedNodeNames.get(id) ?? id;
      const color = SERIES_COLORS[idx % SERIES_COLORS.length];
      const bMap = nodeBucketMap.get(id) ?? new Map<number, number>();
      const points = timeline.map((ts) => ({
        ts,
        value: bMap.has(ts) ? (bMap.get(ts) as number) : null,
      }));
      const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const max = vals.length ? Math.max(...vals) : 0;
      series.push({ id, label: name, color, points });
      statList.push({ id, name, color, avg, max });
    });

    statList.forEach((item, idx) => {
      item.dashPattern = resolveSeriesDashPattern(series, idx);
    });

    return { chartSeries: series, stats: statList };
  }, [selectedIds, rawData, metric, hours, selectedNodeNames]);

  const isNet = metric === "net_in" || metric === "net_out";
  const formatVal = (v: number) => (isNet ? formatBytes(v, true) : `${v.toFixed(1)}%`);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <LangRegion lang="zh-CN" asChild>
        <DialogContent className="max-w-4xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <GitCompareArrows className="size-4 text-primary" />
            <DialogTitle>多节点指标对比</DialogTitle>
          </div>
          <DialogDescription>
            选择 2–6 台节点叠加同一指标曲线（已选 {selectedIds.length}/6）
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>选择对比节点（至少 2 台，最多 6 台）</span>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  清空已选
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {nodes.map((n) => {
                const idx = selectedIds.indexOf(n.id);
                const active = idx >= 0;
                const color = active ? SERIES_COLORS[idx % SERIES_COLORS.length] : undefined;
                return (
                  <button
                    key={n.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!active && selectedIds.length >= 6}
                    onClick={() => toggleNode(n.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-40 ${
                      active
                        ? "border-primary/50 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-surface text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {active && color ? (
                      <SeriesLineSwatch
                        color={color}
                        dashPattern={resolveSeriesDashPattern(chartSeries, idx)}
                        width={16}
                        height={10}
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="h-0.5 w-4 shrink-0 rounded-full bg-border-strong"
                      />
                    )}
                    <RegionFlag region={n.region} size="xs" />
                    <span>{n.name}</span>
                    <span className="font-mono-num text-xs text-muted-foreground">{n.region}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap rounded-md border border-border bg-surface p-0.5">
              {(
                [
                  ["cpu", "CPU %", Cpu],
                  ["ram", "内存 %", MemoryStick],
                  ["disk", "磁盘 %", HardDrive],
                  ["net_in", "下行带宽", ArrowDown],
                  ["net_out", "上行带宽", ArrowUp],
                ] as const
              ).map(([k, lbl, MetricIcon]) => (
                <Button
                  key={k}
                  type="button"
                  size="xs"
                  aria-pressed={metric === k}
                  variant={metric === k ? "outline" : "ghost"}
                  onClick={() => setMetric(k)}
                  className={`gap-1 ${metric === k ? "bg-card text-primary shadow-xs" : ""}`}
                >
                  <MetricIcon className="size-3" />
                  <span>{lbl}</span>
                </Button>
              ))}
            </div>

            <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
              {([1, 4, 24] as const).map((h) => (
                <Button
                  key={h}
                  type="button"
                  size="xs"
                  aria-pressed={hours === h}
                  variant={hours === h ? "outline" : "ghost"}
                  onClick={() => setHours(h)}
                  className={`font-mono-num ${hours === h ? "bg-card text-primary shadow-xs" : ""}`}
                >
                  {h}h
                </Button>
              ))}
            </div>
          </div>

          {selectedIds.length < 2 ? (
            <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-border bg-surface/50 text-xs text-muted-foreground">
              请至少选择 2 台节点以叠加对比曲线
            </div>
          ) : loading ? (
            <div className="flex h-64 items-center justify-center rounded-lg border border-border bg-surface/50 text-xs text-muted-foreground">
              正在加载对比时序数据...
            </div>
          ) : (
            <AreaChart
              height={280}
              maxY={isNet ? undefined : 100}
              ariaLabel="多节点指标对比趋势图"
              formatValue={isNet ? formatNetValue : undefined}
              series={chartSeries}
            />
          )}

          {stats.length >= 2 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {stats.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between rounded-md border border-border bg-surface px-3 py-2 text-xs"
                >
                  <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                    <SeriesLineSwatch
                      color={s.color}
                      dashPattern={s.dashPattern}
                      width={18}
                      height={10}
                    />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-2 font-mono-num text-xs">
                    <Badge variant="secondary" className="bg-card px-1.5 py-0 font-normal">
                      均值 {formatVal(s.avg)}
                    </Badge>
                    <Badge variant="outline" className="px-1.5 py-0 font-normal text-muted-foreground">
                      峰值 {formatVal(s.max)}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
      </LangRegion>
    </Dialog>
  );
}

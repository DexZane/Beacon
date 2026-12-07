import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchNodeMetrics } from "../api/client";
import type { MetricPoint, NodeItem } from "../types/contract";
import { formatBytes } from "../utils/format";
import { AreaChart, type ChartSeries } from "./AreaChart";

interface NodeCompareModalProps {
  open: boolean;
  nodes: NodeItem[];
  initialNodeIds?: string[];
  onClose: () => void;
}

type CompareMetric = "cpu" | "ram" | "disk" | "net_in" | "net_out";

const SERIES_COLORS = [
  "#097fe8",
  "#12833c",
  "#9c7054",
  "#d97706",
  "#7c3aed",
  "#db2777",
];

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
  nodes,
  initialNodeIds,
  onClose,
}: NodeCompareModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [metric, setMetric] = useState<CompareMetric>("cpu");
  const [hours, setHours] = useState<1 | 4 | 24>(4);
  const [loading, setLoading] = useState(false);
  const [rawData, setRawData] = useState<Record<string, MetricPoint[]>>({});

  useEffect(() => {
    if (!open) return;
    if (initialNodeIds && initialNodeIds.length >= 2) {
      setSelectedIds(initialNodeIds.slice(0, 6));
    } else {
      setSelectedIds(nodes.slice(0, Math.min(3, nodes.length)).map((n) => n.id));
    }
  }, [open, initialNodeIds?.join(",")]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || selectedIds.length < 2) {
      setRawData({});
      return;
    }
    let cancelled = false;
    setLoading(true);
    const toTS = Math.floor(Date.now() / 1000);
    const fromTS = toTS - hours * 3600;
    const stepSec = hours === 1 ? 60 : hours === 4 ? 180 : 600;

    Promise.all(
      selectedIds.map(async (id) => {
        try {
          const pts = await fetchNodeMetrics(id, fromTS, toTS, stepSec);
          return [id, pts ?? []] as const;
        } catch {
          return [id, [] as MetricPoint[]] as const;
        }
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        const map: Record<string, MetricPoint[]> = {};
        for (const [id, pts] of entries) map[id] = pts;
        setRawData(map);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, selectedIds.join(","), hours]);

  const toggleNode = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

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
    const statList: Array<{ id: string; name: string; color: string; avg: number; max: number }> =
      [];

    selectedIds.forEach((id, idx) => {
      const node = nodes.find((n) => n.id === id);
      const name = node?.name ?? id;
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

    return { chartSeries: series, stats: statList };
  }, [selectedIds, rawData, metric, hours, nodes]);

  if (!open) return null;

  const isNet = metric === "net_in" || metric === "net_out";
  const formatVal = (v: number) => (isNet ? formatBytes(v, true) : `${v.toFixed(1)}%`);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div className="flex items-center gap-2.5">
            <GitCompareArrows className="size-4 text-primary" />
            <div>
              <h2 className="text-base font-bold tracking-tight">多节点指标对比</h2>
              <p className="text-xs text-text-secondary">
                选择 2–6 台节点叠加同一指标曲线（已选 {selectedIds.length}/6）
              </p>
            </div>
          </div>
          <Button type="button" size="icon-sm" variant="ghost" onClick={onClose} aria-label="关闭">
            <X className="size-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* 节点选择器 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-text-secondary">
              <span>选择对比节点（至少 2 台，最多 6 台）</span>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-[11px] text-text-muted hover:text-foreground"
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
                    disabled={!active && selectedIds.length >= 6}
                    onClick={() => toggleNode(n.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-40 ${
                      active
                        ? "border-primary/50 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-surface text-text-secondary hover:text-foreground"
                    }`}
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: color ?? "currentColor", opacity: active ? 1 : 0.3 }}
                    />
                    <span>{n.name}</span>
                    <span className="font-mono-num text-[10px] text-text-muted">{n.region}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 指标与时间窗切换 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded border border-border bg-surface p-0.5">
              {(
                [
                  ["cpu", "CPU %"],
                  ["ram", "内存 %"],
                  ["disk", "磁盘 %"],
                  ["net_in", "下行带宽"],
                  ["net_out", "上行带宽"],
                ] as const
              ).map(([k, lbl]) => (
                <Button
                  key={k}
                  type="button"
                  size="xs"
                  variant={metric === k ? "outline" : "ghost"}
                  onClick={() => setMetric(k)}
                  className={metric === k ? "bg-card text-primary shadow-2xs" : ""}
                >
                  {lbl}
                </Button>
              ))}
            </div>

            <div className="inline-flex rounded border border-border bg-surface p-0.5">
              {([1, 4, 24] as const).map((h) => (
                <Button
                  key={h}
                  type="button"
                  size="xs"
                  variant={hours === h ? "outline" : "ghost"}
                  onClick={() => setHours(h)}
                  className={`font-mono-num ${hours === h ? "bg-card text-primary shadow-2xs" : ""}`}
                >
                  {h}h
                </Button>
              ))}
            </div>
          </div>

          {/* 图表区 */}
          {selectedIds.length < 2 ? (
            <div className="flex h-[260px] items-center justify-center rounded-lg border border-dashed border-border bg-surface/50 text-xs text-text-secondary">
              请至少选择 2 台节点以叠加对比曲线
            </div>
          ) : loading ? (
            <div className="flex h-[260px] items-center justify-center rounded-lg border border-border bg-surface/50 text-xs text-text-secondary">
              正在加载对比时序数据...
            </div>
          ) : (
            <AreaChart
              height={280}
              maxY={isNet ? undefined : 100}
              formatValue={isNet ? (v) => formatBytes(v, true) : undefined}
              series={chartSeries}
            />
          )}

          {/* 图例与均值/峰值 */}
          {stats.length >= 2 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {stats.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between rounded-md border border-border bg-surface px-3 py-2 text-xs"
                >
                  <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-2 font-mono-num text-[11px]">
                    <Badge variant="secondary" className="bg-card px-1.5 py-0 font-normal">
                      均值 {formatVal(s.avg)}
                    </Badge>
                    <Badge variant="outline" className="px-1.5 py-0 font-normal text-text-secondary">
                      峰值 {formatVal(s.max)}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

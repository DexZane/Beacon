import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Table2 } from "lucide-react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import {
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
} from "@/components/ui/disclosure";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useI18n } from "../i18n";
import {
  type ChartThreshold,
  getSeriesSchemaKey,
  getThresholdKey,
  resolveSeriesDashPattern,
} from "../utils/areaChart";
import { formatShortTime } from "../utils/format";
import {
  getChartNavigationState,
  panChartRange,
  zoomChartRange,
  type ChartXRange,
} from "../utils/viewportNavigation";
import { ErrorBoundary } from "./ErrorBoundary";
import { SeriesLineSwatch } from "./SeriesLineSwatch";
import { ViewportNavigationControls } from "./ViewportNavigationControls";

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  dashPattern?: number[];
  points: Array<{ ts: number; value: number | null }>;
}

interface AreaChartProps {
  series: ChartSeries[];
  height?: number;
  unit?: string;
  maxY?: number;
  formatValue?: (v: number) => string;
  syncKey?: string;
  activeIndex?: number | null;
  onActiveIndexChange?: (idx: number | null) => void;
  onPinIndex?: (idx: number) => void;
  threshold?: ChartThreshold;
  ariaLabel?: string;
  summary?: string;
}

function resolveColor(input: string, el: HTMLElement | null, fallback: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith("var(")) return trimmed || fallback;
  const match = /^var\(\s*(--[^,\s)]+)/.exec(trimmed);
  if (!match || !el) return fallback;
  const computed = getComputedStyle(el).getPropertyValue(match[1]).trim();
  return computed || fallback;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

function normalizeTs(ts: number): number {
  return ts > 1_000_000_000_000 ? Math.floor(ts / 1000) : Math.floor(ts);
}

interface AreaChartDataTableProps {
  aligned: { xs: number[]; ys: Array<Array<number | null>> };
  series: ChartSeries[];
  fmtVal: (v: number) => string;
  caption: string;
  timeLabel: string;
}

const AreaChartDataTable = memo(function AreaChartDataTable({
  aligned,
  series,
  fmtVal,
  caption,
  timeLabel,
}: AreaChartDataTableProps) {
  return (
    <div className="rounded-lg border border-border bg-card/60">
      <Table
        scrollable
        containerAriaLabel={caption}
        containerClassName="max-h-56 overflow-y-auto"
        className="text-xs"
      >
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader className="sticky top-0 z-10 bg-surface/95 backdrop-blur-xs">
          <TableRow>
            <TableHead scope="col" className="h-8 px-2.5 text-[11px] text-muted-foreground">
              {timeLabel}
            </TableHead>
            {series.map((s) => (
              <TableHead
                key={s.id}
                scope="col"
                className="h-8 px-2.5 text-right text-[11px] text-muted-foreground"
              >
                {s.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {aligned.xs.map((ts, idx) => (
            <TableRow key={ts}>
              <TableCell className="px-2.5 py-1.5 font-mono-num text-[11px] text-muted-foreground">
                {formatShortTime(ts)}
              </TableCell>
              {series.map((s, si) => {
                const val = aligned.ys[si]?.[idx] ?? null;
                return (
                  <TableCell
                    key={s.id}
                    className="px-2.5 py-1.5 text-right font-mono-num text-[11px] text-foreground"
                  >
                    {val === null ? "—" : fmtVal(val)}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
});

export const AreaChart = memo(function AreaChart(props: AreaChartProps) {
  return (
    <ErrorBoundary label="趋势图表" compact>
      <AreaChartInner {...props} />
    </ErrorBoundary>
  );
});

function AreaChartInner({
  series,
  height = 172,
  unit = "",
  maxY,
  formatValue,
  syncKey,
  activeIndex,
  onActiveIndexChange,
  onPinIndex,
  threshold,
  ariaLabel,
  summary,
}: AreaChartProps) {
  const { t, locale } = useI18n();
  const summaryId = useId();
  const instructionsId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  const plotWrapRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const onActiveIndexChangeRef = useRef(onActiveIndexChange);
  const onPinIndexRef = useRef(onPinIndex);
  const isExternalCursorRef = useRef(false);
  const lastCursorIdxRef = useRef<number | null>(null);
  const lastCommittedHoverRef = useRef<{ idx: number; left: number; top: number } | null>(null);
  const lastNotifiedIdxRef = useRef<number | null>(null);
  const cursorRafRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<{ idx: number; left: number; top: number } | null>(null);
  const tooltipLeaveTimerRef = useRef<number | null>(null);
  const isTooltipHoveredRef = useRef(false);
  const isZoomedRef = useRef(false);
  onActiveIndexChangeRef.current = onActiveIndexChange;
  onPinIndexRef.current = onPinIndex;
  const [themeTick, setThemeTick] = useState(0);
  const [isTouchMode, setIsTouchMode] = useState(false);
  const [xRange, setXRange] = useState<ChartXRange | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const [tableOpen, setTableOpen] = useState(false);
  const [hoverData, setHoverData] = useState<{
    ts: number;
    left: number;
    top: number;
    values: Array<{
      id: string;
      label: string;
      color: string;
      dashPattern?: number[];
      value: number | null;
    }>;
  } | null>(null);

  const fmtVal = useMemo(() => {
    return (
      formatValue ??
      ((v: number) => `${v.toFixed(v >= 100 ? 0 : 1)}${unit ? ` ${unit}` : ""}`)
    );
  }, [formatValue, unit]);

  const fmtValRef = useRef(fmtVal);
  fmtValRef.current = fmtVal;

  const cancelPendingCursorRaf = useCallback(() => {
    if (cursorRafRef.current !== null) {
      cancelAnimationFrame(cursorRafRef.current);
      cursorRafRef.current = null;
    }
    pendingCursorRef.current = null;
  }, []);

  const cancelTooltipLeaveTimer = useCallback(() => {
    if (tooltipLeaveTimerRef.current !== null) {
      window.clearTimeout(tooltipLeaveTimerRef.current);
      tooltipLeaveTimerRef.current = null;
    }
  }, []);

  const clearHoverImmediate = useCallback(() => {
    cancelPendingCursorRaf();
    cancelTooltipLeaveTimer();
    isTooltipHoveredRef.current = false;
    lastCursorIdxRef.current = null;
    lastCommittedHoverRef.current = null;
    setHoverData(null);
    if (lastNotifiedIdxRef.current !== null) {
      lastNotifiedIdxRef.current = null;
      onActiveIndexChangeRef.current?.(null);
    }
  }, [cancelPendingCursorRaf, cancelTooltipLeaveTimer]);

  const dismissHover = useCallback(() => {
    clearHoverImmediate();
    const plot = plotRef.current;
    if (plot) {
      isExternalCursorRef.current = true;
      plot.setCursor({ left: -10, top: -10 });
      isExternalCursorRef.current = false;
    }
  }, [clearHoverImmediate]);

  const scheduleTooltipClear = useCallback(() => {
    cancelTooltipLeaveTimer();
    tooltipLeaveTimerRef.current = window.setTimeout(() => {
      tooltipLeaveTimerRef.current = null;
      if (isTooltipHoveredRef.current) return;
      clearHoverImmediate();
    }, 150);
  }, [cancelTooltipLeaveTimer, clearHoverImmediate]);

  useEffect(() => {
    return () => {
      cancelPendingCursorRaf();
      cancelTooltipLeaveTimer();
    };
  }, [cancelPendingCursorRaf, cancelTooltipLeaveTimer]);

  useEffect(() => {
    if (!hoverData) return;
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      dismissHover();
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [dismissHover, hoverData]);

  // Watch html.dark, data-design & data-palette changes so Canvas colors repaint cleanly on theme/palette switch.
  useEffect(() => {
    const root = document.documentElement;
    const obs = new MutationObserver(() => setThemeTick((t) => t + 1));
    obs.observe(root, { attributes: true, attributeFilter: ["class", "data-design", "data-palette"] });
    return () => obs.disconnect();
  }, []);

  const aligned = useMemo(() => {
    const tsSet = new Set<number>();
    const perSeries = series.map((s) => {
      const m = new Map<number, number | null>();
      for (const p of s.points) {
        const t = normalizeTs(p.ts);
        tsSet.add(t);
        m.set(t, p.value);
      }
      return m;
    });
    const xs = Array.from(tsSet).sort((a, b) => a - b);
    const ys: Array<Array<number | null>> = perSeries.map((m) =>
      xs.map((t) => (m.has(t) ? (m.get(t) ?? null) : null)),
    );
    const hasAnyValue = ys.some((arr) => arr.some((v) => v !== null));
    return { xs, ys, hasAnyValue };
  }, [series]);

  const { computedAriaLabel, computedSummary } = useMemo(() => {
    const isEn = locale === "en-US";
    const seriesNames = series.map((s) => s.label).filter(Boolean);
    const baseTitle =
      ariaLabel?.trim() ||
      (seriesNames.length > 0
        ? isEn
          ? `${seriesNames.join(" / ")} trend chart`
          : `${seriesNames.join(" / ")} 趋势图`
        : t("chart.defaultTitle"));

    if (aligned.xs.length === 0 || !aligned.hasAnyValue) {
      const noDataText = t("chart.noData");
      return {
        computedAriaLabel: isEn
          ? `${baseTitle} (${noDataText})`
          : `${baseTitle}（${noDataText}）`,
        computedSummary: summary?.trim() || noDataText,
      };
    }

    const statParts: string[] = [];
    for (let si = 0; si < series.length; si++) {
      const ys = aligned.ys[si];
      if (!ys) continue;
      let min = Infinity;
      let max = -Infinity;
      let latest: number | null = null;
      for (let i = 0; i < ys.length; i++) {
        const v = ys[i];
        if (typeof v === "number" && Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
          latest = v;
        }
      }
      if (latest !== null && Number.isFinite(min) && Number.isFinite(max)) {
        statParts.push(
          isEn
            ? `${series[si].label}: latest ${fmtVal(latest)}, min ${fmtVal(min)}, max ${fmtVal(max)}`
            : `${series[si].label} 最新 ${fmtVal(latest)}，最小 ${fmtVal(min)}，最大 ${fmtVal(max)}`,
        );
      }
    }

    const statsText = statParts.join(isEn ? "; " : "；");
    const fullAriaLabel = statsText
      ? isEn
        ? `${baseTitle}. ${statsText}`
        : `${baseTitle}：${statsText}`
      : baseTitle;

    if (summary?.trim()) {
      return {
        computedAriaLabel: fullAriaLabel,
        computedSummary: summary.trim(),
      };
    }

    const startTime = formatShortTime(aligned.xs[0]);
    const endTime = formatShortTime(aligned.xs[aligned.xs.length - 1]);
    const thresholdNote = threshold
      ? isEn
        ? ` Threshold: ${threshold.label ? `${threshold.label} ` : ""}${fmtVal(threshold.value)}.`
        : ` 阈值：${threshold.label ? `${threshold.label} ` : ""}${fmtVal(threshold.value)}。`
      : "";
    const autoSummary = isEn
      ? `${baseTitle} from ${startTime} to ${endTime} (${aligned.xs.length} samples). ${statsText}.${thresholdNote}`
      : `${baseTitle}，时间范围 ${startTime} 至 ${endTime}，共 ${aligned.xs.length} 条采样。${statsText}。${thresholdNote}`;

    return {
      computedAriaLabel: fullAriaLabel,
      computedSummary: autoSummary.trim(),
    };
  }, [aligned, ariaLabel, fmtVal, locale, series, summary, t, threshold]);

  const alignedRef = useRef(aligned);
  alignedRef.current = aligned;
  const seriesRef = useRef(series);
  seriesRef.current = series;
  const thresholdRef = useRef(threshold);
  thresholdRef.current = threshold;
  const lastAppliedAlignedRef = useRef<typeof aligned | null>(null);
  const lastAppliedFmtValRef = useRef<typeof fmtVal | null>(null);

  const hasData = aligned.xs.length > 0 && aligned.hasAnyValue;
  const seriesSchemaKey = getSeriesSchemaKey(series);
  const thresholdKey = getThresholdKey(threshold);

  useEffect(() => {
    const wrap = plotWrapRef.current;
    const host = hostRef.current;
    if (!wrap || !host) return;

    if (plotRef.current) {
      plotRef.current.destroy();
      plotRef.current = null;
    }

    if (!hasData) {
      isZoomedRef.current = false;
      setXRange(null);
      setHoverData(null);
      lastAppliedAlignedRef.current = null;
      lastAppliedFmtValRef.current = null;
      return;
    }

    const currentAligned = alignedRef.current;
    const currentSeries = seriesRef.current;
    const currentThreshold = thresholdRef.current;

    const styles = getComputedStyle(host);
    const axisFont = '500 11px "Times New Roman", Times, ui-monospace, Menlo, monospace';
    const fgMuted = styles.getPropertyValue("--muted-fg").trim() || "#3b404c";
    const gridStroke = styles.getPropertyValue("--border").trim() || "rgba(15, 23, 42, 0.16)";
    const thresholdColorDefault =
      styles.getPropertyValue("--error").trim() || "#be123c";
    const resolvedThresholdColor = currentThreshold?.color
      ? resolveColor(currentThreshold.color, host, thresholdColorDefault)
      : thresholdColorDefault;
    const chart1Fallback = styles.getPropertyValue("--chart-1").trim() || "#1e40af";
    const chart2Fallback = styles.getPropertyValue("--chart-2").trim() || "#047857";

    const suppressAreaFill = currentSeries.length >= 3;
    const resolvedSeries = currentSeries.map((s, idx) => ({
      id: s.id,
      label: s.label,
      color: s.color,
      dashed: s.dashed,
      resolvedDash: resolveSeriesDashPattern(currentSeries, idx),
      resolvedColor: resolveColor(
        s.color,
        host,
        idx === 0 ? chart1Fallback : chart2Fallback,
      ),
    }));

    const data: uPlot.AlignedData = [currentAligned.xs, ...currentAligned.ys] as uPlot.AlignedData;

    const width = Math.max(240, Math.floor(wrap.clientWidth || 640));
    const syncGroup = syncKey ? uPlot.sync(syncKey) : null;

    const opts: uPlot.Options = {
      width,
      height,
      padding: [10, 12, 0, 4],
      legend: { show: false },
      cursor: {
        drag: { x: true, y: false, uni: 50 },
        ...(syncGroup ? { sync: { key: syncGroup.key } } : {}),
        points: {
          size: 7,
          width: 2,
          fill: (_u, si) => resolvedSeries[si - 1]?.resolvedColor ?? chart1Fallback,
          stroke: styles.getPropertyValue("--card").trim() || "#ffffff",
        },
      },
      scales: {
        x: { time: true },
        y: {
          auto: true,
          range: (_u, min, max) => {
            const lo = Math.min(0, min);
            let hi = maxY !== undefined ? Math.max(maxY, max) : max * 1.1;
            if (currentThreshold && currentThreshold.value > hi) {
              hi = currentThreshold.value * 1.08;
            }
            if (hi <= lo) hi = lo + 10;
            return [lo, hi];
          },
        },
      },
      axes: [
        {
          stroke: fgMuted,
          grid: { stroke: gridStroke, width: 1 },
          ticks: { stroke: gridStroke, width: 1, size: 4 },
          font: axisFont,
          values: (_u, splits) => splits.map((v) => formatShortTime(v)),
        },
        {
          stroke: fgMuted,
          size: width < 400 ? 44 : 54,
          grid: { stroke: gridStroke, width: 1 },
          ticks: { show: false },
          font: axisFont,
          values: (_u, splits) => splits.map((v) => fmtValRef.current(v)),
        },
      ],
      series: [
        {},
        ...resolvedSeries.map((s) => ({
          label: s.label,
          stroke: s.resolvedColor,
          width: 1.75,
          spanGaps: false,
          dash: s.resolvedDash,
          fill:
            suppressAreaFill || s.dashed
              ? undefined
              : (u: uPlot) => {
                  const bbox = u.bbox;
                  const grad = u.ctx.createLinearGradient(
                    0,
                    bbox.top,
                    0,
                    bbox.top + bbox.height,
                  );
                  grad.addColorStop(0, hexToRgba(s.resolvedColor, 0.18));
                  grad.addColorStop(1, hexToRgba(s.resolvedColor, 0.01));
                  return grad;
                },
        })),
      ],
      hooks: {
        draw: [
          (u) => {
            if (!currentThreshold) return;
            const yPos = u.valToPos(currentThreshold.value, "y", true);
            const { left, top, width: bw, height: bh } = u.bbox;
            if (yPos < top || yPos > top + bh) return;
            const ctx = u.ctx;
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1;
            ctx.strokeStyle = resolvedThresholdColor;
            ctx.moveTo(left, yPos);
            ctx.lineTo(left + bw, yPos);
            ctx.stroke();
            if (currentThreshold.label) {
              ctx.font = axisFont;
              ctx.fillStyle = resolvedThresholdColor;
              ctx.textAlign = "right";
              ctx.fillText(currentThreshold.label, left + bw - 4, Math.max(top + 10, yPos - 4));
            }
            ctx.restore();
          },
        ],
        setScale: [
          (u, key) => {
            if (key !== "x") return;
            const xMin = u.scales.x.min;
            const xMax = u.scales.x.max;
            const xs = alignedRef.current.xs;
            const fullMin = xs[0];
            const fullMax = xs[xs.length - 1];
            if (
              typeof xMin === "number" &&
              typeof xMax === "number" &&
              typeof fullMin === "number" &&
              typeof fullMax === "number"
            ) {
              const zoomed = xMin > fullMin + 0.5 || xMax < fullMax - 0.5;
              isZoomedRef.current = zoomed;
              setXRange(zoomed ? { min: xMin, max: xMax } : null);
            }
          },
        ],
        setCursor: [
          (u) => {
            const latestAligned = alignedRef.current;
            const idx = u.cursor.idx;
            if (idx === null || idx === undefined || idx < 0 || idx >= latestAligned.xs.length) {
              cancelPendingCursorRaf();
              if (isExternalCursorRef.current) {
                lastCursorIdxRef.current = null;
                lastCommittedHoverRef.current = null;
                setHoverData(null);
                return;
              }
              if (isTooltipHoveredRef.current) {
                return;
              }
              if (
                lastCursorIdxRef.current !== null ||
                lastCommittedHoverRef.current !== null ||
                lastNotifiedIdxRef.current !== null
              ) {
                scheduleTooltipClear();
              }
              return;
            }
            cancelTooltipLeaveTimer();
            lastCursorIdxRef.current = idx;
            if (isExternalCursorRef.current) {
              cancelPendingCursorRaf();
              lastCommittedHoverRef.current = null;
              setHoverData(null);
              return;
            }
            const cx = u.cursor.left ?? 0;
            const cy = u.cursor.top ?? 0;
            const left = Math.round(Math.min(Math.max(8, cx + 12), Math.max(8, u.width - 170)));
            const top = Math.round(Math.min(Math.max(6, cy - 12), Math.max(6, u.height - 64)));
            const committed = lastCommittedHoverRef.current;
            if (
              pendingCursorRef.current === null &&
              committed !== null &&
              committed.idx === idx &&
              committed.left === left &&
              committed.top === top
            ) {
              return;
            }
            pendingCursorRef.current = { idx, left, top };
            if (cursorRafRef.current !== null) return;
            cursorRafRef.current = requestAnimationFrame(() => {
              cursorRafRef.current = null;
              const pending = pendingCursorRef.current;
              pendingCursorRef.current = null;
              if (!pending) return;
              const currentAlignedNow = alignedRef.current;
              if (pending.idx < 0 || pending.idx >= currentAlignedNow.xs.length) return;
              const prevCommitted = lastCommittedHoverRef.current;
              if (
                prevCommitted &&
                prevCommitted.idx === pending.idx &&
                prevCommitted.left === pending.left &&
                prevCommitted.top === pending.top
              ) {
                return;
              }
              lastCommittedHoverRef.current = pending;
              if (lastNotifiedIdxRef.current !== pending.idx) {
                lastNotifiedIdxRef.current = pending.idx;
                onActiveIndexChangeRef.current?.(pending.idx);
              }
              setHoverData({
                ts: currentAlignedNow.xs[pending.idx],
                left: pending.left,
                top: pending.top,
                values: resolvedSeries.map((s, si) => ({
                  id: s.id,
                  label: s.label,
                  color: s.resolvedColor,
                  dashPattern: s.resolvedDash,
                  value: currentAlignedNow.ys[si]?.[pending.idx] ?? null,
                })),
              });
            });
          },
        ],
      },
    };

    isZoomedRef.current = false;
    setXRange(null);

    const plot = new uPlot(opts, data, wrap);
    if (syncGroup) {
      syncGroup.sub(plot);
    }
    plotRef.current = plot;
    lastCursorIdxRef.current = null;
    lastAppliedAlignedRef.current = currentAligned;
    lastAppliedFmtValRef.current = fmtValRef.current;

    const ro = new ResizeObserver(() => {
      if (!plotWrapRef.current || !plotRef.current) return;
      const nextW = Math.max(240, Math.floor(plotWrapRef.current.clientWidth));
      plotRef.current.setSize({ width: nextW, height });
    });
    ro.observe(wrap);

    return () => {
      cancelPendingCursorRaf();
      cancelTooltipLeaveTimer();
      ro.disconnect();
      if (syncGroup) {
        syncGroup.unsub(plot);
      }
      plot.destroy();
      plotRef.current = null;
      lastCursorIdxRef.current = null;
      lastCommittedHoverRef.current = null;
      lastNotifiedIdxRef.current = null;
      lastAppliedAlignedRef.current = null;
      lastAppliedFmtValRef.current = null;
    };
  }, [
    cancelPendingCursorRaf,
    cancelTooltipLeaveTimer,
    hasData,
    height,
    maxY,
    scheduleTooltipClear,
    seriesSchemaKey,
    syncKey,
    themeTick,
    thresholdKey,
  ]);

  // Update uPlot data in place when only data points change, preserving active zoom scales.
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot || !hasData) return;
    if (lastAppliedAlignedRef.current === aligned) return;
    lastAppliedAlignedRef.current = aligned;

    const data: uPlot.AlignedData = [aligned.xs, ...aligned.ys] as uPlot.AlignedData;
    const xMin = plot.scales.x.min;
    const xMax = plot.scales.x.max;
    const hasOverlappingZoom =
      isZoomedRef.current &&
      typeof xMin === "number" &&
      typeof xMax === "number" &&
      aligned.xs.length > 0 &&
      xMax >= aligned.xs[0] &&
      xMin <= aligned.xs[aligned.xs.length - 1];

    if (hasOverlappingZoom) {
      plot.setData(data, false);
      plot.setScale("x", { min: xMin, max: xMax });
    } else {
      if (isZoomedRef.current) {
        isZoomedRef.current = false;
        setXRange(null);
      }
      plot.setData(data, true);
    }
  }, [aligned, hasData]);

  // Recalculate y-axis labels when the value formatter changes without recreating uPlot.
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    if (lastAppliedFmtValRef.current === fmtVal) return;
    lastAppliedFmtValRef.current = fmtVal;
    plot.redraw(false, true);
  }, [fmtVal]);

  // Sync externally scrubbed index (e.g. timeline range slider) into uPlot's crosshair cursor.
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot || aligned.xs.length === 0 || activeIndex === undefined) return;
    if (activeIndex === null) {
      if (lastCursorIdxRef.current !== null) {
        isExternalCursorRef.current = true;
        plot.setCursor({ left: -10, top: -10 });
        isExternalCursorRef.current = false;
      }
      return;
    }
    if (activeIndex < 0 || activeIndex >= aligned.xs.length) return;
    if (lastCursorIdxRef.current === activeIndex) return;
    const left = plot.valToPos(aligned.xs[activeIndex], "x");
    const yVal = aligned.ys[0]?.[activeIndex];
    const top =
      typeof yVal === "number"
        ? plot.valToPos(yVal, "y")
        : Math.round(height / 2);
    if (!Number.isFinite(left)) return;
    isExternalCursorRef.current = true;
    plot.setCursor({ left, top: Number.isFinite(top) ? top : 0 });
    isExternalCursorRef.current = false;
  }, [activeIndex, aligned, height]);

  const applyXScale = useCallback(
    (min: number, max: number) => {
      const plot = plotRef.current;
      if (!plot) return;
      if (syncKey) {
        const group = uPlot.sync(syncKey);
        if (group.plots.length > 0) {
          for (const p of group.plots) {
            p.setScale("x", { min, max });
          }
          return;
        }
      }
      plot.setScale("x", { min, max });
    },
    [syncKey],
  );

  const announceChartRange = useCallback(
    (min: number, max: number, isReset: boolean) => {
      const xs = alignedRef.current.xs;
      if (xs.length < 2) return;
      const fullMin = xs[0];
      const fullMax = xs[xs.length - 1];
      const start = formatShortTime(min);
      const end = formatShortTime(max);
      if (isReset) {
        setLiveStatus(
          t("chart.status.reset")
            .replace("{start}", start)
            .replace("{end}", end),
        );
        return;
      }
      const nav = getChartNavigationState({ min, max }, fullMin, fullMax, xs.length);
      setLiveStatus(
        t("chart.status.range")
          .replace("{start}", start)
          .replace("{end}", end)
          .replace("{zoom}", String(nav.zoomPercent)),
      );
    },
    [t],
  );

  const getCurrentXRange = useCallback((): ChartXRange | null => {
    const xs = alignedRef.current.xs;
    if (xs.length < 2) return null;
    const fullMin = xs[0];
    const fullMax = xs[xs.length - 1];
    const plot = plotRef.current;
    const curMin = plot?.scales.x.min;
    const curMax = plot?.scales.x.max;
    return {
      min: typeof curMin === "number" && Number.isFinite(curMin) ? curMin : fullMin,
      max: typeof curMax === "number" && Number.isFinite(curMax) ? curMax : fullMax,
    };
  }, []);

  const zoomChart = useCallback(
    (direction: "in" | "out") => {
      const xs = alignedRef.current.xs;
      const current = getCurrentXRange();
      if (!current || xs.length < 2) return;
      const fullMin = xs[0];
      const fullMax = xs[xs.length - 1];
      const next = zoomChartRange(current, direction, fullMin, fullMax, xs.length);
      applyXScale(next.min, next.max);
      const nextNav = getChartNavigationState(next, fullMin, fullMax, xs.length);
      announceChartRange(next.min, next.max, !nextNav.isZoomed);
    },
    [announceChartRange, applyXScale, getCurrentXRange],
  );

  const panChart = useCallback(
    (direction: -1 | 1) => {
      const xs = alignedRef.current.xs;
      const current = getCurrentXRange();
      if (!current || xs.length < 2) return;
      const fullMin = xs[0];
      const fullMax = xs[xs.length - 1];
      const next = panChartRange(current, direction, fullMin, fullMax);
      if (Math.abs(next.min - current.min) < 0.01 && Math.abs(next.max - current.max) < 0.01) {
        return;
      }
      applyXScale(next.min, next.max);
      announceChartRange(next.min, next.max, false);
    },
    [announceChartRange, applyXScale, getCurrentXRange],
  );

  const resetChartZoom = useCallback(() => {
    const xs = alignedRef.current.xs;
    if (xs.length < 2) return;
    const fullMin = xs[0];
    const fullMax = xs[xs.length - 1];
    applyXScale(fullMin, fullMax);
    isZoomedRef.current = false;
    setXRange(null);
    announceChartRange(fullMin, fullMax, true);
  }, [announceChartRange, applyXScale]);

  const chartNavLabels = useMemo(
    () => ({
      toolbar: t("chart.toolbar.label"),
      zoomIn: t("chart.zoomIn"),
      zoomOut: t("chart.zoomOut"),
      panLeft: t("chart.panEarlier"),
      panRight: t("chart.panLater"),
      reset: t("chart.resetZoom"),
    }),
    [t],
  );
  const handleChartZoomIn = useCallback(() => zoomChart("in"), [zoomChart]);
  const handleChartZoomOut = useCallback(() => zoomChart("out"), [zoomChart]);
  const handleChartPanLeft = useCallback(() => panChart(-1), [panChart]);
  const handleChartPanRight = useCallback(() => panChart(1), [panChart]);

  const navState = useMemo(
    () =>
      getChartNavigationState(
        xRange,
        aligned.xs[0],
        aligned.xs[aligned.xs.length - 1],
        aligned.xs.length,
      ),
    [aligned.xs, xRange],
  );

  return (
    <div ref={hostRef} className="relative w-full overflow-hidden select-none">
      {/* Touch / mobile sticky top readout bar (prevents finger occlusion) */}
      {hoverData && (
        <div
          className={`${
            isTouchMode ? "flex" : "flex sm:hidden"
          } mb-1.5 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-border bg-surface/90 px-2.5 py-1 text-[11px] backdrop-blur-sm`}
        >
          <span className="font-mono-num text-muted-foreground">
            {formatShortTime(hoverData.ts)}
          </span>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {hoverData.values.map((v) => (
              <span key={v.id} className="inline-flex items-center gap-1">
                <SeriesLineSwatch
                  color={v.color}
                  dashPattern={v.dashPattern}
                  width={16}
                  height={10}
                />
                <span className="text-muted-foreground">{v.label}</span>
                <span className="font-mono-num font-semibold text-foreground">
                  {v.value === null ? (locale === "en-US" ? "Loss" : "丢包") : fmtVal(v.value)}
                </span>
              </span>
            ))}
            {isTouchMode && (
              <button
                type="button"
                onClick={dismissHover}
                aria-label={locale === "en-US" ? "Close readout" : "关闭读数"}
                className="ml-0.5 inline-flex min-h-6 min-w-6 items-center justify-center rounded text-muted-foreground hover:bg-surface hover:text-foreground focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring"
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}

      <p id={summaryId} className="sr-only">
        {computedSummary}
      </p>
      <p id={instructionsId} className="sr-only">
        {onPinIndex ? t("chart.instructionsPin") : t("chart.instructions")}
      </p>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatus}
      </div>

      {aligned.xs.length === 0 || !aligned.hasAnyValue ? (
        <div
          role="img"
          aria-label={computedAriaLabel}
          aria-describedby={summaryId}
          className="flex items-center justify-center rounded-md border border-dashed border-border bg-surface/40 text-xs text-muted-foreground"
          style={{ height }}
        >
          {t("chart.noData")}
        </div>
      ) : (
        <>
          <div className="mb-1 flex items-center justify-end">
            <ViewportNavigationControls
              mode="1d"
              labels={chartNavLabels}
              zoomLabel={`${navState.zoomPercent}%`}
              onZoomIn={handleChartZoomIn}
              onZoomOut={handleChartZoomOut}
              onPanLeft={handleChartPanLeft}
              onPanRight={handleChartPanRight}
              onReset={resetChartZoom}
              canZoomIn={navState.canZoomIn}
              canZoomOut={navState.canZoomOut}
              canPanLeft={navState.canPanEarlier}
              canPanRight={navState.canPanLater}
              canReset={navState.canReset}
            />
          </div>
          <div
            ref={plotWrapRef}
            role={onPinIndex ? "button" : "group"}
            tabIndex={0}
            aria-roledescription={t("chart.roleDescription")}
            aria-label={
              onPinIndex
                ? locale === "en-US"
                  ? `${computedAriaLabel}. Use left or right arrow keys to select a time point, Enter or Space to pin`
                  : `${computedAriaLabel}（按左右方向键选择时间点，按回车或空格固定读数）`
                : computedAriaLabel
            }
            aria-describedby={`${summaryId} ${instructionsId}`}
            className={`relative w-full touch-pan-y rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset ${
              onPinIndex ? "cursor-pointer" : ""
            }`}
            style={{ minHeight: height }}
            onPointerDown={(e) => {
              if (e.pointerType === "touch") setIsTouchMode(true);
              else if (e.pointerType === "mouse") setIsTouchMode(false);
            }}
            onClick={
              onPinIndex
                ? () => {
                    if (lastCursorIdxRef.current !== null) {
                      onPinIndexRef.current?.(lastCursorIdxRef.current);
                    }
                  }
                : undefined
            }
            onKeyDown={(e) => {
              if (e.metaKey || e.ctrlKey || e.altKey) return;
              if (e.key === "Escape") {
                if (hoverData) {
                  e.stopPropagation();
                  dismissHover();
                }
                return;
              }
              const len = aligned.xs.length;
              if (len === 0) return;

              if (e.key === "+" || e.key === "=") {
                e.preventDefault();
                zoomChart("in");
                return;
              }
              if (e.key === "-" || e.key === "_") {
                e.preventDefault();
                zoomChart("out");
                return;
              }
              if (e.key === "0") {
                e.preventDefault();
                resetChartZoom();
                return;
              }

              if (onPinIndex) {
                if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                  e.preventDefault();
                  panChart(e.key === "ArrowLeft" ? -1 : 1);
                  return;
                }
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  const idx = lastCursorIdxRef.current ?? len - 1;
                  lastCursorIdxRef.current = idx;
                  onPinIndexRef.current?.(idx);
                  return;
                }
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const current = lastCursorIdxRef.current ?? len - 1;
                  const next =
                    e.key === "ArrowLeft"
                      ? Math.max(0, current - 1)
                      : Math.min(len - 1, current + 1);
                  lastCursorIdxRef.current = next;
                  onActiveIndexChangeRef.current?.(next);
                  const plot = plotRef.current;
                  if (plot) {
                    const left = plot.valToPos(aligned.xs[next], "x");
                    const yVal = aligned.ys[0]?.[next];
                    const top =
                      typeof yVal === "number"
                        ? plot.valToPos(yVal, "y")
                        : Math.round(height / 2);
                    if (Number.isFinite(left)) {
                      plot.setCursor({ left, top: Number.isFinite(top) ? top : 0 });
                    }
                  }
                }
                return;
              }

              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                panChart(e.key === "ArrowLeft" ? -1 : 1);
              }
            }}
            onDoubleClick={() => {
              resetChartZoom();
            }}
            onMouseEnter={() => {
              cancelTooltipLeaveTimer();
            }}
            onMouseLeave={() => {
              scheduleTooltipClear();
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                dismissHover();
              }
            }}
          />
        </>
      )}

      {/* Desktop floating tooltip */}
      {hoverData && !isTouchMode && (
        <div
          role="tooltip"
          data-chart-hover-tooltip="true"
          onMouseEnter={() => {
            isTooltipHoveredRef.current = true;
            cancelTooltipLeaveTimer();
          }}
          onMouseLeave={() => {
            isTooltipHoveredRef.current = false;
            scheduleTooltipClear();
          }}
          className="apple-glass absolute z-10 hidden min-w-[152px] rounded-xl border border-border bg-card/95 px-2.5 py-2 text-xs shadow-md backdrop-blur-md sm:block"
          style={{ left: hoverData.left, top: hoverData.top }}
        >
          <div className="mb-1 font-mono-num text-xs text-muted-foreground">
            {formatShortTime(hoverData.ts)}
          </div>
          <div className="space-y-0.5">
            {hoverData.values.map((v) => (
              <div key={v.id} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-foreground">
                  <SeriesLineSwatch
                    color={v.color}
                    dashPattern={v.dashPattern}
                    width={16}
                    height={10}
                  />
                  {v.label}
                </span>
                <span className="font-mono-num font-medium text-foreground">
                  {v.value === null ? (locale === "en-US" ? "Loss" : "丢包") : fmtVal(v.value)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* Collapsible semantic data table for screen reader & keyboard users (WCAG G92) */}
      {aligned.xs.length > 0 && aligned.hasAnyValue && (
        <Disclosure
          open={tableOpen}
          onOpenChange={setTableOpen}
          transition={{ duration: 0.2, ease: "easeInOut" }}
          className="mt-1.5 select-text"
        >
          <DisclosureTrigger>
            <button
              type="button"
              className="inline-flex min-h-6 min-w-6 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <Table2 className="size-3 shrink-0" aria-hidden="true" />
              <span>
                {tableOpen ? t("chart.table.hide") : t("chart.table.show")} ({aligned.xs.length}{" "}
                {t("chart.table.samples")})
              </span>
              <ChevronDown
                className={`size-3 shrink-0 transition-transform duration-150 ${
                  tableOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>
          </DisclosureTrigger>
          <DisclosureContent className="mt-1.5">
            {tableOpen ? (
              <AreaChartDataTable
                aligned={aligned}
                series={series}
                fmtVal={fmtVal}
                caption={ariaLabel?.trim() || t("chart.table.caption")}
                timeLabel={t("chart.table.time")}
              />
            ) : null}
          </DisclosureContent>
        </Disclosure>
      )}
    </div>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Table2 } from "lucide-react";
import uPlot from "uplot";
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
} from "../utils/areaChart";
import { formatShortTime } from "../utils/format";
import { ErrorBoundary } from "./ErrorBoundary";

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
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

export function AreaChart(props: AreaChartProps) {
  return (
    <ErrorBoundary label="趋势图表" compact>
      <AreaChartInner {...props} />
    </ErrorBoundary>
  );
}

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
  const hostRef = useRef<HTMLDivElement>(null);
  const plotWrapRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const onActiveIndexChangeRef = useRef(onActiveIndexChange);
  const onPinIndexRef = useRef(onPinIndex);
  const isExternalCursorRef = useRef(false);
  const lastCursorIdxRef = useRef<number | null>(null);
  const isZoomedRef = useRef(false);
  onActiveIndexChangeRef.current = onActiveIndexChange;
  onPinIndexRef.current = onPinIndex;
  const [themeTick, setThemeTick] = useState(0);
  const [isTouchMode, setIsTouchMode] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [hoverData, setHoverData] = useState<{
    ts: number;
    left: number;
    top: number;
    values: Array<{ id: string; label: string; color: string; value: number | null }>;
  } | null>(null);

  const fmtVal = useMemo(() => {
    return (
      formatValue ??
      ((v: number) => `${v.toFixed(v >= 100 ? 0 : 1)}${unit ? ` ${unit}` : ""}`)
    );
  }, [formatValue, unit]);

  const fmtValRef = useRef(fmtVal);
  fmtValRef.current = fmtVal;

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
      setIsZoomed(false);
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
    const chart1Fallback = styles.getPropertyValue("--chart-1").trim() || "#1e40af";
    const chart2Fallback = styles.getPropertyValue("--chart-2").trim() || "#047857";

    const resolvedSeries = currentSeries.map((s, idx) => ({
      id: s.id,
      label: s.label,
      color: s.color,
      dashed: s.dashed,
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
          dash: s.dashed ? [5, 4] : undefined,
          fill: s.dashed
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
            const tColor = currentThreshold.color
              ? resolveColor(currentThreshold.color, host, thresholdColorDefault)
              : thresholdColorDefault;
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1;
            ctx.strokeStyle = tColor;
            ctx.moveTo(left, yPos);
            ctx.lineTo(left + bw, yPos);
            ctx.stroke();
            if (currentThreshold.label) {
              ctx.font = axisFont;
              ctx.fillStyle = tColor;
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
              const zoomed = xMin > fullMin + 1 || xMax < fullMax - 1;
              isZoomedRef.current = zoomed;
              setIsZoomed(zoomed);
            }
          },
        ],
        setCursor: [
          (u) => {
            const latestAligned = alignedRef.current;
            const idx = u.cursor.idx;
            if (idx === null || idx === undefined || idx < 0 || idx >= latestAligned.xs.length) {
              lastCursorIdxRef.current = null;
              setHoverData(null);
              if (!isExternalCursorRef.current) {
                onActiveIndexChangeRef.current?.(null);
              }
              return;
            }
            lastCursorIdxRef.current = idx;
            if (isExternalCursorRef.current) {
              setHoverData(null);
              return;
            }
            onActiveIndexChangeRef.current?.(idx);
            const cx = u.cursor.left ?? 0;
            const cy = u.cursor.top ?? 0;
            const left = Math.min(Math.max(8, cx + 12), Math.max(8, u.width - 170));
            const top = Math.min(Math.max(6, cy - 12), Math.max(6, u.height - 64));
            setHoverData({
              ts: latestAligned.xs[idx],
              left,
              top,
              values: resolvedSeries.map((s, si) => ({
                id: s.id,
                label: s.label,
                color: s.resolvedColor,
                value: latestAligned.ys[si]?.[idx] ?? null,
              })),
            });
          },
        ],
      },
    };

    isZoomedRef.current = false;
    setIsZoomed(false);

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
      ro.disconnect();
      if (syncGroup) {
        syncGroup.unsub(plot);
      }
      plot.destroy();
      plotRef.current = null;
      lastCursorIdxRef.current = null;
      lastAppliedAlignedRef.current = null;
      lastAppliedFmtValRef.current = null;
    };
  }, [hasData, height, maxY, seriesSchemaKey, syncKey, themeTick, thresholdKey]);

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
        setIsZoomed(false);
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
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: v.color }}
                />
                <span className="text-muted-foreground">{v.label}</span>
                <span className="font-mono-num font-semibold text-foreground">
                  {v.value === null ? "丢包" : fmtVal(v.value)}
                </span>
              </span>
            ))}
            {isTouchMode && (
              <button
                type="button"
                onClick={() => setHoverData(null)}
                aria-label="关闭读数"
                className="ml-0.5 rounded px-1 text-muted-foreground hover:text-foreground"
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
        <div
          ref={plotWrapRef}
          role={onPinIndex ? "button" : "img"}
          tabIndex={onPinIndex ? 0 : undefined}
          aria-label={
            onPinIndex
              ? locale === "en-US"
                ? `${computedAriaLabel}. Use left or right arrow keys to select a time point, Enter or Space to pin`
                : `${computedAriaLabel}（按左右方向键选择时间点，按回车或空格固定读数）`
              : computedAriaLabel
          }
          aria-describedby={summaryId}
          className={`relative w-full touch-pan-y ${
            onPinIndex
              ? "cursor-pointer rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
              : ""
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
          onKeyDown={
            onPinIndex
              ? (e) => {
                  const len = aligned.xs.length;
                  if (len === 0) return;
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
                }
              : undefined
          }
          onDoubleClick={() => {
            if (plotRef.current && aligned.xs.length > 0) {
              plotRef.current.setScale("x", {
                min: aligned.xs[0],
                max: aligned.xs[aligned.xs.length - 1],
              });
              isZoomedRef.current = false;
              setIsZoomed(false);
            }
          }}
          onMouseLeave={() => {
            setHoverData(null);
            onActiveIndexChangeRef.current?.(null);
          }}
        />
      )}

      {isZoomed && (
        <button
          type="button"
          onClick={() => {
            if (plotRef.current && aligned.xs.length > 0) {
              plotRef.current.setScale("x", {
                min: aligned.xs[0],
                max: aligned.xs[aligned.xs.length - 1],
              });
              isZoomedRef.current = false;
              setIsZoomed(false);
            }
          }}
          className="absolute top-1.5 right-2 z-10 rounded-full border border-border bg-card/90 px-2 py-0.5 text-[11px] font-medium text-primary shadow-xs backdrop-blur-sm transition-colors hover:bg-surface"
        >
          重置缩放
        </button>
      )}

      {/* Desktop floating tooltip */}
      {hoverData && !isTouchMode && (
        <div
          className="apple-glass pointer-events-none absolute z-10 hidden min-w-[152px] rounded-xl border border-border bg-card/95 px-2.5 py-2 text-xs shadow-md backdrop-blur-md sm:block"
          style={{ left: hoverData.left, top: hoverData.top }}
        >
          <div className="mb-1 font-mono-num text-xs text-muted-foreground">
            {formatShortTime(hoverData.ts)}
          </div>
          <div className="space-y-0.5">
            {hoverData.values.map((v) => (
              <div key={v.id} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-foreground">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: v.color }}
                  />
                  {v.label}
                </span>
                <span className="font-mono-num font-medium text-foreground">
                  {v.value === null ? "丢包" : fmtVal(v.value)}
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
              className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
            <div className="rounded-lg border border-border bg-card/60">
              <Table
                containerClassName="max-h-56 overflow-y-auto"
                className="text-xs"
              >
                <TableCaption className="sr-only">
                  {ariaLabel?.trim() || t("chart.table.caption")}
                </TableCaption>
                <TableHeader className="sticky top-0 z-10 bg-surface/95 backdrop-blur-xs">
                  <TableRow>
                    <TableHead scope="col" className="h-8 px-2.5 text-[11px] text-muted-foreground">
                      {t("chart.table.time")}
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
          </DisclosureContent>
        </Disclosure>
      )}
    </div>
  );
}

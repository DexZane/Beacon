import { useEffect, useRef, useState } from "react";
import { formatShortTime } from "../utils/format";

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
}

export function AreaChart({
  series,
  height = 210,
  unit = "%",
  maxY,
  formatValue,
}: AreaChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(260, Math.round(el.clientWidth));
      setMeasuredWidth((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const firstPts = series[0]?.points ?? [];
  if (firstPts.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-lg border border-border bg-surface text-xs text-text-secondary"
        style={{ height }}
      >
        暂无时序数据
      </div>
    );
  }

  const W = measuredWidth;
  const H = height;
  const padL = 52;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = Math.max(40, W - padL - padR);
  const plotH = Math.max(40, H - padT - padB);

  const allValues = series
    .flatMap((s) => s.points.map((p) => p.value))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const computedMax =
    maxY ?? Math.max(10, (allValues.length ? Math.max(...allValues) : 100) * 1.16);

  const xAt = (i: number) =>
    padL + (firstPts.length <= 1 ? plotW / 2 : (i / (firstPts.length - 1)) * plotW);
  const yAt = (v: number) =>
    padT + plotH - (Math.max(0, Math.min(computedMax, v)) / computedMax) * plotH;

  const fmt = (v: number) => (formatValue ? formatValue(v) : `${v.toFixed(1)}${unit}`);

  const gridRatios = [0, 0.25, 0.5, 0.75, 1];
  const xTickIndices =
    firstPts.length <= 2
      ? [0, firstPts.length - 1]
      : [0, Math.floor((firstPts.length - 1) / 2), firstPts.length - 1];

  return (
    <div ref={containerRef} className="relative w-full select-none" style={{ height }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full overflow-visible rounded-lg border border-border bg-background"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(
            0,
            Math.min(1, (((e.clientX - rect.left) / rect.width) * W - padL) / plotW),
          );
          setHoverIdx(Math.round(ratio * (firstPts.length - 1)));
        }}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <defs>
          {series.map((s) => (
            <linearGradient
              key={s.id}
              id={`grad-${s.id}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={s.color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
            </linearGradient>
          ))}
        </defs>

        {gridRatios.map((r) => {
          const y = padT + plotH * (1 - r);
          const val = computedMax * r;
          const lbl = formatValue
            ? formatValue(val).replace(" ", "")
            : `${Math.round(val)}${unit}`;
          return (
            <g key={r}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="currentColor"
                strokeOpacity="0.1"
                strokeDasharray="4 4"
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="currentColor"
                fillOpacity="0.58"
                fontSize="10.5"
                className="font-mono-num"
              >
                {lbl}
              </text>
            </g>
          );
        })}

        {[...new Set(xTickIndices)].map((idx) => (
          <text
            key={idx}
            x={xAt(idx)}
            y={H - 6}
            textAnchor={
              idx === 0 ? "start" : idx === firstPts.length - 1 ? "end" : "middle"
            }
            fill="currentColor"
            fillOpacity="0.58"
            fontSize="10.5"
            className="font-mono-num"
          >
            {formatShortTime(firstPts[idx].ts)}
          </text>
        ))}

        {series.map((s, sIdx) => {
          let d = "";
          let penDown = false;
          const lossX: number[] = [];
          s.points.forEach((p, idx) => {
            const x = xAt(idx);
            if (p.value === null) {
              penDown = false;
              lossX.push(x);
            } else {
              const y = yAt(p.value);
              d += `${penDown ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)} `;
              penDown = true;
            }
          });

          const okPoints = s.points
            .map((p, idx) => ({ idx, value: p.value }))
            .filter((p): p is { idx: number; value: number } => p.value !== null);
          const areaPath =
            series.length <= 2 && sIdx <= 1 && okPoints.length > 1
              ? `${okPoints
                  .map(
                    (p, i) =>
                      `${i === 0 ? "M" : "L"} ${xAt(p.idx).toFixed(1)} ${yAt(p.value).toFixed(1)}`,
                  )
                  .join(" ")} L ${xAt(okPoints[okPoints.length - 1].idx).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xAt(okPoints[0].idx).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
              : "";

          return (
            <g key={s.id}>
              {areaPath && <path d={areaPath} fill={`url(#grad-${s.id})`} />}
              <path
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeDasharray={s.dashed ? "5 3" : undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {lossX.map((x, li) => (
                <circle
                  key={li}
                  cx={x}
                  cy={padT + plotH - 3}
                  r="2.4"
                  fill="#db2626"
                />
              ))}
            </g>
          );
        })}

        {hoverIdx !== null && firstPts[hoverIdx] && (
          <line
            x1={xAt(hoverIdx)}
            y1={padT}
            x2={xAt(hoverIdx)}
            y2={padT + plotH}
            stroke="currentColor"
            strokeOpacity="0.28"
            strokeDasharray="3 3"
          />
        )}
      </svg>

      {hoverIdx !== null && firstPts[hoverIdx] && (
        <div
          className="pointer-events-none absolute top-2.5 z-10 rounded-md border border-border bg-card/95 px-2.5 py-1.5 text-xs shadow-md backdrop-blur-sm font-mono-num"
          style={{
            left: hoverIdx > firstPts.length * 0.58 ? "10px" : undefined,
            right: hoverIdx > firstPts.length * 0.58 ? undefined : "10px",
          }}
        >
          <div className="mb-1 text-[11px] text-text-muted">
            {formatShortTime(firstPts[hoverIdx].ts)}
          </div>
          {series.map((s) => {
            const pt = s.points[hoverIdx];
            return (
              <div
                key={s.id}
                className="flex items-center justify-between gap-3 leading-5"
              >
                <span className="inline-flex items-center gap-1.5 font-sans text-text-secondary">
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.label}
                </span>
                <span className="font-semibold text-foreground">
                  {pt?.value === null || pt?.value === undefined
                    ? "超时丢包"
                    : fmt(pt.value)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

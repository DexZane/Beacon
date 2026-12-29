export interface ChartSeriesMeta {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  dashPattern?: ReadonlyArray<number>;
}

/**
 * Deterministic 6-pattern stroke dash palette for multi-series charts so
 * overlaid curves remain distinguishable without relying on color alone
 * (WCAG 2.2 SC 1.4.1).
 */
export const CHART_DASH_PATTERNS: ReadonlyArray<ReadonlyArray<number>> = [
  [],
  [8, 4],
  [2, 3],
  [8, 3, 2, 3],
  [12, 3, 2, 3, 2, 3],
  [4, 3],
];

/**
 * Resolves the effective Canvas/SVG dash array for a series at `index`.
 * - Explicit `dashPattern` always takes precedence (`[]` forces solid).
 * - Legacy `dashed: true` maps to `[5, 4]` for backward compatibility.
 * - Multi-series charts (`series.length > 1`) auto-assign `CHART_DASH_PATTERNS`.
 */
export function resolveSeriesDashPattern(
  series: ReadonlyArray<Pick<ChartSeriesMeta, "dashed" | "dashPattern">>,
  index: number,
): number[] | undefined {
  const item = series[index];
  if (!item) return undefined;
  if (item.dashPattern !== undefined) {
    return item.dashPattern.length > 0 ? [...item.dashPattern] : undefined;
  }
  if (item.dashed) {
    return [5, 4];
  }
  if (series.length > 1) {
    const preset = CHART_DASH_PATTERNS[index % CHART_DASH_PATTERNS.length];
    return preset.length > 0 ? [...preset] : undefined;
  }
  return undefined;
}

export interface ChartThreshold {
  value: number;
  label?: string;
  color?: string;
}

export interface AreaChartStructureParams {
  series: ReadonlyArray<ChartSeriesMeta>;
  hasData: boolean;
  height: number;
  maxY?: number;
  syncKey?: string;
  themeTick: number;
  threshold?: ChartThreshold;
}

/**
 * Computes a deterministic primitive key from series structural metadata
 * (`id`, `label`, `color`, `dashed`, `dashPattern`) while ignoring time-series point arrays.
 */
export function getSeriesSchemaKey(series: ReadonlyArray<ChartSeriesMeta>): string {
  return JSON.stringify(
    series.map((s) => [
      s.id,
      s.label,
      s.color,
      Boolean(s.dashed),
      s.dashPattern ? [...s.dashPattern] : null,
    ]),
  );
}

/**
 * Computes a deterministic primitive key for an optional threshold overlay.
 */
export function getThresholdKey(threshold?: ChartThreshold): string {
  if (!threshold) return "";
  return JSON.stringify([threshold.value, threshold.label ?? "", threshold.color ?? ""]);
}

/**
 * Computes the combined structural key that determines whether uPlot must be
 * destroyed and recreated versus updated in place via `setData` / `redraw`.
 */
export function getAreaChartStructureKey(params: AreaChartStructureParams): string {
  return JSON.stringify([
    params.hasData,
    params.height,
    params.maxY ?? null,
    params.syncKey ?? "",
    params.themeTick,
    getSeriesSchemaKey(params.series),
    getThresholdKey(params.threshold),
  ]);
}

export interface ChartSeriesMeta {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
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
 * (`id`, `label`, `color`, `dashed`) while ignoring time-series point arrays.
 */
export function getSeriesSchemaKey(series: ReadonlyArray<ChartSeriesMeta>): string {
  return JSON.stringify(
    series.map((s) => [s.id, s.label, s.color, Boolean(s.dashed)]),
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

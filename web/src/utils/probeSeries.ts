import type { ActivityPoint } from "../components/ui/react-bits/ActivityRibbon";
import type { ProbeMatrixItem } from "../types/contract";

export const EMPTY_ACTIVITY_SERIES: ActivityPoint[] = [];

export const formatLatencyValue = (v: number): string => `${Math.round(v)}`;

const MAX_DATE_MS = 8_640_000_000_000_000;

const probeTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
});

function formatProbeTimestamp(tsSeconds: number): string {
  const ms = tsSeconds * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) {
    return "Invalid Date";
  }
  return probeTimeFormatter.format(ms);
}

export function buildProbeMatrixSeriesMap(
  matrixRows: readonly ProbeMatrixItem[],
): Map<string, ActivityPoint[]> {
  const map = new Map<string, ActivityPoint[]>();
  for (const row of matrixRows) {
    map.set(
      row.node_id,
      (row.points ?? []).map((pt) => ({
        label: formatProbeTimestamp(pt.ts),
        value: pt.latency_ms,
        timeout: pt.latency_ms < 0,
      })),
    );
  }
  return map;
}

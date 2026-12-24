import type { ActivityPoint } from "../components/ui/react-bits/ActivityRibbon";
import type { ProbeMatrixItem } from "../types/contract";

export const EMPTY_ACTIVITY_SERIES: ActivityPoint[] = [];

export const formatLatencyValue = (v: number): string => `${Math.round(v)}`;

export function buildProbeMatrixSeriesMap(
  matrixRows: readonly ProbeMatrixItem[],
): Map<string, ActivityPoint[]> {
  const map = new Map<string, ActivityPoint[]>();
  for (const row of matrixRows) {
    map.set(
      row.node_id,
      (row.points ?? []).map((pt) => ({
        label: new Date(pt.ts * 1000).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
        value: pt.latency_ms,
        timeout: pt.latency_ms < 0,
      })),
    );
  }
  return map;
}

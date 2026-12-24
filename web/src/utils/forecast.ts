import type { NodeItem } from "../types/contract";

export interface TrafficForecast {
  cycleStart: number;
  cycleEnd: number;
  daysElapsed: number;
  daysRemaining: number;
  dailyAvgBytes: number;
  projectedBytes: number;
  projectedPct: number;
  daysUntilExhausted: number; // -1 表示不限量或当前速率为 0
  willExceed: boolean;
}

const CURRENCY_TO_CNY: Record<string, number> = {
  CNY: 1,
  USD: 7.25,
  EUR: 7.85,
  HKD: 0.93,
  JPY: 0.048,
  GBP: 9.2,
};

function clampResetDay(day: number): number {
  if (!Number.isFinite(day) || day < 1) return 1;
  if (day > 28) return 28;
  return Math.round(day);
}

export function computeTrafficForecast(
  usedBytes: number,
  limitBytes: number,
  resetDay: number,
  nowMs = Date.now(),
): TrafficForecast {
  const used = Math.max(0, Number.isFinite(usedBytes) ? usedBytes : 0);
  const limit = Math.max(0, Number.isFinite(limitBytes) ? limitBytes : 0);
  const rd = clampResetDay(resetDay);
  const now = new Date(nowMs);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();

  const startDate =
    d < rd
      ? new Date(Date.UTC(y, m - 1, rd, 0, 0, 0))
      : new Date(Date.UTC(y, m, rd, 0, 0, 0));
  const endDate = new Date(
    Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, rd, 0, 0, 0),
  );

  const totalDays = Math.max(1, (endDate.getTime() - startDate.getTime()) / 86400000);
  const elapsedDays = Math.max(0, (nowMs - startDate.getTime()) / 86400000);
  const daysRemaining = Math.max(0, (endDate.getTime() - nowMs) / 86400000);

  const effectiveDays = Math.max(1 / 24, elapsedDays);
  const dailyAvgBytes = used / effectiveDays;
  const projectedBytes = dailyAvgBytes * totalDays;

  let projectedPct = 0;
  let daysUntilExhausted = -1;
  let willExceed = false;

  if (limit > 0) {
    projectedPct = Math.round((projectedBytes / limit) * 1000) / 10;
    willExceed = projectedBytes > limit;
    if (used >= limit) {
      daysUntilExhausted = 0;
    } else if (dailyAvgBytes > 0) {
      daysUntilExhausted = Math.round(((limit - used) / dailyAvgBytes) * 10) / 10;
    }
  }

  return {
    cycleStart: Math.floor(startDate.getTime() / 1000),
    cycleEnd: Math.floor(endDate.getTime() / 1000),
    daysElapsed: Math.round(elapsedDays * 10) / 10,
    daysRemaining: Math.round(daysRemaining * 10) / 10,
    dailyAvgBytes: Math.round(dailyAvgBytes),
    projectedBytes: Math.round(projectedBytes),
    projectedPct,
    daysUntilExhausted,
    willExceed,
  };
}

export interface CurrencyCostItem {
  currency: string;
  monthly: number;
  yearly: number;
}

export interface ExpiringNodeItem {
  node: NodeItem;
  daysLeft: number;
  expired: boolean;
}

export interface ForecastWarningItem {
  node: NodeItem;
  forecast: TrafficForecast;
}

export interface StaticBillingSummary {
  pricedNodeCount: number;
  monthlyCnyTotal: number;
  yearlyCnyTotal: number;
  byCurrency: CurrencyCostItem[];
  expiringSoon: ExpiringNodeItem[];
}

export interface BillingSummary extends StaticBillingSummary {
  trafficWarnings: ForecastWarningItem[];
}

export interface ForecastCacheEntry {
  quotaUsed: number;
  trafficLimit: number;
  trafficResetDay: number;
  nowMs: number;
  forecast: TrafficForecast;
}

export type TrafficForecastCache = Map<string, ForecastCacheEntry>;

const FORECAST_CACHE_TTL_MS = 60_000;

export function computeStaticBillingKey(nodes: readonly NodeItem[]): string {
  let out = "";
  for (const n of nodes) {
    out += `${n.id}\x1f${n.name}\x1f${n.region}\x1f${n.price ?? ""}\x1f${n.currency ?? ""}\x1f${n.billing_cycle ?? ""}\x1f${n.expired_at ?? ""}\x1f${n.auto_renew ? 1 : 0}\x1e`;
  }
  return out;
}

export function computeTrafficQuotaKey(nodes: readonly NodeItem[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.traffic_limit > 0) {
      out += `${n.id}\x1f${n.name}\x1f${n.quota_used}\x1f${n.quota_pct}\x1f${n.traffic_limit}\x1f${n.traffic_reset_day}\x1e`;
    }
  }
  return out;
}

export function computeCachedTrafficForecast(
  node: Pick<NodeItem, "id" | "quota_used" | "traffic_limit" | "traffic_reset_day">,
  nowMs = Date.now(),
  cache?: TrafficForecastCache,
): TrafficForecast {
  const resetDay = node.traffic_reset_day || 1;
  if (cache) {
    const cached = cache.get(node.id);
    if (
      cached &&
      cached.quotaUsed === node.quota_used &&
      cached.trafficLimit === node.traffic_limit &&
      cached.trafficResetDay === resetDay &&
      Math.abs(nowMs - cached.nowMs) < FORECAST_CACHE_TTL_MS &&
      Math.floor(nowMs / 86_400_000) === Math.floor(cached.nowMs / 86_400_000)
    ) {
      return cached.forecast;
    }
  }
  const forecast = computeTrafficForecast(
    node.quota_used,
    node.traffic_limit,
    resetDay,
    nowMs,
  );
  if (cache) {
    cache.set(node.id, {
      quotaUsed: node.quota_used,
      trafficLimit: node.traffic_limit,
      trafficResetDay: resetDay,
      nowMs,
      forecast,
    });
  }
  return forecast;
}

export function computeStaticBillingSummary(
  nodes: readonly NodeItem[],
  nowSec = Math.floor(Date.now() / 1000),
): StaticBillingSummary {
  const currencyMap = new Map<string, { monthly: number; yearly: number }>();
  let pricedNodeCount = 0;
  let monthlyCnyTotal = 0;
  let yearlyCnyTotal = 0;
  const expiringSoon: ExpiringNodeItem[] = [];

  for (const node of nodes) {
    if (node.price && node.price > 0) {
      pricedNodeCount++;
      const cur = (node.currency || "CNY").toUpperCase();
      const cycle = node.billing_cycle ?? 30;
      if (cycle > 0) {
        const monthly = (node.price * 30) / cycle;
        const yearly = (node.price * 365) / cycle;
        const prev = currencyMap.get(cur) ?? { monthly: 0, yearly: 0 };
        prev.monthly += monthly;
        prev.yearly += yearly;
        currencyMap.set(cur, prev);

        const rate = CURRENCY_TO_CNY[cur] ?? 1;
        monthlyCnyTotal += monthly * rate;
        yearlyCnyTotal += yearly * rate;
      }
    }

    if (node.expired_at && node.expired_at > 0) {
      const daysLeft = Math.ceil((node.expired_at - nowSec) / 86400);
      if (daysLeft <= 30) {
        expiringSoon.push({ node, daysLeft, expired: daysLeft < 0 });
      }
    }
  }

  expiringSoon.sort((a, b) => a.daysLeft - b.daysLeft);

  const byCurrency: CurrencyCostItem[] = Array.from(currencyMap.entries())
    .map(([currency, v]) => ({
      currency,
      monthly: Math.round(v.monthly * 100) / 100,
      yearly: Math.round(v.yearly * 100) / 100,
    }))
    .sort((a, b) => b.monthly - a.monthly);

  return {
    pricedNodeCount,
    monthlyCnyTotal: Math.round(monthlyCnyTotal * 100) / 100,
    yearlyCnyTotal: Math.round(yearlyCnyTotal * 100) / 100,
    byCurrency,
    expiringSoon,
  };
}

export function computeTrafficWarnings(
  nodes: readonly NodeItem[],
  nowSec = Math.floor(Date.now() / 1000),
  cache?: TrafficForecastCache,
): ForecastWarningItem[] {
  const nowMs = nowSec * 1000;
  const trafficWarnings: ForecastWarningItem[] = [];
  const activeIds = cache ? new Set<string>() : null;

  for (const node of nodes) {
    if (node.traffic_limit > 0) {
      if (activeIds) activeIds.add(node.id);
      const fc = computeCachedTrafficForecast(node, nowMs, cache);
      if (fc.willExceed || node.quota_pct >= 80) {
        trafficWarnings.push({ node, forecast: fc });
      }
    }
  }

  if (cache && activeIds) {
    for (const id of cache.keys()) {
      if (!activeIds.has(id)) cache.delete(id);
    }
  }

  trafficWarnings.sort((a, b) => b.forecast.projectedPct - a.forecast.projectedPct);
  return trafficWarnings;
}

export function computeBillingSummary(
  nodes: readonly NodeItem[],
  nowSec = Math.floor(Date.now() / 1000),
  cache?: TrafficForecastCache,
): BillingSummary {
  const staticSummary = computeStaticBillingSummary(nodes, nowSec);
  const trafficWarnings = computeTrafficWarnings(nodes, nowSec, cache);
  return {
    ...staticSummary,
    trafficWarnings,
  };
}

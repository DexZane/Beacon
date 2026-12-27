import type { TrafficLimitType } from "../types/contract";

export type FormatLocale = "zh-CN" | "en-US";

export function formatBytes(bytes: number, perSec = false): string {
  const v = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  const num = i === 0 ? Math.round(n).toString() : n.toFixed(n >= 100 ? 0 : 1);
  return `${num} ${units[i]}${perSec ? "/s" : ""}`;
}

export function formatBandwidth(mbps?: number): string {
  const v = Math.round(Number(mbps) || 0);
  if (v <= 0) return "";
  if (v >= 1000) {
    const gbps = v / 1000;
    const str = Number.isInteger(gbps) ? String(gbps) : gbps.toFixed(1).replace(/\.0$/, "");
    return `${str} Gbps`;
  }
  return `${v} Mbps`;
}

export function computeBandwidthPct(
  inBps: number,
  outBps: number,
  bandwidthMbps?: number,
): number | null {
  const mbps = Number(bandwidthMbps) || 0;
  if (mbps <= 0) return null;
  const peakBps = Math.max(0, inBps || 0, outBps || 0);
  const capBps = (mbps * 1_000_000) / 8;
  if (capBps <= 0) return null;
  return Math.round((peakBps / capBps) * 1000) / 10;
}

export function formatUptime(sec: number, locale: FormatLocale = "zh-CN"): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (locale === "en-US") {
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }
  if (d > 0) return `${d}天${h}时`;
  if (h > 0) return `${h}时${m}分`;
  return `${m}分`;
}

export function formatClock(tsSec: number): string {
  if (!tsSec) return "--";
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatShortTime(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateTime(tsSec: number): string {
  if (!tsSec) return "--";
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function trafficTypeLabel(t: TrafficLimitType, locale: FormatLocale = "zh-CN"): string {
  if (locale === "en-US") {
    switch (t) {
      case "max":
        return "Max";
      case "min":
        return "Min";
      case "up":
        return "Upload";
      case "down":
        return "Download";
      case "sum":
      default:
        return "Total";
    }
  }
  switch (t) {
    case "max":
      return "取大";
    case "min":
      return "取小";
    case "up":
      return "上行";
    case "down":
      return "下行";
    case "sum":
    default:
      return "双向";
  }
}

export function posixShellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export const PRESET_GROUPS = [
  "香港",
  "日本",
  "新加坡",
  "美国",
  "欧洲",
  "国内",
  "其他",
] as const;

export const PRESET_TAGS = [
  "家宽IP",
  "原生IP",
  "广播IP",
  "双ISP",
  "CN2 GIA",
  "CMIN2",
  "CU9929",
  "BGP",
  "落地",
  "中转",
  "建站",
  "存储",
] as const;

export function currencySymbol(currency?: string): string {
  switch ((currency || "CNY").toUpperCase()) {
    case "USD":
      return "$";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "HKD":
      return "HK$";
    case "JPY":
      return "¥";
    case "CNY":
    default:
      return "¥";
  }
}

export function billingCycleLabel(days?: number, locale: FormatLocale = "zh-CN"): string {
  if (locale === "en-US") {
    switch (days) {
      case 0:
        return "One-time";
      case 30:
        return "mo";
      case 90:
        return "qtr";
      case 180:
        return "6mo";
      case 365:
        return "yr";
      case 730:
        return "2yr";
      case 1095:
        return "3yr";
      default:
        return days ? `${days}d` : "mo";
    }
  }
  switch (days) {
    case 0:
      return "一次性";
    case 30:
      return "月";
    case 90:
      return "季";
    case 180:
      return "半年";
    case 365:
      return "年";
    case 730:
      return "两年";
    case 1095:
      return "三年";
    default:
      return days ? `${days}天` : "月";
  }
}

export function formatPrice(
  price?: number,
  currency?: string,
  billingCycle?: number,
  locale: FormatLocale = "zh-CN",
): string {
  if (!price || price <= 0) return "";
  const sym = currencySymbol(currency);
  const num = Number.isInteger(price) ? String(price) : price.toFixed(2).replace(/\.?0+$/, "");
  if (billingCycle === 0) return `${sym}${num} ${billingCycleLabel(0, locale)}`;
  return `${sym}${num}/${billingCycleLabel(billingCycle, locale)}`;
}

export function formatExpiry(expiredAt?: number, locale: FormatLocale = "zh-CN"): {
  label: string;
  dateStr: string;
  daysLeft: number | null;
  urgent: boolean;
  expired: boolean;
} {
  if (!expiredAt || expiredAt <= 0) {
    return {
      label: locale === "en-US" ? "Not set" : "未设置",
      dateStr: "",
      daysLeft: null,
      urgent: false,
      expired: false,
    };
  }
  const d = new Date(expiredAt * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const diffDays = Math.ceil((expiredAt * 1000 - Date.now()) / 86400000);
  if (diffDays < 0) {
    const overdue = Math.abs(diffDays);
    return {
      label: locale === "en-US" ? `Expired ${overdue}d ago` : `已过期 ${overdue} 天`,
      dateStr,
      daysLeft: diffDays,
      urgent: true,
      expired: true,
    };
  }
  if (diffDays === 0) {
    return {
      label: locale === "en-US" ? "Expires today" : "今日到期",
      dateStr,
      daysLeft: 0,
      urgent: true,
      expired: false,
    };
  }
  return {
    label: locale === "en-US" ? `${diffDays}d left` : `剩 ${diffDays} 天`,
    dateStr,
    daysLeft: diffDays,
    urgent: diffDays <= 7,
    expired: false,
  };
}

export function matchesSelector(
  node: { group: string; tags: string[] },
  selector: { groups: string[]; tags: string[] },
): boolean {
  const hasGroupFilter = selector.groups.length > 0;
  const hasTagFilter = selector.tags.length > 0;
  if (!hasGroupFilter && !hasTagFilter) return true;
  const groupOk = !hasGroupFilter || selector.groups.includes(node.group);
  const tagOk =
    !hasTagFilter || selector.tags.some((t) => node.tags.includes(t));
  return groupOk && tagOk;
}

function parseSemver(v?: string): [number, number, number] | null {
  if (!v) return null;
  const clean = v.trim().replace(/^v/i, "").split(/[-+]/)[0];
  const parts = clean.split(".").map((x) => Number(x));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function isAgentOutdated(agentVersion?: string, serverVersion?: string): boolean {
  const a = parseSemver(agentVersion);
  const s = parseSemver(serverVersion);
  if (!a || !s) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] < s[i]) return true;
    if (a[i] > s[i]) return false;
  }
  return false;
}

import type { TrafficLimitType } from "../types/contract";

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

export function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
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

export function trafficTypeLabel(t: TrafficLimitType): string {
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

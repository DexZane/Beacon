import { AlertTriangle, Info, Megaphone } from "lucide-react";
import type { NodeUptimeSummary, SiteSettings } from "../types/contract";

interface PublicAnnouncementBannerProps {
  site: SiteSettings;
}

export function PublicAnnouncementBanner({ site }: PublicAnnouncementBannerProps) {
  const msg = site.announcement?.trim();
  if (!msg) return null;

  const tone = site.announcement_tone || "info";
  const styles =
    tone === "danger"
      ? "border-error/30 bg-error/10 text-error"
      : tone === "warning"
        ? "border-warning/35 bg-warning/10 text-warning"
        : "border-primary/25 bg-primary/8 text-primary";

  const Icon = tone === "danger" || tone === "warning" ? AlertTriangle : tone === "info" ? Megaphone : Info;

  return (
    <div
      role="status"
      className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs leading-relaxed ${styles}`}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 font-medium text-foreground">{msg}</div>
    </div>
  );
}

interface PublicUptimeBarProps {
  uptime?: NodeUptimeSummary;
}

export function PublicUptimeBar({ uptime }: PublicUptimeBarProps) {
  if (!uptime || !uptime.days || uptime.days.length === 0) return null;

  return (
    <div className="space-y-1.5 border-t border-border/70 pt-2">
      <div className="flex items-center justify-between font-mono-num text-[11px] text-muted-foreground">
        <span>30 天可用性</span>
        <span className="font-semibold text-foreground">
          {uptime.uptime_30d > 0 ? `${uptime.uptime_30d.toFixed(2)}%` : "--"}
        </span>
      </div>
      <div className="flex h-3.5 items-end gap-[2px]">
        {uptime.days.map((d) => {
          const color =
            d.pct < 0
              ? "bg-border/60"
              : d.pct >= 99
                ? "bg-success"
                : d.pct >= 95
                  ? "bg-warning"
                  : "bg-error";
          const tip =
            d.pct < 0
              ? `${d.date}: 无采样`
              : `${d.date}: ${d.pct.toFixed(2)}% 在线`;
          return (
            <span
              key={d.date}
              title={tip}
              className={`h-full flex-1 rounded-[1px] transition-opacity hover:opacity-75 ${color}`}
            />
          );
        })}
      </div>
    </div>
  );
}

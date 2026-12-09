import { AlertTriangle, Info, Megaphone } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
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
    <Alert
      role="status"
      className={`rounded-xl px-4 py-3 text-xs leading-relaxed ${styles}`}
    >
      <Icon className="size-4 shrink-0" />
      <AlertDescription className="min-w-0 text-xs font-medium text-foreground">
        {msg}
      </AlertDescription>
    </Alert>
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
      <TooltipProvider delayDuration={80}>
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
                ? `${d.date} · 无采样`
                : `${d.date} · ${d.pct.toFixed(2)}% 在线`;
            return (
              <Tooltip key={d.date}>
                <TooltipTrigger asChild>
                  <span
                    className={`h-full flex-1 rounded-[1px] transition-opacity hover:opacity-75 ${color}`}
                  />
                </TooltipTrigger>
                <TooltipContent className="font-mono-num text-[11px]">
                  {tip}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </TooltipProvider>
    </div>
  );
}

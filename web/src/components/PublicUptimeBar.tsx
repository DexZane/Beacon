import { memo, useState } from "react";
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

export const PublicAnnouncementBanner = memo(function PublicAnnouncementBanner({ site }: PublicAnnouncementBannerProps) {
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
});

interface PublicUptimeBarProps {
  uptime?: NodeUptimeSummary;
}

export const PublicUptimeBar = memo(function PublicUptimeBar({ uptime }: PublicUptimeBarProps) {
  const [selectedDay, setSelectedDay] = useState<{
    date: string;
    pct: number;
  } | null>(null);

  if (!uptime || !uptime.days || uptime.days.length === 0) return null;

  return (
    <div className="space-y-1.5 border-t border-border/70 pt-2">
      <div className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-muted-foreground">
        <span className="truncate">
          {selectedDay
            ? selectedDay.pct < 0
              ? `${selectedDay.date} · 无采样`
              : `${selectedDay.date} · ${selectedDay.pct.toFixed(2)}% 在线`
            : "30 天可用性"}
        </span>
        <span className="shrink-0 font-semibold text-foreground">
          {uptime.uptime_30d > 0 ? `${uptime.uptime_30d.toFixed(2)}%` : "--"}
        </span>
      </div>
      <TooltipProvider delayDuration={60}>
        <div
          className="flex h-3.5 items-end gap-[2px]"
          onMouseLeave={() => setSelectedDay(null)}
        >
          {uptime.days.map((d) => {
            const color =
              d.pct < 0
                ? "bg-border/60"
                : d.pct >= 99
                  ? "bg-success"
                  : d.pct >= 95
                    ? "bg-warning"
                    : "bg-error";
            const statusText =
              d.pct < 0
                ? "无采样数据"
                : d.pct >= 99
                  ? "运行正常"
                  : d.pct >= 95
                    ? "轻微波动"
                    : "存在中断";
            const tip =
              d.pct < 0
                ? `${d.date} · 无采样`
                : `${d.date} · ${d.pct.toFixed(2)}% (${statusText})`;
            const isSelected = selectedDay?.date === d.date;
            return (
              <Tooltip key={d.date}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={tip}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedDay((cur) => (cur?.date === d.date ? null : d));
                    }}
                    onFocus={() => setSelectedDay(d)}
                    className={`h-full flex-1 rounded-[1.5px] outline-none transition-all hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring ${color} ${
                      isSelected ? "scale-y-115 ring-1 ring-foreground/50" : ""
                    }`}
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
});

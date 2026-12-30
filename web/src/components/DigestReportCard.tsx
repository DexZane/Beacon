import { useEffect, useState } from "react";
import { CalendarClock, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { fetchAlertChannels, sendDigestNow } from "../api/client";
import type { NotificationChannel, SiteSettings } from "../types/contract";

interface DigestReportCardProps {
  site: SiteSettings;
  onPatchSite: (patch: Partial<SiteSettings>, successMsg?: string) => Promise<void>;
}

const WEEKDAYS = [
  { value: "1", label: "每周一" },
  { value: "2", label: "每周二" },
  { value: "3", label: "每周三" },
  { value: "4", label: "每周四" },
  { value: "5", label: "每周五" },
  { value: "6", label: "每周六" },
  { value: "0", label: "每周日" },
];

export function DigestReportCard({ site, onPatchSite }: DigestReportCardProps) {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [schedule, setSchedule] = useState<"weekly" | "monthly">(
    site.digest_schedule === "monthly" ? "monthly" : "weekly",
  );
  const [weekday, setWeekday] = useState(String(site.digest_weekday ?? 1));
  const [hour, setHour] = useState(String(site.digest_hour ?? 9));
  const [selectedChannels, setSelectedChannels] = useState<string[]>(
    site.digest_channel_ids ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [lastPreview, setLastPreview] = useState<string | null>(null);

  useEffect(() => {
    setSchedule(site.digest_schedule === "monthly" ? "monthly" : "weekly");
    setWeekday(String(site.digest_weekday ?? 1));
    setHour(String(site.digest_hour ?? 9));
    setSelectedChannels(site.digest_channel_ids ?? []);
  }, [site.digest_schedule, site.digest_weekday, site.digest_hour, site.digest_channel_ids]);

  useEffect(() => {
    void fetchAlertChannels()
      .then((list) => setChannels(list ?? []))
      .catch(() => {});
  }, []);

  const toggleChannel = (id: string) => {
    setSelectedChannels((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onPatchSite(
        {
          digest_schedule: schedule,
          digest_weekday: Number(weekday),
          digest_hour: Number(hour),
          digest_channel_ids: selectedChannels,
        },
        "已保存巡检摘要推送计划",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSendNow = async () => {
    if (sending) return;
    setSending(true);
    try {
      const res = await sendDigestNow();
      setLastPreview(res.summary);
      toast.success(`巡检报告已发送（成功 ${res.sent}，失败 ${res.failed}）`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "立即发送巡检报告失败");
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-4 text-primary" />
            <h3 className="text-base font-bold">定期巡检摘要推送（周报 / 月报）</h3>
          </div>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            DIGEST_REPORT
          </Badge>
        </div>

        <p className="text-xs text-muted-foreground">
          自动汇总全站节点在线率、7 天平均 SLA、流量消耗 Top 节点、30 天内到期续费清单及月度等效支出，通过已配置的通知渠道定时推送。
        </p>

        <div className="flex items-center justify-between rounded-lg border border-border bg-surface/50 px-3.5 py-2.5 text-xs">
          <div>
            <div className="font-semibold text-foreground">启用定时巡检报告推送</div>
            <div className="text-muted-foreground">
              {schedule === "monthly"
                ? `每月 1 日 ${hour.padStart(2, "0")}:00 自动推送`
                : `${WEEKDAYS.find((w) => w.value === weekday)?.label || "每周一"} ${hour.padStart(2, "0")}:00 自动推送`}
            </div>
          </div>
          <Switch
            aria-label="启用定时巡检报告推送"
            checked={Boolean(site.digest_enabled)}
            onCheckedChange={(checked) =>
              void onPatchSite(
                {
                  digest_enabled: checked,
                  digest_schedule: schedule,
                  digest_weekday: Number(weekday),
                  digest_hour: Number(hour),
                  digest_channel_ids: selectedChannels,
                },
                checked ? "已开启定期巡检报告推送" : "已关闭定期巡检报告推送",
              )
            }
          />
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3 text-xs">
          <div className="min-w-0 space-y-1">
            <label htmlFor="digest-schedule" className="block text-muted-foreground">推送周期</label>
            <Select value={schedule} onValueChange={(v) => setSchedule(v as "weekly" | "monthly")}>
              <SelectTrigger id="digest-schedule" size="sm" className="bg-surface text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="weekly">每周巡检周报</SelectItem>
                <SelectItem value="monthly">每月 1 日月报</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {schedule === "weekly" && (
            <div className="min-w-0 space-y-1">
              <label htmlFor="digest-weekday" className="block text-muted-foreground">推送星期</label>
              <Select value={weekday} onValueChange={setWeekday}>
                <SelectTrigger id="digest-weekday" size="sm" className="bg-surface text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAYS.map((w) => (
                    <SelectItem key={w.value} value={w.value}>
                      {w.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="min-w-0 space-y-1">
            <label htmlFor="digest-hour" className="block text-muted-foreground">推送整点（服务器时区）</label>
            <Select value={hour} onValueChange={setHour}>
              <SelectTrigger id="digest-hour" size="sm" className="bg-surface font-mono-num text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: 24 }, (_, h) => (
                  <SelectItem key={h} value={String(h)}>
                    {String(h).padStart(2, "0")}:00
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          <div className="text-muted-foreground">
            目标通知渠道（不勾选则默认推送给所有已启用的通知渠道）
          </div>
          {channels.length === 0 ? (
            <div className="rounded border border-border-subtle bg-surface/40 px-3 py-2 text-muted-foreground">
              尚未配置通知渠道，请先在「告警与通知 → 通知渠道」中添加。
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {channels.map((ch) => {
                const active = selectedChannels.includes(ch.id);
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleChannel(ch.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition ${
                      active
                        ? "border-primary bg-primary/15 font-medium text-primary"
                        : "border-border bg-surface text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {ch.name} ({ch.kind})
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={sending}
            onClick={() => void handleSendNow()}
          >
            <Send className="size-3.5" />
            <span>{sending ? "发送中..." : "立即生成并推送测试"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中..." : "保存推送计划"}
          </Button>
        </div>

        {lastPreview && (
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-surface/70 p-3 font-mono text-[11px] leading-relaxed text-foreground">
            {lastPreview}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}

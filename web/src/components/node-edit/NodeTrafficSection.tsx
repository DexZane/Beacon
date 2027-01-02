import { Network } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TrafficUnitToggle } from "@/components/ui/traffic-unit-toggle";
import { useI18n } from "../../i18n";
import type { TrafficLimitType } from "../../types/contract";
import { formatBandwidth, formatBytes } from "../../utils/format";
import { trafficValueToBytes, type TrafficUnit } from "../../utils/trafficUnit";

interface NodeTrafficSectionProps {
  quotaValue: string;
  onQuotaValueChange: (v: string) => void;
  quotaUnit: TrafficUnit;
  onQuotaUnitChange: (unit: TrafficUnit) => void;
  limitType: TrafficLimitType;
  onLimitTypeChange: (v: TrafficLimitType) => void;
  inUsedValue: string;
  onInUsedValueChange: (v: string) => void;
  inUsedUnit: TrafficUnit;
  onInUsedUnitChange: (unit: TrafficUnit) => void;
  outUsedValue: string;
  onOutUsedValueChange: (v: string) => void;
  outUsedUnit: TrafficUnit;
  onOutUsedUnitChange: (unit: TrafficUnit) => void;
  resetDay: string;
  onResetDayChange: (v: string) => void;
  bandwidthMbps: string;
  onBandwidthMbpsChange: (v: string) => void;
  onResetUsage: () => void;
}

export function NodeTrafficSection({
  quotaValue,
  onQuotaValueChange,
  quotaUnit,
  onQuotaUnitChange,
  limitType,
  onLimitTypeChange,
  inUsedValue,
  onInUsedValueChange,
  inUsedUnit,
  onInUsedUnitChange,
  outUsedValue,
  onOutUsedValueChange,
  outUsedUnit,
  onOutUsedUnitChange,
  resetDay,
  onResetDayChange,
  bandwidthMbps,
  onBandwidthMbpsChange,
  onResetUsage,
}: NodeTrafficSectionProps) {
  const { locale, t } = useI18n();
  const inBytes = trafficValueToBytes(inUsedValue, inUsedUnit);
  const outBytes = trafficValueToBytes(outUsedValue, outUsedUnit);
  const totalBytes = inBytes + outBytes;
  const effBytes =
    limitType === "up"
      ? outBytes
      : limitType === "down"
        ? inBytes
        : limitType === "max"
          ? Math.max(inBytes, outBytes)
          : limitType === "min"
            ? Math.min(inBytes, outBytes)
            : totalBytes;

  return (
    <section
      lang={locale !== "zh-CN" ? locale : undefined}
      className="space-y-3 border-t border-border-subtle pt-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          <Network className="size-3.5 text-primary" />
          <span>{t("nodeEdit.traffic.sectionTitle")}</span>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={onResetUsage}
          className="h-6 px-2 text-xs text-muted-foreground hover:text-primary"
        >
          {t("nodeEdit.traffic.resetUsage")}
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="node-traffic-quota" className="block text-muted-foreground">
            {t("nodeEdit.traffic.monthlyQuota").replace("{unit}", quotaUnit)}
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id="node-traffic-quota"
              type="number"
              min="0"
              step="any"
              value={quotaValue}
              onChange={(e) => onQuotaValueChange(e.target.value)}
              className="h-8 min-w-0 flex-1 bg-surface/60 font-mono-num text-xs"
            />
            <TrafficUnitToggle
              value={quotaUnit}
              onValueChange={onQuotaUnitChange}
              ariaLabel={t("nodeEdit.traffic.quotaUnitAria")}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="node-traffic-limit-type" className="block text-muted-foreground">
            {t("nodeEdit.traffic.limitType")}
          </label>
          <Select
            value={limitType}
            onValueChange={(v) => onLimitTypeChange(v as TrafficLimitType)}
          >
            <SelectTrigger id="node-traffic-limit-type" size="sm" className="w-full bg-surface/60 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sum">{t("nodeEdit.traffic.limitType.sum")}</SelectItem>
              <SelectItem value="up">{t("nodeEdit.traffic.limitType.up")}</SelectItem>
              <SelectItem value="down">{t("nodeEdit.traffic.limitType.down")}</SelectItem>
              <SelectItem value="max">{t("nodeEdit.traffic.limitType.max")}</SelectItem>
              <SelectItem value="min">{t("nodeEdit.traffic.limitType.min")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor="node-traffic-in-used" className="block text-muted-foreground">
            {t("nodeEdit.traffic.inUsed").replace("{unit}", inUsedUnit)}
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id="node-traffic-in-used"
              type="number"
              min="0"
              step="any"
              value={inUsedValue}
              onChange={(e) => onInUsedValueChange(e.target.value)}
              className="h-8 min-w-0 flex-1 bg-surface/60 font-mono-num text-xs"
            />
            <TrafficUnitToggle
              value={inUsedUnit}
              onValueChange={onInUsedUnitChange}
              ariaLabel={t("nodeEdit.traffic.inUsedUnitAria")}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="node-traffic-out-used" className="block text-muted-foreground">
            {t("nodeEdit.traffic.outUsed").replace("{unit}", outUsedUnit)}
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              id="node-traffic-out-used"
              type="number"
              min="0"
              step="any"
              value={outUsedValue}
              onChange={(e) => onOutUsedValueChange(e.target.value)}
              className="h-8 min-w-0 flex-1 bg-surface/60 font-mono-num text-xs"
            />
            <TrafficUnitToggle
              value={outUsedUnit}
              onValueChange={onOutUsedUnitChange}
              ariaLabel={t("nodeEdit.traffic.outUsedUnitAria")}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="node-traffic-reset-day" className="block text-muted-foreground">
            {t("nodeEdit.traffic.resetDay")}
          </label>
          <Input
            id="node-traffic-reset-day"
            type="number"
            min="1"
            max="31"
            value={resetDay}
            onChange={(e) => onResetDayChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </div>
        <div className="flex items-end pb-1.5 font-mono-num text-xs text-muted-foreground">
          <span>
            {t("nodeEdit.traffic.summaryTotal")} {formatBytes(totalBytes)} ·{" "}
            {t("nodeEdit.traffic.summaryEffective")}{" "}
            <strong className="text-foreground">{formatBytes(effBytes)}</strong>
          </span>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <div className="flex items-center justify-between">
            <label htmlFor="node-traffic-bandwidth" className="text-muted-foreground">
              {t("nodeEdit.traffic.bandwidth")}
            </label>
            {formatBandwidth(Number(bandwidthMbps)) && (
              <span className="font-mono-num text-[11px] text-primary">
                {formatBandwidth(Number(bandwidthMbps))}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              id="node-traffic-bandwidth"
              type="number"
              min="0"
              step="1"
              value={bandwidthMbps}
              onChange={(e) => onBandwidthMbpsChange(e.target.value)}
              className="h-8 min-w-[120px] flex-1 bg-surface/60 font-mono-num text-xs"
            />
            {([
              [100, "100M"],
              [500, "500M"],
              [1000, "1G"],
              [2500, "2.5G"],
              [10000, "10G"],
            ] as const).map(([val, lbl]) => (
              <Button
                key={val}
                type="button"
                size="xs"
                variant={Number(bandwidthMbps) === val ? "default" : "outline"}
                aria-pressed={Number(bandwidthMbps) === val}
                onClick={() => onBandwidthMbpsChange(String(val))}
                className="h-8 px-2 font-mono-num text-xs"
              >
                {lbl}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

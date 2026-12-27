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
import type { TrafficLimitType } from "../../types/contract";
import { formatBandwidth } from "../../utils/format";

interface NodeTrafficSectionProps {
  quotaGb: string;
  onQuotaGbChange: (v: string) => void;
  limitType: TrafficLimitType;
  onLimitTypeChange: (v: TrafficLimitType) => void;
  inUsedMb: string;
  onInUsedMbChange: (v: string) => void;
  outUsedMb: string;
  onOutUsedMbChange: (v: string) => void;
  resetDay: string;
  onResetDayChange: (v: string) => void;
  bandwidthMbps: string;
  onBandwidthMbpsChange: (v: string) => void;
  onResetUsage: () => void;
}

export function NodeTrafficSection({
  quotaGb,
  onQuotaGbChange,
  limitType,
  onLimitTypeChange,
  inUsedMb,
  onInUsedMbChange,
  outUsedMb,
  onOutUsedMbChange,
  resetDay,
  onResetDayChange,
  bandwidthMbps,
  onBandwidthMbpsChange,
  onResetUsage,
}: NodeTrafficSectionProps) {
  const inV = Math.max(0, Number(inUsedMb) || 0);
  const outV = Math.max(0, Number(outUsedMb) || 0);
  const eff =
    limitType === "up"
      ? outV
      : limitType === "down"
        ? inV
        : limitType === "max"
          ? Math.max(inV, outV)
          : limitType === "min"
            ? Math.min(inV, outV)
            : inV + outV;

  return (
    <section className="space-y-3 border-t border-border-subtle pt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          <Network className="size-3.5 text-primary" />
          <span>总流量配额与分向校准</span>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={onResetUsage}
          className="h-6 px-2 text-xs text-muted-foreground hover:text-primary"
        >
          归零重算
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-muted-foreground">月流量总额 (GB, 0=不限)</span>
          <Input
            type="number"
            min="0"
            step="any"
            value={quotaGb}
            onChange={(e) => onQuotaGbChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </label>
        <div className="space-y-1">
          <label htmlFor="node-traffic-limit-type" className="block text-muted-foreground">计费方式（单向/双向）</label>
          <Select
            value={limitType}
            onValueChange={(v) => onLimitTypeChange(v as TrafficLimitType)}
          >
            <SelectTrigger id="node-traffic-limit-type" size="sm" className="w-full bg-surface/60 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sum">双向累计 (入站 + 出站)</SelectItem>
              <SelectItem value="up">单向仅出站 (仅上行)</SelectItem>
              <SelectItem value="down">单向仅入站 (仅下行)</SelectItem>
              <SelectItem value="max">单向取大 max(入站,出站)</SelectItem>
              <SelectItem value="min">单向取小 min(入站,出站)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label className="space-y-1">
          <span className="text-muted-foreground">已用入站校准 (MB, ↓ 下行)</span>
          <Input
            type="number"
            min="0"
            step="any"
            value={inUsedMb}
            onChange={(e) => onInUsedMbChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">已用出站校准 (MB, ↑ 上行)</span>
          <Input
            type="number"
            min="0"
            step="any"
            value={outUsedMb}
            onChange={(e) => onOutUsedMbChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">每月重置日 (1-31)</span>
          <Input
            type="number"
            min="1"
            max="31"
            value={resetDay}
            onChange={(e) => onResetDayChange(e.target.value)}
            className="h-8 bg-surface/60 font-mono-num text-xs"
          />
        </label>
        <div className="flex items-end pb-1.5 font-mono-num text-xs text-muted-foreground">
          <span>
            合计 {Math.round((inV + outV) * 100) / 100} MB · 计费口径{" "}
            <strong className="text-foreground">
              {Math.round(eff * 100) / 100} MB
            </strong>
          </span>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <div className="flex items-center justify-between">
            <label htmlFor="node-traffic-bandwidth" className="text-muted-foreground">
              端口带宽 (Mbps, 0=不限)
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

import { useId, useRef } from "react";
import {
  BellOff,
  CalendarPlus,
  CheckCircle2,
  GitCompareArrows,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePageShellScrollChrome } from "@/components/ui/page-shell";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TrafficUnitToggle } from "@/components/ui/traffic-unit-toggle";
import { useI18n } from "../i18n";
import type { TrafficUnit } from "../utils/trafficUnit";

interface FleetBatchToolbarProps {
  checkedCount: number;
  batchGroupDraft: string;
  batchTagsDraft: string;
  batchQuotaDraft: string;
  batchQuotaUnit: TrafficUnit;
  batchResetDayDraft: string;
  batchResetDayError?: string | null;
  batchFormError?: string | null;
  onGroupChange: (v: string) => void;
  onTagsChange: (v: string) => void;
  onQuotaChange: (v: string) => void;
  onQuotaUnitChange: (unit: TrafficUnit) => void;
  onResetDayChange: (v: string) => void;
  onCompare: () => void;
  onOpenBatchOps: () => void;
  onRequestRenew: () => void;
  onRequestMute: () => void;
  onClearSelection: () => void;
  onRequestApply: () => void;
}

export function FleetBatchToolbar({
  checkedCount,
  batchGroupDraft,
  batchTagsDraft,
  batchQuotaDraft,
  batchQuotaUnit,
  batchResetDayDraft,
  batchResetDayError,
  batchFormError,
  onGroupChange,
  onTagsChange,
  onQuotaChange,
  onQuotaUnitChange,
  onResetDayChange,
  onCompare,
  onOpenBatchOps,
  onRequestRenew,
  onRequestMute,
  onClearSelection,
  onRequestApply,
}: FleetBatchToolbarProps) {
  usePageShellScrollChrome({ bottomToolbar: checkedCount > 0 });
  const { t } = useI18n();
  const resetDayErrorId = useId();
  const formErrorId = useId();
  const groupInputRef = useRef<HTMLInputElement | null>(null);
  const resetDayInputRef = useRef<HTMLInputElement | null>(null);

  if (checkedCount === 0) return null;

  const hasDraft = Boolean(
    batchGroupDraft.trim() ||
      batchTagsDraft.trim() ||
      batchQuotaDraft.trim() ||
      batchResetDayDraft.trim(),
  );

  const resetDayDescribedBy =
    [batchResetDayError ? resetDayErrorId : null, batchFormError ? formErrorId : null]
      .filter(Boolean)
      .join(" ") || undefined;

  const handleApplyClick = () => {
    const trimmedResetDay = batchResetDayDraft.trim();
    if (trimmedResetDay !== "") {
      const rd = Math.trunc(Number(trimmedResetDay));
      if (Number.isNaN(rd) || rd < 1 || rd > 31) {
        onRequestApply();
        requestAnimationFrame(() => resetDayInputRef.current?.focus());
        return;
      }
    }
    if (!hasDraft) {
      onRequestApply();
      requestAnimationFrame(() => groupInputRef.current?.focus());
      return;
    }
    onRequestApply();
  };

  return (
    <div
      role="region"
      aria-label="批量节点操作栏"
      className="animate-beacon-enter fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-1/2 z-40 w-[calc(100%-1.5rem)] max-w-3xl -translate-x-1/2 md:bottom-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/35 bg-card/95 px-3.5 py-2.5 shadow-2xl ring-1 ring-black/5 backdrop-blur-md dark:ring-white/10">
        <div className="flex items-center gap-2 text-xs sm:text-sm">
          <CheckCircle2 className="size-4 shrink-0 text-primary" />
          <span className="whitespace-nowrap">
            已选 <strong className="font-mono-num text-primary">{checkedCount}</strong> 台
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {checkedCount >= 2 && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onCompare}
              className="h-7 rounded-full px-2.5 text-xs"
            >
              <GitCompareArrows className="size-3.5 text-primary" />
              <span>对比</span>
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenBatchOps}
            className="h-7 rounded-full px-2.5 text-xs"
          >
            <Terminal className="size-3.5 text-primary" />
            <span>巡检</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onRequestRenew}
            className="h-7 rounded-full px-2.5 text-xs"
          >
            <CalendarPlus className="size-3.5 text-success" />
            <span>续期</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onRequestMute}
            className="h-7 rounded-full px-2.5 text-xs"
          >
            <BellOff className="size-3.5 text-warning" />
            <span>静默 2h</span>
          </Button>

          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="xs"
                className="h-7 gap-1 rounded-full bg-primary px-3 text-xs text-on-primary hover:bg-primary-hover"
              >
                <SlidersHorizontal className="size-3.5" />
                <span>批量修改属性{hasDraft ? " *" : ""}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="end" sideOffset={10} className="w-80 space-y-3 p-4">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-foreground">
                  批量修改节点属性 ({checkedCount} 台)
                </div>
                <p className="text-[11px] text-muted-foreground">
                  留空字段保持原值，填写字段将覆写全部已选节点并同步下发
                </p>
              </div>
              <div className="space-y-2">
                <Input
                  ref={groupInputRef}
                  aria-label="批量覆盖分组"
                  aria-invalid={batchFormError ? true : undefined}
                  aria-describedby={batchFormError ? formErrorId : undefined}
                  value={batchGroupDraft}
                  onChange={(e) => onGroupChange(e.target.value)}
                  placeholder="覆盖分组 (如: prod)"
                  className="h-8 bg-surface/60 text-xs"
                />
                <Input
                  aria-label="批量覆盖标签"
                  aria-invalid={batchFormError ? true : undefined}
                  aria-describedby={batchFormError ? formErrorId : undefined}
                  value={batchTagsDraft}
                  onChange={(e) => onTagsChange(e.target.value)}
                  placeholder="覆盖标签 (逗号分隔)"
                  className="h-8 bg-surface/60 text-xs"
                />
                <div className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    aria-label={t("fleet.batch.quotaAria").replace("{unit}", batchQuotaUnit)}
                    aria-invalid={batchFormError ? true : undefined}
                    aria-describedby={batchFormError ? formErrorId : undefined}
                    value={batchQuotaDraft}
                    onChange={(e) => onQuotaChange(e.target.value)}
                    placeholder={t("fleet.batch.quotaPlaceholder").replace("{unit}", batchQuotaUnit)}
                    className="h-8 min-w-0 flex-1 bg-surface/60 font-mono-num text-xs"
                  />
                  <TrafficUnitToggle
                    value={batchQuotaUnit}
                    onValueChange={onQuotaUnitChange}
                    ariaLabel={t("fleet.batch.quotaUnitAria")}
                  />
                </div>
                <Input
                  ref={resetDayInputRef}
                  aria-label="批量设置流量重置日"
                  aria-invalid={
                    batchResetDayError || batchFormError ? true : undefined
                  }
                  aria-describedby={resetDayDescribedBy}
                  type="number"
                  min={1}
                  max={31}
                  value={batchResetDayDraft}
                  onChange={(e) => onResetDayChange(e.target.value)}
                  placeholder="重置日 (1-31)"
                  className="h-8 bg-surface/60 font-mono-num text-xs"
                />
                {batchResetDayError && (
                  <p
                    id={resetDayErrorId}
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {batchResetDayError}
                  </p>
                )}
                {batchFormError && (
                  <p
                    id={formErrorId}
                    role="alert"
                    className="text-xs text-destructive"
                  >
                    {batchFormError}
                  </p>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                className="h-8 w-full bg-primary text-xs text-on-primary hover:bg-primary-hover"
                onClick={handleApplyClick}
              >
                应用批量变更
              </Button>
            </PopoverContent>
          </Popover>

          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={onClearSelection}
            title="取消选择"
            aria-label="取消选择"
            className="size-7 rounded-full text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

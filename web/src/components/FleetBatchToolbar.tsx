import {
  BellOff,
  CalendarPlus,
  CheckCircle2,
  GitCompareArrows,
  Terminal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface FleetBatchToolbarProps {
  checkedCount: number;
  batchGroupDraft: string;
  batchTagsDraft: string;
  batchQuotaGbDraft: string;
  batchResetDayDraft: string;
  onGroupChange: (v: string) => void;
  onTagsChange: (v: string) => void;
  onQuotaGbChange: (v: string) => void;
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
  batchQuotaGbDraft,
  batchResetDayDraft,
  onGroupChange,
  onTagsChange,
  onQuotaGbChange,
  onResetDayChange,
  onCompare,
  onOpenBatchOps,
  onRequestRenew,
  onRequestMute,
  onClearSelection,
  onRequestApply,
}: FleetBatchToolbarProps) {
  if (checkedCount === 0) return null;

  return (
    <Card className="border-primary/25 bg-primary/5 py-3 shadow-none">
      <CardContent className="space-y-2.5 px-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <CheckCircle2 className="size-4 text-primary" />
            <span>
              已选 <strong className="font-mono-num text-primary">{checkedCount}</strong>{" "}
              台节点
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {checkedCount >= 2 && (
              <Button type="button" size="xs" variant="outline" onClick={onCompare}>
                <GitCompareArrows className="size-3.5 text-primary" />
                <span>曲线对比</span>
              </Button>
            )}
            <Button type="button" size="xs" variant="outline" onClick={onOpenBatchOps}>
              <Terminal className="size-3.5 text-primary" />
              <span>批量巡检</span>
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={onRequestRenew}>
              <CalendarPlus className="size-3.5 text-success" />
              <span>批量续期</span>
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={onRequestMute}>
              <BellOff className="size-3.5 text-warning" />
              <span>批量静默 2h</span>
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={onClearSelection}>
              取消选择
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2 lg:grid-cols-5">
          <Input
            value={batchGroupDraft}
            onChange={(e) => onGroupChange(e.target.value)}
            placeholder="覆盖分组 (如: prod)"
            className="h-8 bg-card text-xs"
          />
          <Input
            value={batchTagsDraft}
            onChange={(e) => onTagsChange(e.target.value)}
            placeholder="覆盖标签 (逗号分隔)"
            className="h-8 bg-card text-xs"
          />
          <Input
            value={batchQuotaGbDraft}
            onChange={(e) => onQuotaGbChange(e.target.value)}
            placeholder="月流量限额 GB (0=不限)"
            className="h-8 bg-card font-mono-num text-xs"
          />
          <Input
            type="number"
            min={1}
            max={31}
            value={batchResetDayDraft}
            onChange={(e) => onResetDayChange(e.target.value)}
            placeholder="流量重置日 (1-31)"
            className="h-8 bg-card font-mono-num text-xs"
          />
          <Button
            type="button"
            size="sm"
            className="h-8 bg-primary text-xs text-on-primary hover:bg-primary-hover sm:col-span-2 lg:col-span-1"
            onClick={onRequestApply}
          >
            应用批量变更
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

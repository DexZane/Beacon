import { ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { NodeMetaItem } from "../../stores/telemetryStore";

interface NodeMigrateSectionProps {
  otherNodes: readonly NodeMetaItem[];
  migrateSourceId: string;
  onMigrateSourceIdChange: (v: string) => void;
  deleteSourceAfterMigrate: boolean;
  onDeleteSourceAfterMigrateChange: (v: boolean) => void;
  migrating: boolean;
  onMigrate: () => void;
}

export function NodeMigrateSection({
  otherNodes,
  migrateSourceId,
  onMigrateSourceIdChange,
  deleteSourceAfterMigrate,
  onDeleteSourceAfterMigrateChange,
  migrating,
  onMigrate,
}: NodeMigrateSectionProps) {
  if (otherNodes.length === 0) return null;

  return (
    <section className="space-y-3 border-t border-border-subtle pt-4">
      <details className="rounded-md border border-border bg-surface/40 p-3">
        <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-foreground">
          <ArrowLeftRight className="size-3.5 text-primary" />
          <span>换机迁移（从旧节点继承资产、流量账本与历史数据）</span>
        </summary>
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted-foreground">
            重装系统或更换机器后，可将旧节点的分组、标签、账单、流量配额账本及全部时序历史记录无缝迁移到当前节点。
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Select value={migrateSourceId} onValueChange={onMigrateSourceIdChange}>
                <SelectTrigger accessibleContext="选择要继承数据的旧节点" size="sm" className="h-8 w-full bg-card text-xs">
                  <SelectValue placeholder="选择要继承数据的旧节点..." />
                </SelectTrigger>
                <SelectContent>
                  {otherNodes.map((n) => (
                    <SelectItem key={n.id} value={n.id}>
                      {n.name} ({n.ipv4 || n.region || "无IP"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!migrateSourceId || migrating}
              onClick={onMigrate}
              className="h-8 border-warning/40 text-xs text-warning hover:bg-warning/10"
            >
              {migrating ? "迁移中..." : "执行换机迁移"}
            </Button>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              aria-label="迁移完成后自动删除旧节点记录"
              checked={deleteSourceAfterMigrate}
              onCheckedChange={(v) => onDeleteSourceAfterMigrateChange(Boolean(v))}
            />
            <span>迁移完成后自动删除旧节点记录</span>
          </label>
        </div>
      </details>
    </section>
  );
}

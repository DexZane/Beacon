import { useMemo } from "react";
import { Gauge } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { ExtMetric } from "../types/contract";

interface NodeExtMetricsCardProps {
  ext?: Record<string, ExtMetric>;
}

function formatExtValue(value: number): string {
  if (!Number.isFinite(value)) return "--";
  if (Number.isInteger(value)) return String(value);
  return Number(value.toFixed(2)).toString();
}

export function NodeExtMetricsCard({ ext }: NodeExtMetricsCardProps) {
  const entries = useMemo(() => {
    if (!ext) return [];
    return Object.entries(ext).sort(([a], [b]) => a.localeCompare(b));
  }, [ext]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<[string, ExtMetric]>>();
    for (const entry of entries) {
      const groupName = entry[1].group?.trim() || "默认分组";
      const list = map.get(groupName);
      if (list) {
        list.push(entry);
      } else {
        map.set(groupName, [entry]);
      }
    }
    return Array.from(map.entries());
  }, [entries]);

  if (entries.length === 0) return null;

  const showGroupHeaders =
    grouped.length > 1 || (grouped.length === 1 && grouped[0][0] !== "默认分组");

  return (
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-3 px-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Gauge className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">扩展指标</h3>
          </div>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            {entries.length} 项
          </Badge>
        </div>

        <div className="space-y-3">
          {grouped.map(([groupName, items]) => (
            <div key={groupName} className="space-y-2">
              {showGroupHeaders && (
                <div className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  {groupName}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {items.map(([key, metric]) => (
                  <div
                    key={key}
                    title={`ext:${key}`}
                    className="rounded-md border border-border-subtle bg-surface px-3 py-2.5"
                  >
                    <div className="truncate text-xs font-medium text-muted-foreground">
                      {metric.label?.trim() || key}
                    </div>
                    <div className="mt-1 flex items-baseline gap-1 font-mono-num">
                      <span className="text-base font-bold text-foreground">
                        {formatExtValue(metric.value)}
                      </span>
                      {metric.unit && (
                        <span className="text-xs text-muted-foreground">{metric.unit}</span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono-num text-xs text-text-muted">
                      ext:{key}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

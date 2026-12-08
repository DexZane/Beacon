import { useMemo, useState } from "react";
import { CalendarClock, Coins, Flame, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { NodeItem } from "../types/contract";
import { computeBillingSummary } from "../utils/forecast";
import { currencySymbol, formatBytes, formatExpiry } from "../utils/format";

interface BillingSummaryCardProps {
  nodes: NodeItem[];
  onSelectNode: (id: string) => void;
  onRenewNode?: (node: NodeItem) => Promise<void>;
}

export function BillingSummaryCard({
  nodes,
  onSelectNode,
  onRenewNode,
}: BillingSummaryCardProps) {
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const summary = useMemo(() => computeBillingSummary(nodes), [nodes]);

  const hasAnyData =
    summary.pricedNodeCount > 0 ||
    summary.expiringSoon.length > 0 ||
    summary.trafficWarnings.length > 0;

  if (!hasAnyData) return null;

  const handleRenew = async (node: NodeItem) => {
    if (!onRenewNode || renewingId) return;
    setRenewingId(node.id);
    try {
      await onRenewNode(node);
    } finally {
      setRenewingId(null);
    }
  };

  return (
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-4 px-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Coins className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">资产成本与流量耗尽预测</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs">
            {summary.pricedNodeCount > 0 && (
              <>
                <Badge variant="secondary" className="bg-surface text-foreground">
                  月均估算 ¥{summary.monthlyCnyTotal.toFixed(2)}
                </Badge>
                <Badge variant="outline" className="bg-card text-muted-foreground">
                  年均估算 ¥{summary.yearlyCnyTotal.toFixed(0)}
                </Badge>
              </>
            )}
          </div>
        </div>

        {summary.byCurrency.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>分币种月均：</span>
            {summary.byCurrency.map((item) => (
              <span
                key={item.currency}
                className="rounded border border-border-subtle bg-surface px-2 py-0.5 font-mono-num text-foreground"
              >
                {currencySymbol(item.currency)}
                {item.monthly.toFixed(2)}/月
              </span>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* 即将到期节点 */}
          {summary.expiringSoon.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border-subtle bg-surface/60 p-3">
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <CalendarClock className="size-3.5 text-warning" />
                  30 天内到期 / 已过期 ({summary.expiringSoon.length})
                </span>
              </div>
              <div className="space-y-1.5">
                {summary.expiringSoon.slice(0, 5).map(({ node, expired }) => {
                  const exp = formatExpiry(node.expired_at);
                  const canRenew = Boolean(onRenewNode) && (node.billing_cycle ?? 30) > 0;
                  return (
                    <div
                      key={node.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-card px-2.5 py-1.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectNode(node.id)}
                        className="min-w-0 flex-1 truncate text-left hover:text-primary"
                      >
                        <span className="font-medium text-foreground">{node.name}</span>
                        <span
                          className={`ml-2 font-mono-num ${
                            expired ? "text-error" : "text-warning"
                          }`}
                        >
                          {exp.dateStr} · {exp.label}
                        </span>
                      </button>
                      {canRenew && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={renewingId === node.id}
                          onClick={() => void handleRenew(node)}
                          className="h-6 shrink-0 px-2 text-[11px]"
                        >
                          <RefreshCw
                            className={`size-3 ${renewingId === node.id ? "animate-spin" : ""}`}
                          />
                          已续期
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 流量耗尽预警 */}
          {summary.trafficWarnings.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border-subtle bg-surface/60 p-3">
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <Flame className="size-3.5 text-error" />
                  流量耗尽预警 ({summary.trafficWarnings.length})
                </span>
              </div>
              <div className="space-y-1.5">
                {summary.trafficWarnings.slice(0, 5).map(({ node, forecast }) => (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-border-subtle bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:border-primary/40"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-medium text-foreground">{node.name}</span>
                      <span className="ml-2 font-mono-num text-muted-foreground">
                        日均 {formatBytes(forecast.dailyAvgBytes)}/天
                      </span>
                    </div>
                    <div className="shrink-0 font-mono-num">
                      {forecast.daysUntilExhausted === 0 ? (
                        <span className="font-semibold text-error">已用尽</span>
                      ) : forecast.daysUntilExhausted > 0 ? (
                        <span className="font-semibold text-warning">
                          约 {forecast.daysUntilExhausted} 天耗尽 ({forecast.projectedPct}%)
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          预计 {forecast.projectedPct}%
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

import { useMemo, useState } from "react";
import { CalendarClock, Coins } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { NodeItem } from "../types/contract";

interface BillingSummaryCardProps {
  nodes: NodeItem[];
  onSelectNode: (id: string) => void;
}

const RATES_TO_CNY: Record<string, number> = {
  CNY: 1,
  RMB: 1,
  USD: 7.25,
  EUR: 7.85,
  GBP: 9.2,
  HKD: 0.93,
  JPY: 0.048,
  TWD: 0.22,
};

type DisplayCurrency = "CNY" | "USD";

function toMonthlyCNY(node: NodeItem): number {
  if (!node.price || node.price <= 0) return 0;
  const cur = (node.currency || "CNY").toUpperCase();
  const rate = RATES_TO_CNY[cur] ?? 1;
  const cycle = node.billing_cycle && node.billing_cycle > 0 ? node.billing_cycle : 30;
  return (node.price * rate * 30) / cycle;
}

export function BillingSummaryCard({ nodes, onSelectNode }: BillingSummaryCardProps) {
  const [displayCur, setDisplayCur] = useState<DisplayCurrency>("CNY");

  const summary = useMemo(() => {
    const priced = nodes.filter((n) => (n.price ?? 0) > 0);
    let monthlyCNY = 0;
    const byProvider = new Map<string, number>();

    for (const n of priced) {
      const m = toMonthlyCNY(n);
      monthlyCNY += m;
      const prov = (n.provider || n.group || "未分组").trim();
      byProvider.set(prov, (byProvider.get(prov) ?? 0) + m);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const soonSec = nowSec + 30 * 86400;
    const upcoming = nodes
      .filter((n) => (n.expired_at ?? 0) > 0 && (n.expired_at ?? 0) <= soonSec)
      .sort((a, b) => (a.expired_at ?? 0) - (b.expired_at ?? 0))
      .slice(0, 5);

    const providers = Array.from(byProvider.entries())
      .map(([name, val]) => ({
        name,
        monthlyCNY: val,
        pct: monthlyCNY > 0 ? Math.round((val / monthlyCNY) * 100) : 0,
      }))
      .sort((a, b) => b.monthlyCNY - a.monthlyCNY)
      .slice(0, 5);

    return {
      pricedCount: priced.length,
      monthlyCNY,
      annualCNY: monthlyCNY * 12,
      upcoming,
      providers,
    };
  }, [nodes]);

  if (summary.pricedCount === 0 && summary.upcoming.length === 0) {
    return null;
  }

  const fmt = (cny: number) => {
    if (displayCur === "USD") {
      return `$${(cny / RATES_TO_CNY.USD).toFixed(2)}`;
    }
    return `¥${cny.toFixed(2)}`;
  };

  return (
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-4 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Coins className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">VPS 资产成本与续费总览</h2>
            <Badge variant="secondary" className="rounded-sm font-mono-num text-xs">
              {summary.pricedCount} 台计费节点
            </Badge>
          </div>
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5 text-xs">
            {(["CNY", "USD"] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDisplayCur(c)}
                className={`rounded px-2 py-0.5 font-mono-num transition-colors ${
                  displayCur === c
                    ? "bg-card font-semibold text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* 月度/年度折算 */}
          <div className="space-y-2 rounded-lg border border-border bg-surface/40 p-3.5">
            <div className="text-xs text-muted-foreground">折合月度总开销</div>
            <div className="font-mono-num text-2xl font-semibold tracking-tight text-foreground">
              {fmt(summary.monthlyCNY)}
              <span className="ml-1 text-xs font-normal text-muted-foreground">/ 月</span>
            </div>
            <div className="font-mono-num text-xs text-muted-foreground">
              预估年化：{fmt(summary.annualCNY)} / 年
            </div>
          </div>

          {/* 服务商/分组占比 */}
          <div className="space-y-2 rounded-lg border border-border bg-surface/40 p-3.5">
            <div className="text-xs font-medium text-muted-foreground">服务商 / 分组成本占比</div>
            {summary.providers.length === 0 ? (
              <div className="text-xs text-muted-foreground">暂无计费数据</div>
            ) : (
              <div className="space-y-1.5">
                {summary.providers.map((p) => (
                  <div key={p.name} className="space-y-0.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-foreground">{p.name}</span>
                      <span className="shrink-0 font-mono-num text-muted-foreground">
                        {fmt(p.monthlyCNY)} ({p.pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${Math.max(4, p.pct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 30 天内到期提醒 */}
          <div className="space-y-2 rounded-lg border border-border bg-surface/40 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <CalendarClock className="size-3.5 text-warning" />
              <span>30 天内到期 / 续费 ({summary.upcoming.length})</span>
            </div>
            {summary.upcoming.length === 0 ? (
              <div className="text-xs text-muted-foreground">近 30 天无即将到期节点</div>
            ) : (
              <div className="space-y-1.5">
                {summary.upcoming.map((n) => {
                  const days = Math.ceil(((n.expired_at ?? 0) - Date.now() / 1000) / 86400);
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="flex w-full items-center justify-between gap-2 rounded border border-border/70 bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:border-primary/40"
                    >
                      <span className="truncate font-medium text-foreground">{n.name}</span>
                      <span
                        className={`shrink-0 font-mono-num ${
                          days <= 0
                            ? "text-error"
                            : days <= 7
                              ? "text-warning"
                              : "text-muted-foreground"
                        }`}
                      >
                        {days <= 0 ? "已到期" : `剩 ${days} 天`}
                        {n.auto_renew ? " · 自动" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

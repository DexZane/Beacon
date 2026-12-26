import { useEffect, useMemo, useRef, useState } from "react";
import { Download, History, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { buildAuditLogsCsvUrl, fetchAuditLogs } from "../api/client";
import type { AuditLogItem, AuditLogQuery } from "../types/contract";
import { formatDateTime } from "../utils/format";
import { isAbortError } from "../utils/historicalSummary";

interface AuditLogPanelProps {
  audits: AuditLogItem[];
  auditNextCursor: number;
  auditHasMore: boolean;
  normalizedQuery: string;
  onAuditsReplace: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
  onAuditsAppend: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
}

function dateStartToUnix(val: string): number | undefined {
  if (!val.trim()) return undefined;
  const parts = val.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return undefined;
  const [y, m, d] = parts;
  return Math.floor(new Date(y, m - 1, d, 0, 0, 0).getTime() / 1000);
}

function dateEndToUnix(val: string): number | undefined {
  if (!val.trim()) return undefined;
  const parts = val.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return undefined;
  const [y, m, d] = parts;
  return Math.floor(new Date(y, m - 1, d, 23, 59, 59).getTime() / 1000);
}

export function AuditLogPanel({
  audits,
  auditNextCursor,
  auditHasMore,
  normalizedQuery,
  onAuditsReplace,
  onAuditsAppend,
}: AuditLogPanelProps) {
  const [auditActorFilter, setAuditActorFilter] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState<string>("__all__");
  const [auditKeyword, setAuditKeyword] = useState("");
  const [auditFromDate, setAuditFromDate] = useState("");
  const [auditToDate, setAuditToDate] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const auditActionTypes = useMemo(
    () => Array.from(new Set(audits.map((a) => a.action))),
    [audits],
  );

  const currentAuditQuery = useMemo<AuditLogQuery>(
    () => ({
      limit: 50,
      actor: auditActorFilter.trim() || undefined,
      action: auditActionFilter === "__all__" ? undefined : auditActionFilter,
      from: dateStartToUnix(auditFromDate),
      to: dateEndToUnix(auditToDate),
    }),
    [auditActorFilter, auditActionFilter, auditFromDate, auditToDate],
  );

  const displayedAudits = useMemo(() => {
    const effective = (auditKeyword.trim() || normalizedQuery).toLowerCase();
    if (!effective) return audits;
    return audits.filter(
      (a) =>
        a.summary.toLowerCase().includes(effective) ||
        a.action.toLowerCase().includes(effective) ||
        a.actor.toLowerCase().includes(effective),
    );
  }, [audits, auditKeyword, normalizedQuery]);

  const handleQueryAudits = async (override?: AuditLogQuery) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setAuditLoading(true);
    try {
      const page = await fetchAuditLogs(override ?? currentAuditQuery, controller.signal);
      if (controller.signal.aborted || abortControllerRef.current !== controller) return;
      onAuditsReplace(page.items, page.next_cursor, page.has_more);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "查询审计日志失败");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setAuditLoading(false);
      }
    }
  };

  const handleLoadMoreAudits = async () => {
    if (!auditHasMore || !auditNextCursor || auditLoading) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setAuditLoading(true);
    try {
      const page = await fetchAuditLogs(
        {
          ...currentAuditQuery,
          cursor: auditNextCursor,
        },
        controller.signal,
      );
      if (controller.signal.aborted || abortControllerRef.current !== controller) return;
      onAuditsAppend(page.items, page.next_cursor, page.has_more);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "加载更多审计日志失败");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setAuditLoading(false);
      }
    }
  };

  const handleExportCsv = () => {
    const url = buildAuditLogsCsvUrl({
      actor: currentAuditQuery.actor,
      action: currentAuditQuery.action,
      from: currentAuditQuery.from,
      to: currentAuditQuery.to,
    });
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <Card className="apple-card gap-0 overflow-hidden border-0 py-0 lg:col-span-5">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <History className="size-4 shrink-0 text-primary" />
          <CardTitle className="truncate text-base font-bold">操作审计日志</CardTitle>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={handleExportCsv}
          title="按当前筛选条件导出 CSV"
          className="shrink-0 whitespace-nowrap"
        >
          <Download className="size-3.5" />
          <span>导出 CSV</span>
        </Button>
      </CardHeader>

      <div className="space-y-2 border-b border-border bg-surface/60 px-4 py-3 text-xs">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="搜索审计日志关键词"
              value={auditKeyword}
              onChange={(e) => setAuditKeyword(e.target.value)}
              placeholder="搜索摘要、动作或操作者..."
              className="h-8 bg-card pl-8 pr-7 text-xs shadow-none"
            />
            {auditKeyword && (
              <button
                type="button"
                onClick={() => setAuditKeyword("")}
                aria-label="清空关键词"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <Input
            aria-label="按操作者筛选"
            value={auditActorFilter}
            onChange={(e) => setAuditActorFilter(e.target.value)}
            placeholder="操作者 (如 admin)"
            className="h-8 bg-card text-xs shadow-none"
          />
          <Select value={auditActionFilter} onValueChange={setAuditActionFilter}>
            <SelectTrigger aria-label="按审计动作筛选" size="sm" className="w-full bg-card text-xs shadow-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部动作</SelectItem>
              {auditActionTypes.map((act) => (
                <SelectItem key={act} value={act}>
                  {act}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              value={auditFromDate}
              onChange={(e) => setAuditFromDate(e.target.value)}
              aria-label="开始日期"
              className="h-8 w-36 bg-card font-mono-num text-xs shadow-none sm:w-40"
            />
            <span className="text-muted-foreground">至</span>
            <Input
              type="date"
              value={auditToDate}
              onChange={(e) => setAuditToDate(e.target.value)}
              aria-label="结束日期"
              className="h-8 w-36 bg-card font-mono-num text-xs shadow-none sm:w-40"
            />
          </div>
          <div className="flex items-center gap-2">
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="whitespace-nowrap font-mono-num text-xs text-muted-foreground"
            >
              已加载 {displayedAudits.length} 条
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setAuditKeyword("");
                setAuditActorFilter("");
                setAuditActionFilter("__all__");
                setAuditFromDate("");
                setAuditToDate("");
                void handleQueryAudits({ limit: 50 });
              }}
            >
              重置
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={auditLoading}
              onClick={() => void handleQueryAudits()}
            >
              {auditLoading ? "查询中..." : "筛选"}
            </Button>
          </div>
        </div>
      </div>

      <div className="max-h-[560px] divide-y divide-border-subtle overflow-y-auto beacon-scroll">
        {displayedAudits.length === 0 && (
          <Empty className="py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <History className="size-4" />
              </EmptyMedia>
              <EmptyTitle className="text-sm">暂无匹配的审计日志</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
        {displayedAudits.map((a) => (
          <div key={a.id} className="px-5 py-3 transition-colors hover:bg-surface/60">
            <div className="mb-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono-num text-xs text-text-muted">
                  {formatDateTime(a.created_at)}
                </span>
                <Badge
                  variant="secondary"
                  className={`rounded font-mono-num text-xs ${
                    a.actor === "admin"
                      ? "bg-primary/10 text-primary"
                      : "bg-surface text-muted-foreground"
                  }`}
                >
                  {a.actor}
                </Badge>
              </div>
              <Badge variant="outline" className="bg-surface font-mono-num text-xs">
                {a.action}
              </Badge>
            </div>
            <div className="text-sm">{a.summary}</div>
          </div>
        ))}
      </div>

      {auditHasMore && (
        <div className="border-t border-border bg-surface/40 p-3 text-center">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={auditLoading}
            onClick={() => void handleLoadMoreAudits()}
            className="w-full"
          >
            {auditLoading ? "加载中..." : "加载更多历史记录"}
          </Button>
        </div>
      )}
    </Card>
  );
}

import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import StatusMark from "@/components/ui/react-bits/StatusMark";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MEDIA_QUERY_MD, useMediaQuery } from "../hooks/useMediaQuery";
import type { AlertEvent } from "../types/contract";
import { formatDateTime } from "../utils/format";

interface AlertEventsTableProps {
  events: AlertEvent[];
  onSelectNode: (id: string) => void;
  onToggleMute: (nodeId: string) => void;
  onResolveEvent: (eventId: string) => void;
}

export const AlertEventsTable = memo(function AlertEventsTable({
  events,
  onSelectNode,
  onToggleMute,
  onResolveEvent,
}: AlertEventsTableProps) {
  const isDesktop = useMediaQuery(MEDIA_QUERY_MD);

  return (
    <Card className="apple-card gap-0 overflow-hidden border-0 py-0">
      <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-semibold">活跃告警与事件流</CardTitle>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            {events.length} 条记录
          </Badge>
        </div>
        <span className="hidden text-xs text-muted-foreground sm:inline">按触发时间倒序排列</span>
      </CardHeader>

      {!isDesktop ? (
        /* Mobile Card List */
        <div className="max-h-[520px] divide-y divide-border overflow-y-auto beacon-scroll">
        {events.map((ev) => (
          <div key={ev.id} className="space-y-2 p-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <Badge
                variant="secondary"
                className={`rounded-full font-mono-num text-xs ${
                  ev.status === "firing"
                    ? "bg-error/10 text-error"
                    : "bg-success/10 text-success"
                }`}
              >
                <StatusMark static status={ev.status === "firing" ? "failed" : "done"} size={13} strokeWidth={2.4} className="mr-1" />
                {ev.status === "firing" ? "告警中" : "已恢复"}
              </Badge>
              <span className="font-mono-num text-text-muted">
                {formatDateTime(ev.started_at)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-sm font-semibold">{ev.rule_name}</span>
              <Button
                type="button"
                variant="tonal"
                size="xs"
                onClick={() => onSelectNode(ev.node_id)}
                className="min-h-6 rounded-full bg-primary-container/80 px-2.5 py-1 text-xs font-semibold text-on-primary-container hover:bg-primary-container"
              >
                {ev.node_name}
              </Button>
            </div>
            <p className="text-text-secondary">{ev.message}</p>
            {ev.status === "firing" && (
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => onToggleMute(ev.node_id)}
                >
                  静默 2h
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => onResolveEvent(ev.id)}
                  className="text-primary"
                >
                  标记恢复
                </Button>
              </div>
            )}
          </div>
        ))}
        </div>
      ) : (
        /* Desktop Table */
        <div>
        <Table containerClassName="max-h-[540px] overflow-auto beacon-scroll">
        <TableCaption className="sr-only">告警事件记录列表</TableCaption>
        <TableHeader className="sticky top-0 z-10 bg-card/95 backdrop-blur-xs">
          <TableRow className="bg-surface hover:bg-surface">
            <TableHead className="pl-4 text-xs text-text-secondary">状态</TableHead>
            <TableHead className="text-xs text-text-secondary">触发规则名</TableHead>
            <TableHead className="text-xs text-text-secondary">目标节点</TableHead>
            <TableHead className="text-xs text-text-secondary">告警详情</TableHead>
            <TableHead className="text-right text-xs text-text-secondary">触发时间</TableHead>
            <TableHead className="pr-4 text-right text-xs text-text-secondary">快捷操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="text-sm">
          {events.map((ev) => (
            <TableRow key={ev.id} className="hover:bg-surface/70">
              <TableCell className="pl-4">
                <Badge
                  variant="secondary"
                  className={`rounded-full font-mono-num text-xs ${
                    ev.status === "firing"
                      ? "bg-error/10 text-error"
                      : "bg-success/10 text-success"
                  }`}
                >
                  <StatusMark static status={ev.status === "firing" ? "failed" : "done"} size={13} strokeWidth={2.4} className="mr-1" />
                  {ev.status === "firing" ? "告警中" : "已恢复"}
                </Badge>
              </TableCell>
              <TableCell className="font-semibold">{ev.rule_name}</TableCell>
              <TableCell>
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  onClick={() => onSelectNode(ev.node_id)}
                  className="px-0 text-sm"
                >
                  {ev.node_name}
                </Button>
              </TableCell>
              <TableCell className="text-text-secondary">{ev.message}</TableCell>
              <TableCell className="text-right font-mono-num text-xs text-text-muted">
                {formatDateTime(ev.started_at)}
              </TableCell>
              <TableCell className="pr-4 text-right">
                {ev.status === "firing" ? (
                  <div className="inline-flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onToggleMute(ev.node_id)}
                    >
                      静默 2h
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => onResolveEvent(ev.id)}
                      className="text-primary"
                    >
                      标记恢复
                    </Button>
                  </div>
                ) : (
                  <span className="text-xs text-text-muted">已恢复</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        </Table>
        </div>
      )}
    </Card>
  );
});

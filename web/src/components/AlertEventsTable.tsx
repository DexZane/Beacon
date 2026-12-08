import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AlertEvent } from "../types/contract";
import { formatDateTime } from "../utils/format";

interface AlertEventsTableProps {
  events: AlertEvent[];
  onSelectNode: (id: string) => void;
  onToggleMute: (nodeId: string) => void;
  onResolveEvent: (eventId: string) => void;
}

export function AlertEventsTable({
  events,
  onSelectNode,
  onToggleMute,
  onResolveEvent,
}: AlertEventsTableProps) {
  return (
    <Card className="apple-card gap-0 overflow-hidden border-0 py-0">
      <CardHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-semibold">活跃告警与事件流</CardTitle>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            {events.length} 条记录
          </Badge>
        </div>
        <span className="text-xs text-muted-foreground">按触发时间倒序排列</span>
      </CardHeader>
      <Table>
        <TableHeader>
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
                  <span className="mr-1.5 size-1.5 rounded-full bg-current" />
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
    </Card>
  );
}

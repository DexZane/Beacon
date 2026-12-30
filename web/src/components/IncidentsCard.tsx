import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Megaphone, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  FormInputField,
  FormSelectField,
  FormTextareaField,
} from "@/components/ui/form-field";
import { SelectItem } from "@/components/ui/select";
import {
  createIncident,
  deleteIncident,
  fetchIncidents,
  updateIncident,
} from "../api/client";
import type { IncidentItem } from "../types/contract";
import { formatDateTime } from "../utils/format";

const STATUS_LABEL: Record<IncidentItem["status"], string> = {
  investigating: "排查中",
  identified: "已定位",
  monitoring: "观察中",
  resolved: "已解决",
};

const SEVERITY_LABEL: Record<IncidentItem["severity"], string> = {
  info: "维护通知",
  warning: "服务波动",
  critical: "严重故障",
};

export function IncidentsCard() {
  const [items, setItems] = useState<IncidentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [status, setStatus] = useState<IncidentItem["status"]>("investigating");
  const [severity, setSeverity] = useState<IncidentItem["severity"]>("warning");
  const [submitting, setSubmitting] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<IncidentItem | null>(null);

  const titleRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "incident-create-server-error";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchIncidents(50);
      setItems(list);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!title.trim()) {
      setTitleError("请填写事件标题");
      titleRef.current?.focus();
      return;
    }
    setTitleError(null);
    setSubmitting(true);
    try {
      const created = await createIncident({
        title: title.trim(),
        body: body.trim(),
        status,
        severity,
      });
      setItems((prev) => [created, ...prev]);
      setTitle("");
      setBody("");
      toast.success("已发布公开状态事件");
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "发布事件失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickStatus = async (
    item: IncidentItem,
    nextStatus: IncidentItem["status"],
  ) => {
    try {
      const updated = await updateIncident(item.id, { status: nextStatus });
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      toast.success(`事件已更新为「${STATUS_LABEL[nextStatus]}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteIncident(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
      toast.success("已删除状态事件");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const targetId = pendingDelete.id;
    setPendingDelete(null);
    await handleDelete(targetId);
  };

  return (
    <>
    <Card className="apple-card border-0 py-0">
      <CardHeader className="flex-row items-center justify-between border-b border-border px-5 py-3.5">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <Megaphone className="size-4 text-primary" />
          <span>公开状态页事件公告板 (Incidents)</span>
        </CardTitle>
        <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
          {items.filter((i) => i.status !== "resolved").length} 进行中
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4 p-5">
        <form onSubmit={handleCreate} noValidate className="space-y-3 rounded-lg border border-border bg-surface/40 p-3.5 text-xs">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
            <FormInputField
              id="incident-title"
              ref={titleRef}
              containerClassName="space-y-1 sm:col-span-2"
              label="事件标题"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) setTitleError(null);
                if (submitError) setSubmitError(null);
              }}
              placeholder="事件标题，例如：东京机房线路例行割接"
              error={titleError}
              aria-describedby={submitError ? submitErrorId : undefined}
              required
              className="bg-card text-xs"
            />
            <FormSelectField
              id="incident-severity"
              containerClassName="space-y-1"
              label="事件级别"
              value={severity}
              onValueChange={(v) => setSeverity(v as IncidentItem["severity"])}
              triggerClassName="bg-card text-xs"
            >
              <SelectItem value="info">维护通知</SelectItem>
              <SelectItem value="warning">服务波动</SelectItem>
              <SelectItem value="critical">严重故障</SelectItem>
            </FormSelectField>
            <FormSelectField
              id="incident-status"
              containerClassName="space-y-1"
              label="事件状态"
              value={status}
              onValueChange={(v) => setStatus(v as IncidentItem["status"])}
              triggerClassName="bg-card text-xs"
            >
              <SelectItem value="investigating">排查中</SelectItem>
              <SelectItem value="identified">已定位</SelectItem>
              <SelectItem value="monitoring">观察中</SelectItem>
              <SelectItem value="resolved">已解决</SelectItem>
            </FormSelectField>
          </div>
          <FormTextareaField
            id="incident-body"
            containerClassName="space-y-1"
            label="事件详细说明"
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (submitError) setSubmitError(null);
            }}
            rows={2}
            placeholder="补充影响范围、预计恢复时间或进展说明（将直接展示在公开状态页顶部）..."
            className="bg-card text-xs"
          />
          {submitError && (
            <Alert
              id={submitErrorId}
              variant="destructive"
              role="alert"
              className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
            >
              <AlertDescription className="text-xs text-error">
                {submitError}
              </AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={submitting} className="h-8 gap-1.5 bg-primary text-xs text-on-primary">
              <Plus className="size-3.5" />
              <span>{submitting ? "发布中..." : "发布状态事件"}</span>
            </Button>
          </div>
        </form>

        {loading && items.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">加载中...</div>
        ) : items.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            暂无公开事件记录，发布后会自动显示在公开状态页中。
          </div>
        ) : (
          <div className="space-y-2.5">
            {items.map((item) => {
              const resolved = item.status === "resolved";
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-xs sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {resolved ? (
                        <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                      ) : (
                        <AlertTriangle
                          className={`size-3.5 shrink-0 ${
                            item.severity === "critical" ? "text-error" : "text-warning"
                          }`}
                        />
                      )}
                      <span className="font-semibold text-foreground">{item.title}</span>
                      <Badge
                        variant="secondary"
                        className={`rounded-full px-2 py-0 text-[11px] ${
                          resolved
                            ? "bg-success/10 text-success"
                            : item.severity === "critical"
                              ? "bg-error/10 text-error"
                              : "bg-warning/10 text-warning"
                        }`}
                      >
                        {SEVERITY_LABEL[item.severity]} · {STATUS_LABEL[item.status]}
                      </Badge>
                    </div>
                    {item.body && (
                      <p className="whitespace-pre-wrap text-muted-foreground">{item.body}</p>
                    )}
                    <div className="font-mono-num text-[11px] text-text-muted">
                      发布于 {formatDateTime(item.created_at)}
                      {item.resolved_at > 0 ? ` · 解决于 ${formatDateTime(item.resolved_at)}` : ""}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!resolved && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleQuickStatus(item, "resolved")}
                        className="h-7 text-xs text-success"
                      >
                        标记已解决
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title="删除状态事件"
                      aria-label={`删除状态事件 ${item.title}`}
                      onClick={() => setPendingDelete(item)}
                      className="text-muted-foreground hover:text-error"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>

    <ConfirmDialog
      open={Boolean(pendingDelete)}
      onOpenChange={(open) => {
        if (!open) setPendingDelete(null);
      }}
      title="确认删除状态事件"
      description={
        pendingDelete
          ? `永久删除状态事件「${pendingDelete.title}」后，该公开状态页记录将立即消失且不可恢复。`
          : ""
      }
      confirmLabel="确认删除"
      destructive
      onConfirm={handleConfirmDelete}
    />
    </>
  );
}

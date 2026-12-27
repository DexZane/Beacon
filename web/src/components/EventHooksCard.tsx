import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  History,
  Pencil,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField, FormInputField } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import {
  createEventHook,
  deleteEventHook,
  fetchEventHooks,
  fetchHookDeliveries,
  testEventHook,
  updateEventHook,
} from "../api/client";
import type { EventHook, HookDelivery, HookEventType } from "../types/contract";
import { formatDateTime } from "../utils/format";

const HOOK_EVENTS: Array<{ id: HookEventType; label: string; desc: string }> = [
  { id: "node.enroll", label: "node.enroll", desc: "节点接入" },
  { id: "node.offline", label: "node.offline", desc: "节点离线" },
  { id: "alert.firing", label: "alert.firing", desc: "告警触发" },
  { id: "alert.resolved", label: "alert.resolved", desc: "告警恢复" },
  { id: "traffic.quota_exceeded", label: "traffic.quota_exceeded", desc: "流量超额" },
];

export function EventHooksCard() {
  const [hooks, setHooks] = useState<EventHook[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([
    "alert.firing",
    "alert.resolved",
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deletingHook, setDeletingHook] = useState<EventHook | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const firstEventRef = useRef<HTMLButtonElement>(null);
  const submitErrorId = "event-hook-server-error";

  const [openLogHookId, setOpenLogHookId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<HookDelivery[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const loadHooks = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await fetchEventHooks();
      setHooks(list ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载事件 Hook 列表失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHooks();
  }, [loadHooks]);

  const loadDeliveries = useCallback(async (hookId: string) => {
    setLoadingLogs(true);
    try {
      const list = await fetchHookDeliveries(hookId, 50);
      setDeliveries(list ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载投递日志失败");
      setDeliveries([]);
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setUrl("");
    setSecret("");
    setSelectedEvents(["alert.firing", "alert.resolved"]);
    setNameError(null);
    setUrlError(null);
    setEventsError(null);
    setSubmitError(null);
  };

  const toggleEvent = (ev: string) => {
    setSelectedEvents((prev) => {
      const next = prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev];
      if (next.length > 0 && eventsError) setEventsError(null);
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const nextNameErr = !name.trim() ? "请填写事件 Hook 名称" : null;
    const nextUrlErr = !url.trim() ? "请填写事件 Hook 回调 URL" : null;
    const nextEventsErr = selectedEvents.length === 0 ? "请至少选择一个订阅事件" : null;

    setNameError(nextNameErr);
    setUrlError(nextUrlErr);
    setEventsError(nextEventsErr);

    if (nextNameErr || nextUrlErr || nextEventsErr) {
      if (nextNameErr) {
        nameRef.current?.focus();
      } else if (nextUrlErr) {
        urlRef.current?.focus();
      } else {
        firstEventRef.current?.focus();
      }
      return;
    }

    setSubmitting(true);
    try {
      if (editingId) {
        const updated = await updateEventHook(editingId, {
          name: name.trim(),
          url: url.trim(),
          events: selectedEvents,
          secret: secret.trim() || undefined,
        });
        setHooks((prev) => prev.map((h) => (h.id === editingId ? updated : h)));
        toast.success(`已更新事件 Hook「${updated.name}」`);
      } else {
        const created = await createEventHook({
          name: name.trim(),
          url: url.trim(),
          events: selectedEvents,
          secret: secret.trim() || undefined,
          enabled: true,
        });
        setHooks((prev) => [created, ...prev]);
        toast.success(`已创建事件 Hook「${created.name}」`);
      }
      resetForm();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "保存事件 Hook 失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = (hook: EventHook) => {
    setEditingId(hook.id);
    setName(hook.name);
    setUrl(hook.url);
    setSecret("");
    setSelectedEvents([...(hook.events ?? [])]);
    setNameError(null);
    setUrlError(null);
    setEventsError(null);
    setSubmitError(null);
  };

  const handleToggleEnabled = async (hook: EventHook, enabled: boolean) => {
    try {
      const updated = await updateEventHook(hook.id, { enabled });
      setHooks((prev) => prev.map((h) => (h.id === hook.id ? updated : h)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换状态失败");
    }
  };

  const handleTest = async (hook: EventHook) => {
    setTestingId(hook.id);
    try {
      const result = await testEventHook(hook.id);
      if (result.success) {
        toast.success(
          `测试投递成功 (HTTP ${result.status_code} · ${result.duration_ms}ms)`,
        );
      } else {
        toast.error(
          `测试投递失败 (${result.error || `HTTP ${result.status_code}`})`,
        );
      }
      if (openLogHookId === hook.id) {
        void loadDeliveries(hook.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "测试投递失败");
    } finally {
      setTestingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingHook) return;
    const target = deletingHook;
    try {
      await deleteEventHook(target.id);
      setHooks((prev) => prev.filter((h) => h.id !== target.id));
      if (editingId === target.id) resetForm();
      if (openLogHookId === target.id) {
        setOpenLogHookId(null);
        setDeliveries([]);
      }
      setDeletingHook(null);
      toast.success(`已删除事件 Hook「${target.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除事件 Hook 失败");
    }
  };

  const handleToggleLogs = (hookId: string) => {
    if (openLogHookId === hookId) {
      setOpenLogHookId(null);
      setDeliveries([]);
      return;
    }
    setOpenLogHookId(hookId);
    void loadDeliveries(hookId);
  };

  return (
    <>
      <Card className="apple-card border-0 py-5">
        <CardContent className="space-y-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Webhook className="size-4 text-primary" />
              <h2 className="text-sm font-semibold">事件 Hook 总线</h2>
              <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
                {hooks.length} 个订阅
              </Badge>
            </div>
            <span className="font-mono-num text-xs text-muted-foreground">
              HMAC-SHA256 回调签名
            </span>
          </div>

          {loadError && (
            <Alert
              variant="destructive"
              role="alert"
              className="rounded-md border-error/30 bg-error/10 px-3 py-2 text-xs text-error"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <AlertDescription className="flex w-full items-center justify-between gap-2 text-xs text-error">
                <span>{loadError}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void loadHooks()}
                  className="shrink-0 border-error/30 bg-card text-error"
                >
                  重试加载
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <form
            onSubmit={handleSubmit}
            noValidate
            className="space-y-3 rounded-md border border-border bg-surface/60 p-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">
                {editingId ? "编辑事件 Hook" : "新增事件 Hook"}
              </span>
              {editingId && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={resetForm}
                >
                  <X className="size-3" />
                  <span>取消编辑</span>
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FormInputField
                id="event-hook-name"
                ref={nameRef}
                containerClassName="space-y-1"
                label="事件 Hook 名称"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="名称 (如: 自动化工单)"
                error={nameError}
                aria-describedby={submitError ? submitErrorId : undefined}
                required
                className="h-8 bg-card text-xs"
              />
              <FormInputField
                id="event-hook-url"
                ref={urlRef}
                containerClassName="space-y-1"
                label="回调 URL"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (urlError) setUrlError(null);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="https://hooks.example.com/beacon"
                error={urlError}
                aria-describedby={submitError ? submitErrorId : undefined}
                required
                className="h-8 bg-card font-mono-num text-xs"
              />
              <FormInputField
                id="event-hook-secret"
                containerClassName="space-y-1"
                label="HMAC 签名密钥"
                type="password"
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                placeholder={
                  editingId
                    ? "HMAC Secret (留空保留原密钥)"
                    : "HMAC Secret (可选，用于验签)"
                }
                className="h-8 bg-card font-mono-num text-xs"
              />
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2">
              <FormField
                id="event-hook-events"
                label="订阅事件"
                error={eventsError}
                className="space-y-1"
              >
                {(field) => (
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {HOOK_EVENTS.map((ev, index) => (
                      <label
                        key={ev.id}
                        className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-xs"
                      >
                        <Checkbox
                          id={index === 0 ? field.id : undefined}
                          ref={index === 0 ? firstEventRef : undefined}
                          aria-label={`订阅事件 ${ev.desc}`}
                          aria-invalid={field.ariaInvalid}
                          aria-describedby={
                            [field.ariaDescribedBy, submitError ? submitErrorId : undefined]
                              .filter(Boolean)
                              .join(" ") || undefined
                          }
                          checked={selectedEvents.includes(ev.id)}
                          onCheckedChange={() => toggleEvent(ev.id)}
                        />
                        <span className="text-foreground">{ev.desc}</span>
                        <span className="font-mono-num text-muted-foreground">({ev.label})</span>
                      </label>
                    ))}
                  </div>
                )}
              </FormField>
              <Button
                type="submit"
                size="sm"
                disabled={submitting}
                className="h-8 bg-primary text-xs text-on-primary hover:bg-primary-hover"
              >
                {submitting ? "保存中..." : editingId ? "保存修改" : "添加 Hook"}
              </Button>
            </div>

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
          </form>

          <div className="space-y-2.5">
            {!loading && !loadError && hooks.length === 0 && (
              <div className="py-5 text-center text-xs text-muted-foreground">
                暂无事件 Hook 订阅。添加后可接收节点接入、离线、告警触发/恢复与流量超额回调。
              </div>
            )}

            {hooks.map((hook) => {
              const logsOpen = openLogHookId === hook.id;
              return (
                <div
                  key={hook.id}
                  className="overflow-hidden rounded-md border border-border bg-surface/50"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{hook.name}</span>
                        {hook.has_secret && (
                          <Badge
                            variant="secondary"
                            className="rounded-sm bg-success/10 px-1.5 py-0 text-xs text-success"
                          >
                            <ShieldCheck className="mr-1 size-3" />
                            HMAC 已签名
                          </Badge>
                        )}
                      </div>
                      <div className="truncate font-mono-num text-xs text-muted-foreground">
                        {hook.url}
                      </div>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {(hook.events ?? []).map((ev) => (
                          <Badge
                            key={ev}
                            variant="outline"
                            className="bg-card px-1.5 py-0 font-mono-num text-xs text-muted-foreground"
                          >
                            {ev}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={testingId === hook.id}
                        onClick={() => void handleTest(hook)}
                      >
                        <Send className="size-3" />
                        <span>{testingId === hook.id ? "投递中" : "测试"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={logsOpen ? "default" : "outline"}
                        aria-expanded={logsOpen}
                        onClick={() => handleToggleLogs(hook.id)}
                      >
                        <History className="size-3" />
                        <span>投递日志</span>
                      </Button>
                      <Switch
                        aria-label={`启用事件 Hook ${hook.name}`}
                        checked={hook.enabled}
                        onCheckedChange={(checked) => void handleToggleEnabled(hook, checked)}
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="编辑 Hook"
                        aria-label={`编辑事件 Hook ${hook.name}`}
                        onClick={() => handleEdit(hook)}
                        className="text-muted-foreground hover:text-primary"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        title="删除 Hook"
                        aria-label={`删除事件 Hook ${hook.name}`}
                        onClick={() => setDeletingHook(hook)}
                        className="text-muted-foreground hover:text-error"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  {logsOpen && (
                    <div className="border-t border-border bg-card/80 px-3.5 py-3 text-xs">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="font-semibold text-muted-foreground">
                          最近投递记录 ({deliveries.length})
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={loadingLogs}
                          onClick={() => void loadDeliveries(hook.id)}
                        >
                          <RefreshCw
                            className={`size-3 ${loadingLogs ? "animate-spin" : ""}`}
                          />
                          <span>刷新</span>
                        </Button>
                      </div>

                      {loadingLogs && deliveries.length === 0 ? (
                        <div className="py-3 text-center text-muted-foreground">加载投递记录中...</div>
                      ) : deliveries.length === 0 ? (
                        <div className="py-3 text-center text-muted-foreground">暂无投递记录</div>
                      ) : (
                        <div className="max-h-56 divide-y divide-border-subtle overflow-y-auto beacon-scroll rounded-md border border-border-subtle bg-surface/40">
                          {deliveries.map((d) => (
                            <div
                              key={d.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 font-mono-num text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                  variant="secondary"
                                  className={`rounded-sm px-1.5 py-0 text-xs ${
                                    d.success
                                      ? "bg-success/10 text-success"
                                      : "bg-error/10 text-error"
                                  }`}
                                >
                                  {d.success ? "OK" : "FAIL"} {d.status_code || "--"}
                                </Badge>
                                <span className="font-semibold text-foreground">{d.event}</span>
                                <span className="text-muted-foreground">
                                  {d.attempts}次 · {d.duration_ms}ms
                                </span>
                                {d.error && (
                                  <span className="max-w-xs truncate text-error" title={d.error}>
                                    {d.error}
                                  </span>
                                )}
                              </div>
                              <span className="text-muted-foreground">
                                {formatDateTime(d.created_at)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(deletingHook)}
        onOpenChange={(open) => {
          if (!open) setDeletingHook(null);
        }}
        title="确认删除事件 Hook"
        description={
          deletingHook
            ? `删除事件 Hook「${deletingHook.name}」后将停止推送相关生命周期事件。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}

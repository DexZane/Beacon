import { useCallback, useEffect, useState } from "react";
import {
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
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

const HOOK_EVENTS: Array<{ id: HookEventType; label: string }> = [
  { id: "node.enroll", label: "node.enroll" },
  { id: "node.offline", label: "node.offline" },
  { id: "alert.firing", label: "alert.firing" },
  { id: "alert.resolved", label: "alert.resolved" },
  { id: "traffic.quota_exceeded", label: "traffic.quota_exceeded" },
];

export function EventHooksCard() {
  const [hooks, setHooks] = useState<EventHook[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>([
    "alert.firing",
    "alert.resolved",
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [openLogHookId, setOpenLogHookId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<HookDelivery[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const loadHooks = useCallback(async () => {
    try {
      const list = await fetchEventHooks();
      setHooks(list ?? []);
    } catch {
      // ignore initial load error if endpoint unavailable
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
  };

  const toggleEvent = (ev: string) => {
    setSelectedEvents((prev) =>
      prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) {
      toast.warning("请填写 Hook 名称与回调 URL");
      return;
    }
    if (selectedEvents.length === 0) {
      toast.warning("请至少选择一个订阅事件");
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
      toast.error(err instanceof Error ? err.message : "保存事件 Hook 失败");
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

  const handleDelete = async (hook: EventHook) => {
    try {
      await deleteEventHook(hook.id);
      setHooks((prev) => prev.filter((h) => h.id !== hook.id));
      if (editingId === hook.id) resetForm();
      if (openLogHookId === hook.id) {
        setOpenLogHookId(null);
        setDeliveries([]);
      }
      toast.success(`已删除事件 Hook「${hook.name}」`);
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
    <Card className="py-5 shadow-none">
      <CardContent className="space-y-4 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Webhook className="size-4 text-primary" />
            <h2 className="text-base font-bold">事件 Hook 总线</h2>
            <Badge variant="outline" className="bg-surface font-mono-num text-[11px] text-text-secondary">
              {hooks.length} 个订阅
            </Badge>
          </div>
          <span className="font-mono-num text-xs text-text-muted">
            HMAC-SHA256 · X-Beacon-Signature
          </span>
        </div>

        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-md border border-border bg-surface/60 p-3.5"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-text-secondary">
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
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="名称 (如: 自动化工单)"
              className="h-8 bg-card text-xs shadow-none"
            />
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://hooks.example.com/beacon"
              className="h-8 bg-card font-mono-num text-xs shadow-none"
            />
            <Input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={
                editingId
                  ? "HMAC Secret (留空保留原密钥)"
                  : "HMAC Secret (可选，用于验签)"
              }
              className="h-8 bg-card font-mono-num text-xs shadow-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="text-[11px] text-text-secondary">订阅事件:</span>
              {HOOK_EVENTS.map((ev) => (
                <label
                  key={ev.id}
                  className="inline-flex cursor-pointer items-center gap-1.5 font-mono-num text-[11px]"
                >
                  <Checkbox
                    checked={selectedEvents.includes(ev.id)}
                    onCheckedChange={() => toggleEvent(ev.id)}
                  />
                  <span>{ev.label}</span>
                </label>
              ))}
            </div>
            <Button type="submit" size="sm" disabled={submitting} className="h-8 text-xs">
              {submitting ? "保存中..." : editingId ? "保存修改" : "添加 Hook"}
            </Button>
          </div>
        </form>

        <div className="space-y-2.5">
          {!loading && hooks.length === 0 && (
            <div className="py-5 text-center text-xs text-text-muted">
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
                          className="rounded-sm bg-success/10 px-1.5 py-0 text-[10px] text-success"
                        >
                          <ShieldCheck className="mr-1 size-3" />
                          HMAC 已签名
                        </Badge>
                      )}
                    </div>
                    <div className="truncate font-mono-num text-[11px] text-text-secondary">
                      {hook.url}
                    </div>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {(hook.events ?? []).map((ev) => (
                        <Badge
                          key={ev}
                          variant="outline"
                          className="bg-card px-1.5 py-0 font-mono-num text-[10px] text-text-secondary"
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
                      onClick={() => handleToggleLogs(hook.id)}
                    >
                      <History className="size-3" />
                      <span>投递日志</span>
                    </Button>
                    <Switch
                      checked={hook.enabled}
                      onCheckedChange={(checked) => void handleToggleEnabled(hook, checked)}
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title="编辑 Hook"
                      onClick={() => handleEdit(hook)}
                      className="text-text-muted hover:text-primary"
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title="删除 Hook"
                      onClick={() => void handleDelete(hook)}
                      className="text-text-muted hover:text-error"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {logsOpen && (
                  <div className="border-t border-border bg-card/80 px-3.5 py-3 text-xs">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-semibold text-text-secondary">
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
                      <div className="py-3 text-center text-text-muted">加载投递记录中...</div>
                    ) : deliveries.length === 0 ? (
                      <div className="py-3 text-center text-text-muted">暂无投递记录</div>
                    ) : (
                      <div className="max-h-56 divide-y divide-border-subtle overflow-y-auto rounded border border-border-subtle bg-surface/40">
                        {deliveries.map((d) => (
                          <div
                            key={d.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 font-mono-num text-[11px]"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge
                                variant="secondary"
                                className={`rounded-sm px-1.5 py-0 text-[10px] ${
                                  d.success
                                    ? "bg-success/10 text-success"
                                    : "bg-error/10 text-error"
                                }`}
                              >
                                {d.success ? "OK" : "FAIL"} {d.status_code || "--"}
                              </Badge>
                              <span className="font-semibold text-foreground">{d.event}</span>
                              <span className="text-text-muted">
                                {d.attempts}次 · {d.duration_ms}ms
                              </span>
                              {d.error && (
                                <span className="max-w-xs truncate text-error" title={d.error}>
                                  {d.error}
                                </span>
                              )}
                            </div>
                            <span className="text-text-muted">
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
  );
}

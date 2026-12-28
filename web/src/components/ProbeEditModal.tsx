import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormInputField, FormSelectField } from "@/components/ui/form-field";
import { SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { NodeMetaItem } from "../stores/telemetryStore";
import type {
  ProbeIPFamily,
  ProbeKind,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
import { SelectorEditor } from "./SelectorEditor";

interface ProbeEditModalProps {
  probe: ProbeTask | null;
  nodes: readonly NodeMetaItem[];
  onClose: () => void;
  onSave: (
    id: string,
    payload: {
      name: string;
      kind: ProbeKind;
      target: string;
      ip_family: ProbeIPFamily;
      interval_sec: number;
      timeout_ms: number;
      selector: SelectorRule;
      enabled: boolean;
    },
  ) => Promise<void>;
}

export function ProbeEditModal({ probe, nodes, onClose, onSave }: ProbeEditModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProbeKind>("tcp");
  const [ipFamily, setIpFamily] = useState<ProbeIPFamily>("auto");
  const [target, setTarget] = useState("");
  const [intervalSec, setIntervalSec] = useState("60");
  const [timeoutMs, setTimeoutMs] = useState("3000");
  const [enabled, setEnabled] = useState(true);
  const [selector, setSelector] = useState<SelectorRule>({ groups: [], tags: [] });
  const [nameError, setNameError] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "probe-edit-server-error";

  useEffect(() => {
    if (!probe) return;
    setName(probe.name);
    setKind(probe.kind);
    setIpFamily(probe.ip_family || "auto");
    setTarget(probe.target);
    setIntervalSec(String(probe.interval_sec || 60));
    setTimeoutMs(String(probe.timeout_ms || 3000));
    setEnabled(probe.enabled);
    setSelector({
      groups: [...(probe.selector?.groups ?? [])],
      tags: [...(probe.selector?.tags ?? [])],
    });
    setNameError(null);
    setTargetError(null);
    setSubmitError(null);
  }, [probe]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!probe) return;
    setSubmitError(null);

    const nextNameErr = !name.trim() ? "请输入探测任务名称" : null;
    const nextTargetErr = !target.trim() ? "请输入探测目标地址" : null;
    setNameError(nextNameErr);
    setTargetError(nextTargetErr);

    if (nextNameErr || nextTargetErr) {
      if (nextNameErr) {
        nameRef.current?.focus();
      } else {
        targetRef.current?.focus();
      }
      return;
    }

    setSaving(true);
    try {
      await onSave(probe.id, {
        name: name.trim(),
        kind,
        target: target.trim(),
        ip_family: ipFamily,
        interval_sec: Math.max(5, Math.round(Number(intervalSec) || 60)),
        timeout_ms: Math.max(200, Math.round(Number(timeoutMs) || 3000)),
        selector,
        enabled,
      });
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "更新探测任务失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(probe)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>编辑探测任务 · {probe?.name}</DialogTitle>
          <DialogDescription>
            保存后将自动递增配置版本并重新向命中节点下发拨测策略
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormInputField
                id="probe-edit-name"
                ref={nameRef}
                label="任务名称"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                  if (submitError) setSubmitError(null);
                }}
                error={nameError}
                aria-describedby={submitError ? submitErrorId : undefined}
                className="h-8 bg-surface/60 text-xs"
                required
              />
              <FormSelectField
                id="probe-edit-kind"
                label="探测协议"
                value={kind}
                onValueChange={(v) => setKind(v as ProbeKind)}
                triggerSize="sm"
                triggerClassName="bg-surface/60 font-mono-num text-xs"
              >
                <SelectItem value="tcp">TCP</SelectItem>
                <SelectItem value="icmp">ICMP</SelectItem>
                <SelectItem value="http">HTTP</SelectItem>
                <SelectItem value="tls">TLS</SelectItem>
                <SelectItem value="dns">DNS</SelectItem>
                <SelectItem value="ws">WS</SelectItem>
              </FormSelectField>
              <FormSelectField
                id="probe-edit-ip-family"
                label="IP 协议族"
                value={ipFamily}
                onValueChange={(v) => setIpFamily(v as ProbeIPFamily)}
                triggerSize="sm"
                triggerClassName="bg-surface/60 font-mono-num text-xs"
              >
                <SelectItem value="auto">自动 (双栈)</SelectItem>
                <SelectItem value="ipv4">仅 IPv4</SelectItem>
                <SelectItem value="ipv6">仅 IPv6</SelectItem>
              </FormSelectField>
            </div>

            <FormInputField
              id="probe-edit-target"
              ref={targetRef}
              label="目标地址"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                if (targetError) setTargetError(null);
                if (submitError) setSubmitError(null);
              }}
              placeholder="如: 1.1.1.1、example.com:443 或 https://..."
              error={targetError}
              aria-describedby={submitError ? submitErrorId : undefined}
              className="h-8 bg-surface/60 font-mono-num text-xs"
              required
            />

            <div className="grid grid-cols-2 gap-3">
              <FormInputField
                id="probe-edit-interval"
                label="采样周期 (秒)"
                type="number"
                min="5"
                value={intervalSec}
                onChange={(e) => setIntervalSec(e.target.value)}
                className="h-8 bg-surface/60 font-mono-num text-xs"
              />
              <FormInputField
                id="probe-edit-timeout"
                label="单次超时 (毫秒)"
                type="number"
                min="200"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
                className="h-8 bg-surface/60 font-mono-num text-xs"
              />
            </div>

            <div className="border-t border-border-subtle pt-4">
              <SelectorEditor value={selector} onChange={setSelector} nodes={nodes} />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border bg-surface/50 px-4 py-2.5">
              <div>
                <div className="font-medium text-foreground">启用该探测任务</div>
                <div className="text-xs text-muted-foreground">关闭后将停止向 Agent 下发</div>
              </div>
              <Switch
                aria-label="启用该探测任务"
                checked={enabled}
                onCheckedChange={setEnabled}
              />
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
          </div>

          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={saving}
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              {saving ? "保存中..." : "保存并下发"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

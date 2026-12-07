import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { NodeItem, ProbeKind, ProbeTask, SelectorRule } from "../types/contract";
import { SelectorEditor } from "./SelectorEditor";

interface ProbeEditModalProps {
  probe: ProbeTask | null;
  nodes: NodeItem[];
  onClose: () => void;
  onSave: (
    id: string,
    payload: {
      name: string;
      kind: ProbeKind;
      target: string;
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
  const [target, setTarget] = useState("");
  const [intervalSec, setIntervalSec] = useState("60");
  const [timeoutMs, setTimeoutMs] = useState("3000");
  const [enabled, setEnabled] = useState(true);
  const [selector, setSelector] = useState<SelectorRule>({ groups: [], tags: [] });

  useEffect(() => {
    if (!probe) return;
    setName(probe.name);
    setKind(probe.kind);
    setTarget(probe.target);
    setIntervalSec(String(probe.interval_sec || 60));
    setTimeoutMs(String(probe.timeout_ms || 3000));
    setEnabled(probe.enabled);
    setSelector({
      groups: [...(probe.selector?.groups ?? [])],
      tags: [...(probe.selector?.tags ?? [])],
    });
  }, [probe]);

  useEffect(() => {
    if (!probe) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [probe, saving, onClose]);

  if (!probe) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !target.trim()) return;
    setSaving(true);
    try {
      await onSave(probe.id, {
        name: name.trim(),
        kind,
        target: target.trim(),
        interval_sec: Math.max(5, Math.round(Number(intervalSec) || 60)),
        timeout_ms: Math.max(200, Math.round(Number(timeoutMs) || 3000)),
        selector,
        enabled,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-bold tracking-tight">编辑探测任务 · {probe.name}</h2>
            <p className="mt-0.5 text-xs text-text-secondary">
              保存后将自动递增配置版本并重新向命中节点下发拨测策略
            </p>
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X className="size-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-text-secondary">任务名称</span>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8 bg-surface text-xs shadow-none"
                  required
                />
              </label>
              <label className="space-y-1">
                <span className="text-text-secondary">探测协议</span>
                <Select value={kind} onValueChange={(v) => setKind(v as ProbeKind)}>
                  <SelectTrigger size="sm" className="w-full bg-surface font-mono-num text-xs shadow-none">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tcp">TCP</SelectItem>
                    <SelectItem value="icmp">ICMP</SelectItem>
                    <SelectItem value="http">HTTP</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-text-secondary">目标地址</span>
              <Input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="如: 1.1.1.1、example.com:443 或 https://..."
                className="h-8 bg-surface font-mono-num text-xs shadow-none"
                required
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-text-secondary">采样周期 (秒)</span>
                <Input
                  type="number"
                  min="5"
                  value={intervalSec}
                  onChange={(e) => setIntervalSec(e.target.value)}
                  className="h-8 bg-surface font-mono-num text-xs shadow-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-text-secondary">单次超时 (毫秒)</span>
                <Input
                  type="number"
                  min="200"
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(e.target.value)}
                  className="h-8 bg-surface font-mono-num text-xs shadow-none"
                />
              </label>
            </div>

            <div className="border-t border-border-subtle pt-4">
              <SelectorEditor value={selector} onChange={setSelector} nodes={nodes} />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border bg-surface px-4 py-2.5">
              <div>
                <div className="font-medium text-foreground">启用该探测任务</div>
                <div className="text-[11px] text-text-secondary">关闭后将停止向 Agent 下发</div>
              </div>
              <Switch checked={enabled} onCheckedChange={setEnabled} />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border bg-surface/60 px-6 py-3">
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "保存中..." : "保存并下发"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

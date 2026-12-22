import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type {
  NodeItem,
  ProbeIPFamily,
  ProbeKind,
  ProbeTask,
  SelectorRule,
} from "../types/contract";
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
  }, [probe]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!probe || !name.trim() || !target.trim()) return;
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

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="probe-edit-name" className="text-xs text-muted-foreground">任务名称</Label>
                <Input
                  id="probe-edit-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8 bg-surface/60 text-xs"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="probe-edit-kind" className="text-xs text-muted-foreground">探测协议</Label>
                <Select value={kind} onValueChange={(v) => setKind(v as ProbeKind)}>
                  <SelectTrigger id="probe-edit-kind" size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tcp">TCP</SelectItem>
                    <SelectItem value="icmp">ICMP</SelectItem>
                    <SelectItem value="http">HTTP</SelectItem>
                    <SelectItem value="tls">TLS</SelectItem>
                    <SelectItem value="dns">DNS</SelectItem>
                    <SelectItem value="ws">WS</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="probe-edit-ip-family" className="text-xs text-muted-foreground">IP 协议族</Label>
                <Select value={ipFamily} onValueChange={(v) => setIpFamily(v as ProbeIPFamily)}>
                  <SelectTrigger id="probe-edit-ip-family" size="sm" className="w-full bg-surface/60 font-mono-num text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动 (双栈)</SelectItem>
                    <SelectItem value="ipv4">仅 IPv4</SelectItem>
                    <SelectItem value="ipv6">仅 IPv6</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="probe-edit-target" className="text-xs text-muted-foreground">目标地址</Label>
              <Input
                id="probe-edit-target"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="如: 1.1.1.1、example.com:443 或 https://..."
                className="h-8 bg-surface/60 font-mono-num text-xs"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="probe-edit-interval" className="text-xs text-muted-foreground">采样周期 (秒)</Label>
                <Input
                  id="probe-edit-interval"
                  type="number"
                  min="5"
                  value={intervalSec}
                  onChange={(e) => setIntervalSec(e.target.value)}
                  className="h-8 bg-surface/60 font-mono-num text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="probe-edit-timeout" className="text-xs text-muted-foreground">单次超时 (毫秒)</Label>
                <Input
                  id="probe-edit-timeout"
                  type="number"
                  min="200"
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(e.target.value)}
                  className="h-8 bg-surface/60 font-mono-num text-xs"
                />
              </div>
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

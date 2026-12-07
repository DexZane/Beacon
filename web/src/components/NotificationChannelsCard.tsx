import { useState } from "react";
import { Pencil, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  createAlertChannel,
  deleteAlertChannel,
  testAlertChannel,
  toggleAlertChannel,
  updateAlertChannel,
} from "../api/client";
import type {
  ChannelConfig,
  ChannelKind,
  NotificationChannel,
} from "../types/contract";
import { ChannelEditModal } from "./ChannelEditModal";

interface NotificationChannelsCardProps {
  channels: NotificationChannel[];
  onChannelsChange: (
    updater: (prev: NotificationChannel[]) => NotificationChannel[],
  ) => void;
}

export function NotificationChannelsCard({
  channels,
  onChannelsChange,
}: NotificationChannelsCardProps) {
  const [newChName, setNewChName] = useState("");
  const [newChKind, setNewChKind] = useState<ChannelKind>("webhook");
  const [newChField1, setNewChField1] = useState("");
  const [newChField2, setNewChField2] = useState("");
  const [newChSmtpAuth, setNewChSmtpAuth] = useState("");
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [editingChannel, setEditingChannel] = useState<NotificationChannel | null>(null);

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChName.trim()) {
      toast.warning("请输入通知渠道名称");
      return;
    }
    const cfg: ChannelConfig = {};
    if (newChKind === "webhook") {
      if (!newChField1.trim()) {
        toast.warning("请输入 Webhook URL");
        return;
      }
      cfg.webhook_url = newChField1.trim();
      if (newChField2.trim()) cfg.webhook_secret = newChField2.trim();
    } else if (newChKind === "telegram") {
      if (!newChField1.trim() || !newChField2.trim()) {
        toast.warning("请输入 Telegram Bot Token 与 Chat ID");
        return;
      }
      cfg.bot_token = newChField1.trim();
      cfg.chat_id = newChField2.trim();
    } else {
      if (!newChField1.trim() || !newChField2.trim()) {
        toast.warning("请输入 SMTP 主机(host:port)与收件人邮箱");
        return;
      }
      const [hostPart, portPart] = newChField1.trim().split(":");
      cfg.smtp_host = hostPart;
      cfg.smtp_port = Number(portPart) || 587;
      cfg.to_addr = newChField2.trim();
      if (newChSmtpAuth.includes(":")) {
        const idx = newChSmtpAuth.indexOf(":");
        cfg.smtp_user = newChSmtpAuth.slice(0, idx).trim();
        cfg.smtp_pass = newChSmtpAuth.slice(idx + 1);
        cfg.from_addr = cfg.smtp_user;
      } else if (newChSmtpAuth.trim()) {
        cfg.from_addr = newChSmtpAuth.trim();
      } else {
        cfg.from_addr = `beacon@${hostPart}`;
      }
    }
    try {
      const ch = await createAlertChannel({
        name: newChName.trim(),
        kind: newChKind,
        config: cfg,
      });
      onChannelsChange((prev) => [...prev, ch]);
      setNewChName("");
      setNewChField1("");
      setNewChField2("");
      setNewChSmtpAuth("");
      toast.success(`已添加通知渠道「${ch.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加通知渠道失败");
    }
  };

  const handleSaveChannel = async (
    id: string,
    payload: Parameters<typeof updateAlertChannel>[1],
  ) => {
    try {
      const updated = await updateAlertChannel(id, payload);
      onChannelsChange((prev) => prev.map((c) => (c.id === id ? updated : c)));
      toast.success(`已更新通知渠道「${updated.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新通知渠道失败");
      throw err;
    }
  };

  const handleTestChannel = async (channelId: string) => {
    setTestingChannelId(channelId);
    try {
      await testAlertChannel(channelId);
      toast.success("测试通知已成功送达目标渠道");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "测试通知发送失败");
    } finally {
      setTestingChannelId(null);
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    try {
      await deleteAlertChannel(channelId);
      onChannelsChange((prev) => prev.filter((c) => c.id !== channelId));
      toast.success("通知渠道已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除通知渠道失败");
    }
  };

  return (
    <>
      <Card className="py-4 shadow-none lg:col-span-5">
        <CardContent className="space-y-3 px-4">
          <div className="flex items-center justify-between border-b border-border pb-2.5">
            <h2 className="text-base font-bold">通知渠道 (Webhook / TG / SMTP)</h2>
            <span className="font-mono-num text-xs text-text-muted">{channels.length} 个</span>
          </div>
          <form
            onSubmit={handleCreateChannel}
            className="space-y-2 rounded-md border border-border bg-surface/60 p-3"
          >
            <div className="grid grid-cols-2 gap-2">
              <Input
                value={newChName}
                onChange={(e) => setNewChName(e.target.value)}
                placeholder="渠道名称 (如: 运维群)"
                className="h-8 bg-card text-xs shadow-none"
              />
              <Select
                value={newChKind}
                onValueChange={(v) => setNewChKind(v as ChannelKind)}
              >
                <SelectTrigger size="sm" className="w-full bg-card font-mono-num text-xs shadow-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="webhook">Webhook</SelectItem>
                  <SelectItem value="telegram">Telegram Bot</SelectItem>
                  <SelectItem value="email">SMTP 邮件</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Input
              value={newChField1}
              onChange={(e) => setNewChField1(e.target.value)}
              placeholder={
                newChKind === "webhook"
                  ? "https://hooks.example.com/..."
                  : newChKind === "telegram"
                    ? "Telegram Bot Token"
                    : "SMTP 主机与端口 (如 smtp.qq.com:465)"
              }
              className="h-8 bg-card font-mono-num text-xs shadow-none"
            />
            <Input
              value={newChField2}
              onChange={(e) => setNewChField2(e.target.value)}
              placeholder={
                newChKind === "webhook"
                  ? "HMAC 签名密钥 Secret (可选)"
                  : newChKind === "telegram"
                    ? "Telegram Chat ID"
                    : "收件人邮箱 (多个逗号分隔)"
              }
              className="h-8 bg-card font-mono-num text-xs shadow-none"
            />
            {newChKind === "email" && (
              <Input
                type="password"
                value={newChSmtpAuth}
                onChange={(e) => setNewChSmtpAuth(e.target.value)}
                placeholder="SMTP 认证 user@domain:password"
                className="h-8 bg-card font-mono-num text-xs shadow-none"
              />
            )}
            <Button type="submit" size="sm" className="h-8 w-full text-xs">
              添加通知渠道
            </Button>
          </form>

          <div className="space-y-2">
            {channels.length === 0 && (
              <div className="py-4 text-center text-xs text-text-muted">
                尚未配置通知渠道，添加后可点击“测试”验证真实推送
              </div>
            )}
            {channels.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between gap-2 rounded border border-border bg-surface p-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold">{c.name}</div>
                  <div className="mt-0.5 truncate font-mono-num text-text-secondary">
                    {c.kind.toUpperCase()} · {c.target_hint}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={testingChannelId === c.id}
                    onClick={() => void handleTestChannel(c.id)}
                    className="h-7 px-2 text-[11px]"
                  >
                    <Send className="size-3" />
                    <span>{testingChannelId === c.id ? "发送中" : "测试"}</span>
                  </Button>
                  <Switch
                    checked={c.enabled}
                    onCheckedChange={async (checked) => {
                      try {
                        await toggleAlertChannel(c.id, checked);
                        onChannelsChange((prev) =>
                          prev.map((x) =>
                            x.id === c.id ? { ...x, enabled: checked } : x,
                          ),
                        );
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "切换失败");
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title="编辑渠道"
                    onClick={() => setEditingChannel(c)}
                    className="text-text-muted hover:text-primary"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title="删除渠道"
                    onClick={() => void handleDeleteChannel(c.id)}
                    className="text-text-muted hover:text-error"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <ChannelEditModal
        channel={editingChannel}
        onClose={() => setEditingChannel(null)}
        onSave={handleSaveChannel}
      />
    </>
  );
}

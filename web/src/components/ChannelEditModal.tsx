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
import { Switch } from "@/components/ui/switch";
import type { ChannelConfig, ChannelKind, NotificationChannel } from "../types/contract";

interface ChannelEditModalProps {
  channel: NotificationChannel | null;
  onClose: () => void;
  onSave: (
    id: string,
    payload: {
      name: string;
      kind?: ChannelKind;
      enabled?: boolean;
      config: ChannelConfig;
    },
  ) => Promise<void>;
}

export function ChannelEditModal({ channel, onClose, onSave }: ChannelEditModalProps) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);

  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [fromAddr, setFromAddr] = useState("");
  const [toAddr, setToAddr] = useState("");

  useEffect(() => {
    if (!channel) return;
    setName(channel.name);
    setEnabled(channel.enabled);
    setWebhookUrl("");
    setWebhookSecret("");
    setBotToken("");
    setChatId("");
    setSmtpHost("");
    setSmtpPort("587");
    setSmtpUser("");
    setSmtpPass("");
    setFromAddr("");
    setToAddr("");
  }, [channel]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!channel || !name.trim()) return;
    setSaving(true);
    try {
      const config: ChannelConfig = {};
      if (
        channel.kind === "webhook" ||
        channel.kind === "bark" ||
        channel.kind === "feishu" ||
        channel.kind === "dingtalk" ||
        channel.kind === "wecom" ||
        channel.kind === "serverchan"
      ) {
        if (webhookUrl.trim()) config.webhook_url = webhookUrl.trim();
        if (webhookSecret.trim()) config.webhook_secret = webhookSecret.trim();
      } else if (channel.kind === "telegram") {
        if (botToken.trim()) config.bot_token = botToken.trim();
        if (chatId.trim()) config.chat_id = chatId.trim();
      } else {
        if (smtpHost.trim()) config.smtp_host = smtpHost.trim();
        const portNum = Number(smtpPort);
        if (smtpHost.trim() && !Number.isNaN(portNum) && portNum > 0) {
          config.smtp_port = portNum;
        }
        if (smtpUser.trim()) config.smtp_user = smtpUser.trim();
        if (smtpPass.trim()) config.smtp_pass = smtpPass.trim();
        if (fromAddr.trim()) config.from_addr = fromAddr.trim();
        if (toAddr.trim()) config.to_addr = toAddr.trim();
      }
      await onSave(channel.id, {
        name: name.trim(),
        kind: channel.kind,
        enabled,
        config,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(channel)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑通知渠道 · {channel?.name}</DialogTitle>
          <DialogDescription className="font-mono-num">
            {channel?.kind.toUpperCase()} · 当前目标: {channel?.target_hint}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-xs">
            <label className="block space-y-1">
              <span className="text-muted-foreground">渠道名称</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-8 bg-surface/60 text-xs"
                required
              />
            </label>

            <div className="rounded-md border border-border-subtle bg-surface/60 px-3 py-2 text-xs text-muted-foreground">
              敏感凭据（Secret / Bot Token / SMTP 密码）与未改动字段留空即可保留原加密配置。
            </div>

            {(channel?.kind === "webhook" ||
              channel?.kind === "bark" ||
              channel?.kind === "feishu" ||
              channel?.kind === "dingtalk" ||
              channel?.kind === "wecom" ||
              channel?.kind === "serverchan") && (
              <>
                <label className="block space-y-1">
                  <span className="text-muted-foreground">推送地址 / 密钥（留空保持不变）</span>
                  <Input
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={channel.target_hint || "https://hooks.example.com/..."}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                {(channel.kind === "webhook" ||
                  channel.kind === "feishu" ||
                  channel.kind === "dingtalk") && (
                  <label className="block space-y-1">
                    <span className="text-muted-foreground">签名密钥 Secret（留空保持原密钥）</span>
                    <Input
                      type="password"
                      value={webhookSecret}
                      onChange={(e) => setWebhookSecret(e.target.value)}
                      placeholder="••••••••（留空不修改）"
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                )}
              </>
            )}

            {channel?.kind === "telegram" && (
              <>
                <label className="block space-y-1">
                  <span className="text-muted-foreground">Bot Token（留空保持原 Token）</span>
                  <Input
                    type="password"
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder="••••••••（留空不修改）"
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-muted-foreground">Chat ID（留空保持不变）</span>
                  <Input
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    placeholder={channel.target_hint || "-1001234567890"}
                    className="h-8 bg-surface/60 font-mono-num text-xs"
                  />
                </label>
              </>
            )}

            {channel?.kind === "email" && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <label className="col-span-2 space-y-1">
                    <span className="text-muted-foreground">SMTP 主机（留空不改）</span>
                    <Input
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">端口</span>
                    <Input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-muted-foreground">SMTP 用户名（留空不改）</span>
                    <Input
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      placeholder="user@example.com"
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">SMTP 密码（留空不修改）</span>
                    <Input
                      type="password"
                      value={smtpPass}
                      onChange={(e) => setSmtpPass(e.target.value)}
                      placeholder="••••••••"
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-muted-foreground">发件人（留空不改）</span>
                    <Input
                      value={fromAddr}
                      onChange={(e) => setFromAddr(e.target.value)}
                      placeholder="beacon@example.com"
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted-foreground">收件人（留空不改）</span>
                    <Input
                      value={toAddr}
                      onChange={(e) => setToAddr(e.target.value)}
                      placeholder={channel.target_hint || "ops@example.com"}
                      className="h-8 bg-surface/60 font-mono-num text-xs"
                    />
                  </label>
                </div>
              </>
            )}

            <div className="flex items-center justify-between rounded-md border border-border bg-surface/50 px-4 py-2.5">
              <div>
                <div className="font-medium text-foreground">启用该渠道</div>
                <div className="text-xs text-muted-foreground">接收告警触发与恢复通知</div>
              </div>
              <Switch
                aria-label="启用该渠道"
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
              {saving ? "保存中..." : "保存渠道"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

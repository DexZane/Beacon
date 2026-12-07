import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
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

  useEffect(() => {
    if (!channel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [channel, saving, onClose]);

  if (!channel) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const config: ChannelConfig = {};
      if (channel.kind === "webhook") {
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
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-base font-bold tracking-tight">
              编辑通知渠道 · {channel.name}
            </h2>
            <p className="mt-0.5 font-mono-num text-xs text-text-secondary">
              {channel.kind.toUpperCase()} · 当前目标: {channel.target_hint}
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
          <div className="flex-1 space-y-3.5 overflow-y-auto px-6 py-5 text-xs">
            <label className="block space-y-1">
              <span className="text-text-secondary">渠道名称</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-8 bg-surface text-xs shadow-none"
                required
              />
            </label>

            <div className="rounded-md border border-border-subtle bg-surface/60 px-3 py-2 text-[11px] text-text-secondary">
              敏感凭据（Secret / Bot Token / SMTP 密码）与未改动字段留空即可保留原加密配置。
            </div>

            {channel.kind === "webhook" && (
              <>
                <label className="block space-y-1">
                  <span className="text-text-secondary">Webhook URL（留空保持不变）</span>
                  <Input
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={channel.target_hint || "https://hooks.example.com/..."}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-text-secondary">HMAC Secret（留空保持原密钥）</span>
                  <Input
                    type="password"
                    value={webhookSecret}
                    onChange={(e) => setWebhookSecret(e.target.value)}
                    placeholder="••••••••（留空不修改）"
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
              </>
            )}

            {channel.kind === "telegram" && (
              <>
                <label className="block space-y-1">
                  <span className="text-text-secondary">Bot Token（留空保持原 Token）</span>
                  <Input
                    type="password"
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder="••••••••（留空不修改）"
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-text-secondary">Chat ID（留空保持不变）</span>
                  <Input
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    placeholder={channel.target_hint || "-1001234567890"}
                    className="h-8 bg-surface font-mono-num text-xs shadow-none"
                  />
                </label>
              </>
            )}

            {channel.kind === "email" && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <label className="col-span-2 space-y-1">
                    <span className="text-text-secondary">SMTP 主机（留空不改）</span>
                    <Input
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-text-secondary">端口</span>
                    <Input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-text-secondary">SMTP 用户名（留空不改）</span>
                    <Input
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      placeholder="user@example.com"
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-text-secondary">SMTP 密码（留空不修改）</span>
                    <Input
                      type="password"
                      value={smtpPass}
                      onChange={(e) => setSmtpPass(e.target.value)}
                      placeholder="••••••••"
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-text-secondary">发件人（留空不改）</span>
                    <Input
                      value={fromAddr}
                      onChange={(e) => setFromAddr(e.target.value)}
                      placeholder="beacon@example.com"
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-text-secondary">收件人（留空不改）</span>
                    <Input
                      value={toAddr}
                      onChange={(e) => setToAddr(e.target.value)}
                      placeholder={channel.target_hint || "ops@example.com"}
                      className="h-8 bg-surface font-mono-num text-xs shadow-none"
                    />
                  </label>
                </div>
              </>
            )}

            <div className="flex items-center justify-between rounded-md border border-border bg-surface px-4 py-2.5">
              <div>
                <div className="font-medium">启用该渠道</div>
                <div className="text-[11px] text-text-secondary">接收告警触发与恢复通知</div>
              </div>
              <Switch checked={enabled} onCheckedChange={setEnabled} />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border bg-surface/60 px-6 py-3">
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "保存中..." : "保存渠道"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

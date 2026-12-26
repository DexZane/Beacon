import { useRef, useState } from "react";
import { Pencil, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormInputField, FormSelectField } from "@/components/ui/form-field";
import { SelectItem } from "@/components/ui/select";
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

const PRESET_CHANNEL_KINDS: ChannelKind[] = [
  "bark",
  "feishu",
  "dingtalk",
  "wecom",
  "serverchan",
];

function isPresetKind(kind: ChannelKind): boolean {
  return PRESET_CHANNEL_KINDS.includes(kind);
}

function channelField1Placeholder(kind: ChannelKind): string {
  switch (kind) {
    case "webhook":
      return "https://hooks.example.com/...";
    case "telegram":
      return "Telegram Bot Token";
    case "email":
      return "SMTP 主机与端口 (如 smtp.qq.com:465)";
    case "bark":
      return "Bark URL 或 Device Key (如 https://api.day.app/<key>)";
    case "feishu":
      return "飞书自定义机器人 Webhook URL";
    case "dingtalk":
      return "钉钉自定义机器人 Webhook URL";
    case "wecom":
      return "企业微信群机器人 Webhook URL";
    case "serverchan":
      return "Server酱 SendKey 或完整推送 URL";
  }
}

function channelField2Placeholder(kind: ChannelKind): string {
  switch (kind) {
    case "webhook":
      return "HMAC 签名密钥 Secret (可选)";
    case "telegram":
      return "Telegram Chat ID";
    case "email":
      return "收件人邮箱 (多个逗号分隔)";
    case "feishu":
      return "飞书签名校验密钥 Secret (可选)";
    case "dingtalk":
      return "钉钉加签密钥 SEC... (可选)";
    default:
      return "";
  }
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
  const [nameError, setNameError] = useState<string | null>(null);
  const [field1Error, setField1Error] = useState<string | null>(null);
  const [field2Error, setField2Error] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [editingChannel, setEditingChannel] = useState<NotificationChannel | null>(null);
  const [deletingChannel, setDeletingChannel] = useState<NotificationChannel | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const field1Ref = useRef<HTMLInputElement>(null);
  const field2Ref = useRef<HTMLInputElement>(null);
  const submitErrorId = "channel-create-server-error";

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const nextNameErr = !newChName.trim() ? "请输入通知渠道名称" : null;
    let nextField1Err: string | null = null;
    let nextField2Err: string | null = null;

    const cfg: ChannelConfig = {};
    if (newChKind === "webhook" || isPresetKind(newChKind)) {
      if (!newChField1.trim()) {
        nextField1Err = "请输入推送地址或密钥";
      } else {
        cfg.webhook_url = newChField1.trim();
        if (
          (newChKind === "webhook" || newChKind === "feishu" || newChKind === "dingtalk") &&
          newChField2.trim()
        ) {
          cfg.webhook_secret = newChField2.trim();
        }
      }
    } else if (newChKind === "telegram") {
      if (!newChField1.trim()) nextField1Err = "请输入 Telegram Bot Token";
      if (!newChField2.trim()) nextField2Err = "请输入 Telegram Chat ID";
      if (!nextField1Err && !nextField2Err) {
        cfg.bot_token = newChField1.trim();
        cfg.chat_id = newChField2.trim();
      }
    } else {
      if (!newChField1.trim()) nextField1Err = "请输入 SMTP 主机 (host:port)";
      if (!newChField2.trim()) nextField2Err = "请输入收件人邮箱";
      if (!nextField1Err && !nextField2Err) {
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
    }

    setNameError(nextNameErr);
    setField1Error(nextField1Err);
    setField2Error(nextField2Err);

    if (nextNameErr || nextField1Err || nextField2Err) {
      if (nextNameErr) {
        nameRef.current?.focus();
      } else if (nextField1Err) {
        field1Ref.current?.focus();
      } else {
        field2Ref.current?.focus();
      }
      return;
    }

    setSubmitting(true);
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
      setNameError(null);
      setField1Error(null);
      setField2Error(null);
      toast.success(`已添加通知渠道「${ch.name}」`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "添加通知渠道失败");
    } finally {
      setSubmitting(false);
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

  const handleConfirmDeleteChannel = async () => {
    if (!deletingChannel) return;
    const channelId = deletingChannel.id;
    try {
      await deleteAlertChannel(channelId);
      onChannelsChange((prev) => prev.filter((c) => c.id !== channelId));
      setDeletingChannel(null);
      toast.success("通知渠道已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除通知渠道失败");
    }
  };

  const showField2 =
    newChKind === "webhook" ||
    newChKind === "telegram" ||
    newChKind === "email" ||
    newChKind === "feishu" ||
    newChKind === "dingtalk";

  return (
    <>
      <Card className="apple-card border-0 py-5">
        <CardContent className="space-y-4 px-5">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <h2 className="text-sm font-semibold">通知渠道 (Webhook / TG / 国内推送 / SMTP)</h2>
            <span className="font-mono-num text-xs text-muted-foreground">{channels.length} 个</span>
          </div>
          <form
            onSubmit={handleCreateChannel}
            noValidate
            className="space-y-2.5 rounded-md border border-border bg-surface/60 p-3.5"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FormInputField
                id="new-channel-name"
                ref={nameRef}
                containerClassName="space-y-1"
                label="通知渠道名称"
                value={newChName}
                onChange={(e) => {
                  setNewChName(e.target.value);
                  if (nameError) setNameError(null);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="渠道名称 (如: 运维群)"
                error={nameError}
                aria-describedby={submitError ? submitErrorId : undefined}
                required
                className="h-8 bg-card text-xs"
              />
              <FormSelectField
                id="new-channel-kind"
                containerClassName="space-y-1"
                label="通知渠道类型"
                value={newChKind}
                onValueChange={(v) => {
                  setNewChKind(v as ChannelKind);
                  setField1Error(null);
                  setField2Error(null);
                  if (submitError) setSubmitError(null);
                }}
                triggerSize="sm"
                triggerClassName="bg-card font-mono-num text-xs"
              >
                <SelectItem value="webhook">Webhook</SelectItem>
                <SelectItem value="telegram">Telegram Bot</SelectItem>
                <SelectItem value="bark">Bark (iOS 推送)</SelectItem>
                <SelectItem value="feishu">飞书机器人</SelectItem>
                <SelectItem value="dingtalk">钉钉机器人</SelectItem>
                <SelectItem value="wecom">企业微信机器人</SelectItem>
                <SelectItem value="serverchan">Server酱</SelectItem>
                <SelectItem value="email">SMTP 邮件</SelectItem>
              </FormSelectField>
            </div>
            <FormInputField
              id="new-channel-field1"
              ref={field1Ref}
              containerClassName="space-y-1"
              label={channelField1Placeholder(newChKind)}
              value={newChField1}
              onChange={(e) => {
                setNewChField1(e.target.value);
                if (field1Error) setField1Error(null);
                if (submitError) setSubmitError(null);
              }}
              placeholder={channelField1Placeholder(newChKind)}
              error={field1Error}
              aria-describedby={submitError ? submitErrorId : undefined}
              required
              className="h-8 bg-card font-mono-num text-xs"
            />
            {showField2 && (
              <FormInputField
                id="new-channel-field2"
                ref={field2Ref}
                containerClassName="space-y-1"
                label={channelField2Placeholder(newChKind)}
                value={newChField2}
                onChange={(e) => {
                  setNewChField2(e.target.value);
                  if (field2Error) setField2Error(null);
                  if (submitError) setSubmitError(null);
                }}
                placeholder={channelField2Placeholder(newChKind)}
                error={field2Error}
                aria-describedby={submitError ? submitErrorId : undefined}
                required={newChKind === "telegram" || newChKind === "email"}
                className="h-8 bg-card font-mono-num text-xs"
              />
            )}
            {newChKind === "email" && (
              <FormInputField
                id="new-channel-smtp-auth"
                containerClassName="space-y-1"
                label="SMTP 认证凭据"
                type="password"
                value={newChSmtpAuth}
                onChange={(e) => {
                  setNewChSmtpAuth(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                placeholder="SMTP 认证 user@domain:password"
                className="h-8 bg-card font-mono-num text-xs"
              />
            )}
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
            <Button
              type="submit"
              size="sm"
              disabled={submitting}
              className="h-8 bg-primary text-xs text-on-primary hover:bg-primary-hover"
            >
              {submitting ? "添加中..." : "添加通知渠道"}
            </Button>
          </form>

          <div className="space-y-2">
            {channels.length === 0 && (
              <div className="py-5 text-center text-xs text-muted-foreground">
                尚未配置通知渠道，添加后可点击“测试”验证真实推送
              </div>
            )}
            {channels.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface/50 p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-foreground">{c.name}</div>
                  <div className="mt-0.5 truncate font-mono-num text-muted-foreground">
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
                    className="h-7 px-2 text-xs"
                  >
                    <Send className="size-3" />
                    <span>{testingChannelId === c.id ? "发送中" : "测试"}</span>
                  </Button>
                  <Switch
                    aria-label={`启用通知渠道 ${c.name}`}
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
                    aria-label={`编辑通知渠道 ${c.name}`}
                    onClick={() => setEditingChannel(c)}
                    className="text-muted-foreground hover:text-primary"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title="删除渠道"
                    aria-label={`删除通知渠道 ${c.name}`}
                    onClick={() => setDeletingChannel(c)}
                    className="text-muted-foreground hover:text-error"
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

      <ConfirmDialog
        open={Boolean(deletingChannel)}
        onOpenChange={(open) => {
          if (!open) setDeletingChannel(null);
        }}
        title="确认删除通知渠道"
        description={
          deletingChannel
            ? `删除通知渠道「${deletingChannel.name}」后，绑定该渠道的告警将不再送达此目标。`
            : ""
        }
        confirmLabel="确认删除"
        destructive
        onConfirm={handleConfirmDeleteChannel}
      />
    </>
  );
}

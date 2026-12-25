import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, ShieldAlert, ShieldCheck } from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, FormInputField } from "@/components/ui/form-field";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { cn } from "@/lib/utils";
import {
  beginTotpSetup,
  confirmTotpSetup,
  disableTotp,
  fetchTotpStatus,
} from "../api/client";
import { copyToClipboard } from "../utils/clipboard";

export function TotpSecurityCard() {
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [recoveryRemaining, setRecoveryRemaining] = useState(0);

  const [setupInfo, setSetupInfo] = useState<{
    secret: string;
    otpauth_uri: string;
    issuer: string;
    account: string;
  } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [confirmCode, setConfirmCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const [showDisable, setShowDisable] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");

  const [confirmCodeError, setConfirmCodeError] = useState<string | null>(null);
  const [disablePasswordError, setDisablePasswordError] = useState<string | null>(null);
  const [disableCodeError, setDisableCodeError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const disablePasswordRef = useRef<HTMLInputElement>(null);
  const disableCodeRef = useRef<HTMLInputElement>(null);
  const serverErrorId = "totp-server-error";

  useEffect(() => {
    let active = true;
    void fetchTotpStatus()
      .then((res) => {
        if (!active) return;
        setEnabled(res.enabled);
        setRecoveryRemaining(res.recovery_remaining);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleBeginSetup = async () => {
    setSubmitting(true);
    setServerError(null);
    setConfirmCodeError(null);
    try {
      const info = await beginTotpSetup();
      setSetupInfo(info);
      setConfirmCode("");
      setFreshRecoveryCodes(null);
      try {
        const dataUrl = await QRCode.toDataURL(info.otpauth_uri, { width: 176, margin: 1 });
        setQrDataUrl(dataUrl);
      } catch {
        setQrDataUrl("");
      }
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "生成两步验证密钥失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    if (confirmCode.trim().length < 6) {
      setConfirmCodeError("请输入认证器显示的 6 位动态码");
      document.getElementById("totp-confirm-code")?.focus();
      return;
    }
    setConfirmCodeError(null);
    setSubmitting(true);
    try {
      const res = await confirmTotpSetup(confirmCode.trim());
      setEnabled(res.enabled);
      setRecoveryRemaining(res.recovery_remaining);
      setFreshRecoveryCodes(res.recovery_codes);
      setSetupInfo(null);
      setConfirmCode("");
      toast.success("TOTP 两步验证已启用，请妥善保存一次性恢复码");
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "验证码校验失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const nextPwdErr = !disablePassword ? "请输入当前管理员密码" : null;
    const nextCodeErr = !disableCode.trim() ? "请输入 6 位动态码或恢复码" : null;
    setDisablePasswordError(nextPwdErr);
    setDisableCodeError(nextCodeErr);

    if (nextPwdErr || nextCodeErr) {
      if (nextPwdErr) {
        disablePasswordRef.current?.focus();
      } else {
        disableCodeRef.current?.focus();
      }
      return;
    }

    setSubmitting(true);
    try {
      await disableTotp(disablePassword, disableCode.trim());
      setEnabled(false);
      setRecoveryRemaining(0);
      setShowDisable(false);
      setDisablePassword("");
      setDisableCode("");
      setDisablePasswordError(null);
      setDisableCodeError(null);
      setFreshRecoveryCodes(null);
      toast.success("已关闭 TOTP 两步验证");
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "关闭两步验证失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="m3-outlined-card py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            {enabled ? (
              <ShieldCheck className="size-4 text-success" />
            ) : (
              <ShieldAlert className="size-4 text-warning" />
            )}
            <h2 className="text-sm font-semibold">两步验证 (TOTP 2FA)</h2>
            <Badge
              variant="secondary"
              className={`rounded-sm text-xs ${
                enabled
                  ? "bg-success/15 text-success"
                  : "bg-surface text-muted-foreground"
              }`}
            >
              {loading ? "加载中..." : enabled ? "已启用" : "未启用"}
            </Badge>
          </div>
          {enabled && (
            <span className="font-mono-num text-xs text-muted-foreground">
              剩余一次性恢复码：{recoveryRemaining} 组
            </span>
          )}
        </div>

        {!enabled && !setupInfo && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <p>
              使用 Google Authenticator、1Password、Bitwarden 或 Apple 密码绑定 6 位动态口令，防止密码泄露导致后台接管。
            </p>
            <Button
              type="button"
              size="sm"
              disabled={loading || submitting}
              onClick={() => void handleBeginSetup()}
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              启用两步验证
            </Button>
          </div>
        )}

        {setupInfo && (
          <div className="space-y-3 rounded-lg border border-border bg-surface/40 p-4 text-xs">
            <div className="font-medium text-foreground">
              第 1 步：使用认证器 App 扫描下方二维码（完全本地离线生成），或手动复制 Base32 密钥
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              {qrDataUrl && (
                <div className="shrink-0 self-start rounded-lg border border-border bg-white p-2 shadow-xs">
                  <img src={qrDataUrl} alt="TOTP 二维码" className="size-36" />
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-card px-3 py-2">
                <span className="text-muted-foreground">密钥：</span>
                <code className="min-w-0 flex-1 break-all font-mono-num text-xs font-semibold text-foreground">
                  {setupInfo.secret}
                </code>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void copyToClipboard(setupInfo.secret).then((ok) => {
                      if (!ok) {
                        toast.error("复制失败");
                        return;
                      }
                      setCopiedSecret(true);
                      toast.success("Base32 密钥已复制");
                      setTimeout(() => setCopiedSecret(false), 1800);
                    });
                  }}
                >
                  {copiedSecret ? (
                    <Check className="size-3 text-success" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                  <span>{copiedSecret ? "已复制" : "复制密钥"}</span>
                </Button>
                <a
                  href={setupInfo.otpauth_uri}
                  className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs text-primary hover:bg-surface"
                >
                  <ExternalLink className="size-3" />
                  <span>打开认证器</span>
                </a>
              </div>
              </div>
            </div>

            <form onSubmit={handleConfirmSetup} noValidate className="space-y-2.5 pt-1">
              <FormField
                id="totp-confirm-code"
                label="第 2 步：输入认证器生成的 6 位动态码以激活"
                labelClassName="text-xs text-foreground"
                error={confirmCodeError}
              >
                {(field) => (
                  <div className="flex flex-wrap items-center gap-3">
                    <InputOTP
                      id={field.id}
                      maxLength={6}
                      value={confirmCode}
                      onChange={(val) => {
                        setConfirmCode(val.replace(/\D/g, ""));
                        if (confirmCodeError) setConfirmCodeError(null);
                        if (serverError) setServerError(null);
                      }}
                      aria-invalid={field.ariaInvalid ?? (serverError ? true : undefined)}
                      aria-describedby={
                        [field.ariaDescribedBy, serverError ? serverErrorId : undefined]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    >
                      <InputOTPGroup>
                        <InputOTPSlot
                          index={0}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                        <InputOTPSlot
                          index={1}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                        <InputOTPSlot
                          index={2}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                      </InputOTPGroup>
                      <InputOTPSeparator />
                      <InputOTPGroup>
                        <InputOTPSlot
                          index={3}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                        <InputOTPSlot
                          index={4}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                        <InputOTPSlot
                          index={5}
                          className={cn(
                            "bg-card font-mono-num",
                            field.ariaInvalid && "border-destructive",
                          )}
                        />
                      </InputOTPGroup>
                    </InputOTP>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={submitting}
                      className="bg-primary text-on-primary hover:bg-primary-hover"
                    >
                      {submitting ? "验证中..." : "确认启用"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSetupInfo(null);
                        setConfirmCodeError(null);
                        setServerError(null);
                      }}
                    >
                      取消
                    </Button>
                  </div>
                )}
              </FormField>
            </form>
          </div>
        )}

        {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
          <div className="space-y-2.5 rounded-lg border border-warning/40 bg-warning/5 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                一次性恢复码（仅展示这一次，请立即离线保存）
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  void copyToClipboard(freshRecoveryCodes.join("\n")).then((ok) => {
                    if (!ok) {
                      toast.error("复制失败");
                      return;
                    }
                    setCopiedRecovery(true);
                    toast.success("已复制全部 8 组恢复码");
                    setTimeout(() => setCopiedRecovery(false), 1800);
                  });
                }}
              >
                {copiedRecovery ? (
                  <Check className="size-3 text-success" />
                ) : (
                  <Copy className="size-3" />
                )}
                <span>{copiedRecovery ? "已复制" : "复制全部"}</span>
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {freshRecoveryCodes.map((code) => (
                <code
                  key={code}
                  className="rounded border border-border bg-card px-2 py-1 text-center font-mono-num text-xs font-medium"
                >
                  {code}
                </code>
              ))}
            </div>
          </div>
        )}

        {enabled && (
          <div className="space-y-3">
            {!showDisable ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>登录管理控制台时需输入 6 位 TOTP 动态码（丢失设备时可使用一次性恢复码）。</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setShowDisable(true)}
                >
                  关闭两步验证
                </Button>
              </div>
            ) : (
              <form
                onSubmit={handleDisable}
                noValidate
                className="grid grid-cols-1 items-start gap-2.5 rounded-lg border border-border bg-surface/40 p-3.5 sm:grid-cols-3"
              >
                <FormInputField
                  id="totp-disable-password"
                  ref={disablePasswordRef}
                  label="当前管理员密码"
                  type="password"
                  autoComplete="current-password"
                  value={disablePassword}
                  onChange={(e) => {
                    setDisablePassword(e.target.value);
                    if (disablePasswordError) setDisablePasswordError(null);
                    if (serverError) setServerError(null);
                  }}
                  placeholder="当前管理员密码"
                  error={disablePasswordError}
                  aria-describedby={serverError ? serverErrorId : undefined}
                  className="bg-card text-xs"
                />
                <FormInputField
                  id="totp-disable-code"
                  ref={disableCodeRef}
                  label="6 位动态码或恢复码"
                  type="text"
                  autoComplete="one-time-code"
                  value={disableCode}
                  onChange={(e) => {
                    setDisableCode(e.target.value);
                    if (disableCodeError) setDisableCodeError(null);
                    if (serverError) setServerError(null);
                  }}
                  placeholder="6 位动态码或恢复码"
                  error={disableCodeError}
                  aria-describedby={serverError ? serverErrorId : undefined}
                  className="bg-card font-mono-num text-xs"
                />
                <div className="flex items-center gap-2 sm:pt-[22px]">
                  <Button
                    type="submit"
                    size="sm"
                    variant="destructive"
                    disabled={submitting}
                    className="flex-1"
                  >
                    {submitting ? "处理中..." : "确认关闭"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setShowDisable(false);
                      setDisablePassword("");
                      setDisableCode("");
                      setDisablePasswordError(null);
                      setDisableCodeError(null);
                      setServerError(null);
                    }}
                  >
                    取消
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}

        {serverError && (
          <Alert
            id={serverErrorId}
            variant="destructive"
            className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
          >
            <AlertDescription className="text-xs text-error">
              {serverError}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

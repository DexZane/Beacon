import { useState } from "react";
import { ArrowLeft, Fingerprint, KeyRound, Lock, Moon, ShieldCheck, Sun } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, FormInputField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { PageShell } from "@/components/ui/page-shell";
import { Spinner } from "@/components/ui/spinner";
import { isWebAuthnSupported } from "../utils/webauthn";
import { BeaconLogo } from "./BeaconLogo";

export interface LoginResult {
  ok: boolean;
  requiresTotp?: boolean;
  error?: string;
}

interface AdminLoginViewProps {
  siteName: string;
  dark: boolean;
  passkeyEnabled?: boolean;
  onToggleDark: () => void;
  onLogin: (
    username: string,
    password: string,
    totpCode?: string,
  ) => Promise<LoginResult>;
  onPasskeyLogin?: () => Promise<LoginResult>;
  onBackToPublic: () => void;
}

export function AdminLoginView({
  siteName,
  dark,
  passkeyEnabled,
  onToggleDark,
  onLogin,
  onPasskeyLogin,
  onBackToPublic,
}: AdminLoginViewProps) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [totpStep, setTotpStep] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [passkeySubmitting, setPasskeySubmitting] = useState(false);
  const canUsePasskey = Boolean(passkeyEnabled && onPasskeyLogin && isWebAuthnSupported());
  const loginErrorId = "beacon-login-error";
  const hasError = Boolean(error);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    if (!u || !password.trim()) {
      setError("请输入管理员账号与密码");
      return;
    }
    if (totpStep && !totpCode.trim()) {
      setError("请输入 6 位动态验证码或一次性恢复码");
      return;
    }
    setSubmitting(true);
    setError("");
    const res = await onLogin(u, password, totpStep ? totpCode.trim() : undefined);
    setSubmitting(false);
    if (res.requiresTotp) {
      setTotpStep(true);
      setTotpCode("");
      return;
    }
    if (!res.ok && res.error) {
      setError(res.error);
    }
  };

  return (
    <PageShell
      className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-14 text-foreground"
      header={
        <header className="fixed right-4 top-4 flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onBackToPublic}
            className="h-8 rounded-md border-border bg-card text-xs"
          >
            <ArrowLeft className="size-3.5" />
            <span>返回公开状态页</span>
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            onClick={onToggleDark}
            aria-label="切换明暗主题"
            className="h-8 w-8 rounded-md border-border bg-card"
          >
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
        </header>
      }
      mainClassName="w-full max-w-md animate-beacon-enter"
    >
        <Card className="m3-outlined-card w-full py-6">
          <CardContent className="space-y-6 px-6">
            <div className="space-y-2 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-xl bg-foreground text-background shadow-xs">
                <BeaconLogo size={22} />
              </div>
              <h1 className="text-xl font-semibold tracking-tight">{siteName}</h1>
              <p className="text-xs text-muted-foreground">
                {totpStep
                  ? "两步验证 · 请输入认证器 6 位动态码或恢复码"
                  : "管理控制面登录 · 请使用管理员账号继续"}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {!totpStep ? (
                <>
                  <FormInputField
                    id="beacon-username"
                    label="管理员账号"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    aria-invalid={hasError ? true : undefined}
                    aria-describedby={hasError ? loginErrorId : undefined}
                    className="bg-surface/70"
                  />

                  <FormInputField
                    id="beacon-password"
                    label="访问密码"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入管理员密码"
                    aria-invalid={hasError ? true : undefined}
                    aria-describedby={hasError ? loginErrorId : undefined}
                    className="bg-surface/70"
                  />
                </>
              ) : (
                <div className="space-y-3">
                  <FormField
                    id="beacon-totp"
                    label={useRecoveryCode ? "一次性恢复码" : "6 位动态验证码"}
                    labelExtra={
                      <button
                        type="button"
                        onClick={() => {
                          setTotpStep(false);
                          setTotpCode("");
                          setUseRecoveryCode(false);
                          setError("");
                        }}
                        className="inline-flex min-h-6 min-w-6 items-center text-xs text-primary hover:underline"
                      >
                        返回修改账号密码
                      </button>
                    }
                    className="space-y-3"
                  >
                    {(field) =>
                      !useRecoveryCode ? (
                        <div className="flex justify-center py-1">
                          <InputOTP
                            id={field.id}
                            maxLength={6}
                            autoFocus
                            value={totpCode}
                            onChange={(val) => setTotpCode(val.replace(/\D/g, ""))}
                            aria-invalid={hasError ? true : undefined}
                            aria-describedby={hasError ? loginErrorId : undefined}
                          >
                            <InputOTPGroup>
                              <InputOTPSlot index={0} className="h-11 w-10 font-mono-num text-base" />
                              <InputOTPSlot index={1} className="h-11 w-10 font-mono-num text-base" />
                              <InputOTPSlot index={2} className="h-11 w-10 font-mono-num text-base" />
                            </InputOTPGroup>
                            <InputOTPSeparator />
                            <InputOTPGroup>
                              <InputOTPSlot index={3} className="h-11 w-10 font-mono-num text-base" />
                              <InputOTPSlot index={4} className="h-11 w-10 font-mono-num text-base" />
                              <InputOTPSlot index={5} className="h-11 w-10 font-mono-num text-base" />
                            </InputOTPGroup>
                          </InputOTP>
                        </div>
                      ) : (
                        <Input
                          id={field.id}
                          type="text"
                          autoComplete="one-time-code"
                          autoFocus
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value)}
                          placeholder="例如 XXXX-XXXX"
                          aria-invalid={hasError ? true : undefined}
                          aria-describedby={hasError ? loginErrorId : undefined}
                          className="bg-surface/70 text-center font-mono-num text-base tracking-widest"
                        />
                      )
                    }
                  </FormField>

                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setUseRecoveryCode((v) => !v);
                        setTotpCode("");
                        setError("");
                      }}
                      className="inline-flex min-h-6 min-w-6 items-center text-xs text-muted-foreground hover:text-primary hover:underline"
                    >
                      {useRecoveryCode ? "改用 6 位认证器动态码" : "丢失设备？使用一次性恢复码"}
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <Alert
                  id={loginErrorId}
                  variant="destructive"
                  className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
                >
                  <AlertDescription className="text-xs text-error">
                    {error}
                  </AlertDescription>
                </Alert>
              )}

              <Button
                type="submit"
                disabled={submitting || passkeySubmitting}
                className="w-full bg-primary text-on-primary hover:bg-primary-hover"
              >
                {submitting ? (
                  <Spinner className="size-3.5" />
                ) : totpStep ? (
                  <KeyRound className="size-3.5" />
                ) : (
                  <Lock className="size-3.5" />
                )}
                <span>
                  {submitting
                    ? "正在验证..."
                    : totpStep
                      ? "验证并登录"
                      : "登录管理控制台"}
                </span>
              </Button>

              {!totpStep && canUsePasskey && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting || passkeySubmitting}
                  className="w-full"
                  onClick={async () => {
                    if (!onPasskeyLogin) return;
                    setPasskeySubmitting(true);
                    setError("");
                    const res = await onPasskeyLogin();
                    setPasskeySubmitting(false);
                    if (!res.ok && res.error) {
                      setError(res.error);
                    }
                  }}
                >
                  {passkeySubmitting ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Fingerprint className="size-3.5 text-primary" />
                  )}
                  <span>{passkeySubmitting ? "等待 Passkey 验证..." : "使用 Passkey 一键无密登录"}</span>
                </Button>
              )}
            </form>

            <div className="flex items-start gap-2 rounded-md border border-border bg-surface/60 px-3 py-2.5 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <p>已启用加密会话认证、连续失败登录限流与 TOTP 两步验证保护。</p>
            </div>
          </CardContent>
        </Card>
    </PageShell>
  );
}

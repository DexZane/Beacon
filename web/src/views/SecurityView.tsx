import { useRef, useState } from "react";
import { KeyRound, ShieldCheck, Ticket } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormInputField } from "@/components/ui/form-field";
import { changeAdminPassword } from "../api/client";
import { ActiveSessionsCard } from "../components/ActiveSessionsCard";
import { ApiTokensCard } from "../components/ApiTokensCard";
import { PasskeySecurityCard } from "../components/PasskeySecurityCard";
import { TotpSecurityCard } from "../components/TotpSecurityCard";

interface SecurityViewProps {
  adminUsername: string;
  appVer: string;
}

export function SecurityView({ adminUsername, appVer }: SecurityViewProps) {
  const [oldPasswordDraft, setOldPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [oldPasswordError, setOldPasswordError] = useState<string | null>(null);
  const [newPasswordError, setNewPasswordError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const oldPasswordRef = useRef<HTMLInputElement>(null);
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "security-password-server-error";

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const nextOldErr = !oldPasswordDraft ? "请输入当前管理员密码" : null;
    const nextNewErr = newPasswordDraft.length < 8 ? "新密码长度至少 8 位" : null;
    setOldPasswordError(nextOldErr);
    setNewPasswordError(nextNewErr);

    if (nextOldErr || nextNewErr) {
      if (nextOldErr) {
        oldPasswordRef.current?.focus();
      } else {
        newPasswordRef.current?.focus();
      }
      return;
    }

    setSubmitting(true);
    try {
      await changeAdminPassword(oldPasswordDraft, newPasswordDraft);
      setOldPasswordDraft("");
      setNewPasswordDraft("");
      setOldPasswordError(null);
      setNewPasswordError(null);
      toast.success("管理员密码已更新，其他历史会话已自动注销");
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-6xl space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">凭证与安全</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            管理管理员登录凭据、Passkey / TOTP 双因素认证、活跃会话与外部只读 API Token
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-surface px-3 py-1 font-mono-num text-xs text-muted-foreground"
        >
          {adminUsername} · {appVer}
        </Badge>
      </div>

      {/* Section 1: Admin Password (4:8 Settings Split Layout) */}
      <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
        <div className="space-y-1 lg:col-span-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <KeyRound className="size-4 text-primary" />
            <h2>管理员凭据</h2>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            定期轮换管理员密码可降低凭据泄露风险。修改密码后，当前设备以外的历史登录会话将立即注销。
          </p>
        </div>
        <div className="lg:col-span-8">
          <Card className="m3-outlined-card py-5">
            <CardContent className="space-y-4 px-5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>当前账号</span>
                <span className="font-mono-num font-semibold text-foreground">
                  {adminUsername}
                </span>
              </div>
              <form
                onSubmit={handleChangePassword}
                noValidate
                className="space-y-3"
              >
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-end gap-3">
                  <FormInputField
                    id="security-current-password"
                    ref={oldPasswordRef}
                    label="当前密码"
                    type="password"
                    autoComplete="current-password"
                    value={oldPasswordDraft}
                    onChange={(e) => {
                      setOldPasswordDraft(e.target.value);
                      if (oldPasswordError) setOldPasswordError(null);
                      if (submitError) setSubmitError(null);
                    }}
                    placeholder="当前密码"
                    error={oldPasswordError}
                    aria-describedby={submitError ? submitErrorId : undefined}
                    className="bg-surface/60"
                  />
                  <FormInputField
                    id="security-new-password"
                    ref={newPasswordRef}
                    label="新密码（至少 8 位）"
                    type="password"
                    autoComplete="new-password"
                    value={newPasswordDraft}
                    onChange={(e) => {
                      setNewPasswordDraft(e.target.value);
                      if (newPasswordError) setNewPasswordError(null);
                      if (submitError) setSubmitError(null);
                    }}
                    placeholder="新密码（至少 8 位）"
                    error={newPasswordError}
                    aria-describedby={submitError ? submitErrorId : undefined}
                    className="bg-surface/60"
                  />
                  <div>
                    <Button
                      type="submit"
                      disabled={submitting}
                      className="w-full bg-primary text-on-primary hover:bg-primary-hover"
                    >
                      {submitting ? "更新中..." : "更新管理员密码"}
                    </Button>
                  </div>
                </div>
                {submitError && (
                  <Alert
                    id={submitErrorId}
                    variant="destructive"
                    className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
                  >
                    <AlertDescription className="text-xs text-error">
                      {submitError}
                    </AlertDescription>
                  </Alert>
                )}
              </form>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Section 2: MFA & Passkey */}
      <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
        <div className="space-y-1 lg:col-span-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck className="size-4 text-primary" />
            <h2>无密码与双因素认证</h2>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            绑定硬件安全密钥 / Touch ID（Passkey）或动态口令（TOTP），在登录与高危操作二次验证（Step-Up）时提供强保护。
          </p>
        </div>
        <div className="space-y-4 lg:col-span-8">
          <PasskeySecurityCard />
          <TotpSecurityCard />
        </div>
      </section>

      {/* Section 3: Active Sessions & API Tokens */}
      <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
        <div className="space-y-1 lg:col-span-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Ticket className="size-4 text-primary" />
            <h2>活跃会话与 API Token</h2>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            查看并随时吊销已签发的浏览器会话，或为第三方自动化脚本签发只读 API 令牌。
          </p>
        </div>
        <div className="space-y-4 lg:col-span-8">
          <ActiveSessionsCard />
          <ApiTokensCard />
        </div>
      </section>
    </div>
  );
}

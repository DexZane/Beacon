import { useEffect, useRef, useState } from "react";
import { Fingerprint, KeyRound, Loader2, ShieldCheck } from "lucide-react";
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
import { LangRegion } from "@/components/ui/lang-region";
import { FormInputField } from "@/components/ui/form-field";
import { fetchStepUpStatus, verifyStepUp } from "../api/client";
import { isWebAuthnSupported, verifyStepUpWithPasskey } from "../utils/webauthn";

interface StepUpAuthModalProps {
  open: boolean;
  reason?: string;
  passkeyEnabled?: boolean;
  onSuccess: () => void;
  onCancel: () => void;
}

export function StepUpAuthModal({
  open,
  reason,
  passkeyEnabled = false,
  onSuccess,
  onCancel,
}: StepUpAuthModalProps) {
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [canUsePasskey, setCanUsePasskey] = useState(passkeyEnabled);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const passwordInputRef = useRef<HTMLInputElement>(null);
  const serverErrorId = "stepup-auth-error";

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setTotpCode("");
    setPasswordError(null);
    setServerError(null);
    setSubmitting(false);
    setPasskeyBusy(false);
    setCanUsePasskey(passkeyEnabled && isWebAuthnSupported());
    if (isWebAuthnSupported()) {
      void fetchStepUpStatus()
        .then((st) => {
          if (typeof st.passkey_enabled === "boolean") {
            setCanUsePasskey(st.passkey_enabled);
          }
        })
        .catch(() => undefined);
    }
  }, [open, passkeyEnabled]);

  const handlePasskeyStepUp = async () => {
    setPasskeyBusy(true);
    setPasswordError(null);
    setServerError(null);
    try {
      await verifyStepUpWithPasskey();
      onSuccess();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Passkey 二次验证失败");
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    if (!password.trim()) {
      setPasswordError("请输入管理员密码");
      passwordInputRef.current?.focus();
      return;
    }
    setPasswordError(null);
    setSubmitting(true);
    try {
      await verifyStepUp(password, totpCode.trim() || undefined);
      onSuccess();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "二次安全校验失败");
    } finally {
      setSubmitting(false);
    }
  };

  const busy = submitting || passkeyBusy;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel();
        }
      }}
    >
      <LangRegion lang="zh-CN" asChild>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <ShieldCheck className="size-4" />
            </div>
            <div>
              <DialogTitle className="text-base">高危操作二次安全验证</DialogTitle>
              <DialogDescription className="text-xs">
                {reason || "请确认管理员身份以继续执行此敏感操作，验证后 10 分钟内有效。"}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {canUsePasskey && (
          <div className="space-y-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              className="w-full gap-2"
              disabled={busy}
              onClick={() => void handlePasskeyStepUp()}
            >
              {passkeyBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Fingerprint className="size-4 text-primary" />
              )}
              <span>使用 Passkey / 生物识别一键验证</span>
            </Button>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              <span>或使用密码验证</span>
              <span className="h-px flex-1 bg-border" />
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-3.5 pt-1">
          <FormInputField
            id="stepup-password"
            ref={passwordInputRef}
            label="管理员密码"
            labelClassName="text-foreground"
            type="password"
            autoComplete="current-password"
            autoFocus={!canUsePasskey}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (passwordError) setPasswordError(null);
              if (serverError) setServerError(null);
            }}
            placeholder="输入当前管理员密码"
            disabled={busy}
            error={passwordError}
            aria-invalid={passwordError || serverError ? true : undefined}
            aria-describedby={serverError ? serverErrorId : undefined}
          />

          <FormInputField
            id="stepup-totp"
            label="两步验证码（如已开启 TOTP）"
            labelClassName="text-foreground"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={totpCode}
            onChange={(e) => {
              setTotpCode(e.target.value);
              if (serverError) setServerError(null);
            }}
            placeholder="6 位动态码或一次性恢复码（可选）"
            disabled={busy}
            aria-invalid={serverError ? true : undefined}
            aria-describedby={serverError ? serverErrorId : undefined}
          />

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

          <DialogFooter className="gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onCancel}
            >
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {submitting ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <KeyRound className="mr-1.5 size-3.5" />
              )}
              <span>验证并继续</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      </LangRegion>
    </Dialog>
  );
}

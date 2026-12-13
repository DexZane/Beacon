import { useEffect, useState } from "react";
import { KeyRound, Loader2, ShieldCheck } from "lucide-react";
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
import { verifyStepUp } from "../api/client";

interface StepUpAuthModalProps {
  open: boolean;
  reason?: string;
  onSuccess: () => void;
  onCancel: () => void;
}

export function StepUpAuthModal({
  open,
  reason,
  onSuccess,
  onCancel,
}: StepUpAuthModalProps) {
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPassword("");
      setTotpCode("");
      setErrorMsg(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setErrorMsg("请输入管理员密码");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await verifyStepUp(password, totpCode.trim() || undefined);
      onSuccess();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "二次安全校验失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) {
          onCancel();
        }
      }}
    >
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

        <form onSubmit={handleSubmit} className="space-y-3.5 pt-1">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="stepup-password">
              管理员密码
            </label>
            <Input
              id="stepup-password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入当前管理员密码"
              disabled={submitting}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="stepup-totp">
              两步验证码（如已开启 TOTP）
            </label>
            <Input
              id="stepup-totp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder="6 位动态码或一次性恢复码（可选）"
              disabled={submitting}
            />
          </div>

          {errorMsg && (
            <div className="rounded-md border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
              {errorMsg}
            </div>
          )}

          <DialogFooter className="gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onCancel}
            >
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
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
    </Dialog>
  );
}

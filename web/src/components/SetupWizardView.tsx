import { useMemo, useState } from "react";
import { CheckCircle2, Moon, ShieldCheck, Sun } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageShell } from "@/components/ui/page-shell";
import { Spinner } from "@/components/ui/spinner";
import type { PublicViewMode, SetupRequest } from "../types/contract";
import { BeaconLogo } from "./BeaconLogo";

interface SetupWizardViewProps {
  defaultSiteName: string;
  dark: boolean;
  onToggleDark: () => void;
  onSetup: (req: SetupRequest) => Promise<string | null>;
}

export function SetupWizardView({
  defaultSiteName,
  dark,
  onToggleDark,
  onSetup,
}: SetupWizardViewProps) {
  const [siteName, setSiteName] = useState(defaultSiteName || "Beacon 观测台");
  const [publicViewMode, setPublicViewMode] = useState<PublicViewMode>("minimal");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const pwdStrength = useMemo(() => {
    if (!password) return { level: 0, label: "未输入" };
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
    if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
    if (score <= 1) return { level: 1, label: "较弱" };
    if (score === 2) return { level: 2, label: "中等" };
    if (score === 3) return { level: 3, label: "良好" };
    return { level: 4, label: "强" };
  }, [password]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    if (!u) {
      setError("管理员账号不能为空");
      return;
    }
    if (password.length < 8) {
      setError("管理员密码长度至少需要 8 位");
      return;
    }
    if (password !== confirmPwd) {
      setError("两次输入的密码不一致");
      return;
    }
    setSubmitting(true);
    setError("");
    const errMsg = await onSetup({
      username: u,
      password,
      site_name: siteName.trim() || "Beacon 观测台",
      public_view_mode: publicViewMode,
    });
    setSubmitting(false);
    if (errMsg) {
      setError(errMsg);
    }
  };

  return (
    <PageShell
      className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-14 text-foreground"
      header={
        <header className="fixed right-4 top-4 flex items-center gap-2">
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
        <Card className="apple-card w-full border-0 py-6">
          <CardContent className="space-y-5 px-6">
            <div className="space-y-2 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-xl bg-foreground text-background shadow-xs">
                <BeaconLogo size={22} />
              </div>
              <h1 className="text-xl font-semibold tracking-tight">首次初始化 Beacon 控制面</h1>
              <p className="text-xs text-muted-foreground">
                配置站点信息与管理员凭据，初始化完成后自动签发节点接入令牌
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="setup-site-name" className="text-xs font-medium text-muted-foreground">
                  观测台站点名称
                </Label>
                <Input
                  id="setup-site-name"
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  placeholder="Beacon 观测台"
                  className="bg-surface/70"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  公开状态页默认风格
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ["minimal", "极简专业视图"],
                      ["spatial", "空间浅色视图"],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPublicViewMode(mode)}
                      className={`flex items-center justify-between rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                        publicViewMode === mode
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-surface/60 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span>{label}</span>
                      {publicViewMode === mode && <CheckCircle2 className="size-3.5" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="setup-admin-username" className="text-xs font-medium text-muted-foreground">
                  管理员账号
                </Label>
                <Input
                  id="setup-admin-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="bg-surface/70"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="setup-admin-password" className="text-xs font-medium text-muted-foreground">
                    管理员密码（至少 8 位）
                  </Label>
                  <Input
                    id="setup-admin-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入高强度密码"
                    className="bg-surface/70"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="setup-confirm-password" className="text-xs font-medium text-muted-foreground">
                    确认密码
                  </Label>
                  <Input
                    id="setup-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    placeholder="再次输入密码"
                    className="bg-surface/70"
                  />
                </div>
              </div>

              {password && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <div className="flex flex-1 gap-1">
                    {[1, 2, 3, 4].map((n) => (
                      <span
                        key={n}
                        className={`h-1 flex-1 rounded-full transition-colors ${
                          pwdStrength.level >= n
                            ? pwdStrength.level <= 1
                              ? "bg-error"
                              : pwdStrength.level === 2
                                ? "bg-warning"
                                : "bg-success"
                            : "bg-border"
                        }`}
                      />
                    ))}
                  </div>
                  <span>密码强度：{pwdStrength.label}</span>
                </div>
              )}

              {error && (
                <Alert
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
                disabled={submitting}
                className="w-full bg-primary text-on-primary hover:bg-primary-hover"
              >
                {submitting ? <Spinner className="size-3.5" /> : null}
                <span>{submitting ? "正在初始化..." : "完成初始化并进入控制台"}</span>
              </Button>
            </form>

            <div className="flex items-start gap-2 rounded-md border border-border bg-surface/60 px-3 py-2.5 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <p>凭据完成安全加密保存后，初始引导入口将自动关闭以保障系统安全。</p>
            </div>
          </CardContent>
        </Card>
    </PageShell>
  );
}

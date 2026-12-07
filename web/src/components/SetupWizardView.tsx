import { useState } from "react";
import { CheckCircle2, Loader2, Moon, ShieldCheck, Sun } from "lucide-react";
import { BlurFade } from "@/components/ui/blur-fade";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-surface px-4 py-10 text-foreground">
      <div className="fixed top-4 right-4 flex items-center gap-2">
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          onClick={onToggleDark}
          aria-label="切换明暗主题"
          className="bg-card"
        >
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>
      </div>

      <BlurFade delay={0.04} duration={0.35} offset={10} className="w-full max-w-[460px]">
        <Card className="relative w-full overflow-hidden rounded-xl py-6 shadow-none">
          <BorderBeam
            size={110}
            duration={10}
            borderWidth={1.5}
            colorFrom="#097fe8"
            colorTo="#12833c"
          />
          <CardContent className="space-y-5 px-6">
            <div className="space-y-2 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-xl bg-foreground text-background">
                <BeaconLogo size={22} />
              </div>
              <h1 className="text-xl font-bold tracking-tight">首次初始化 Beacon 控制面</h1>
              <p className="text-xs text-text-secondary">
                创建初始管理员凭据并生成高强度随机 Agent 注册令牌
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  观测台站点名称
                </label>
                <Input
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  placeholder="Beacon 观测台"
                  className="bg-surface shadow-none"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-text-secondary">
                  公开看板默认视图风格
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ["minimal", "极简专业视图"],
                      ["spatial", "空间玻璃视图"],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPublicViewMode(mode)}
                      className={`flex items-center justify-between rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                        publicViewMode === mode
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-surface text-text-secondary hover:text-foreground"
                      }`}
                    >
                      <span>{label}</span>
                      {publicViewMode === mode && <CheckCircle2 className="size-3.5" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  管理员账号
                </label>
                <Input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="bg-surface shadow-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">
                    管理员密码（至少 8 位）
                  </label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入高强度密码"
                    className="bg-surface shadow-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-text-secondary">
                    确认密码
                  </label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    placeholder="再次输入密码"
                    className="bg-surface shadow-none"
                  />
                </div>
              </div>

              {error && (
                <div className="rounded-md border border-error/25 bg-error/10 px-3 py-2 text-xs text-error">
                  {error}
                </div>
              )}

              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
                <span>{submitting ? "正在初始化..." : "完成初始化并进入控制台"}</span>
              </Button>
            </form>

            <div className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2.5 text-[11px] text-text-secondary">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <p>
                密码经 bcrypt 单向哈希存储于本地 core.db，初始化接口在完成后将永久锁定关闭。
              </p>
            </div>
          </CardContent>
        </Card>
      </BlurFade>
    </div>
  );
}

import { useState } from "react";
import { ArrowLeft, Loader2, Lock, Moon, ShieldCheck, Sun } from "lucide-react";
import { BlurFade } from "@/components/ui/blur-fade";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { BeaconLogo } from "./BeaconLogo";

interface AdminLoginViewProps {
  siteName: string;
  dark: boolean;
  onToggleDark: () => void;
  onLogin: (username: string, password: string) => Promise<string | null>;
  onBackToPublic: () => void;
}

export function AdminLoginView({
  siteName,
  dark,
  onToggleDark,
  onLogin,
  onBackToPublic,
}: AdminLoginViewProps) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = username.trim();
    if (!u || !password.trim()) {
      setError("请输入管理员账号与密码");
      return;
    }
    setSubmitting(true);
    setError("");
    const errMsg = await onLogin(u, password);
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
          size="sm"
          variant="outline"
          onClick={onBackToPublic}
          className="bg-card"
        >
          <ArrowLeft className="size-3.5" />
          <span>返回公开看板</span>
        </Button>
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

      <BlurFade delay={0.04} duration={0.35} offset={10} className="w-full max-w-[400px]">
        <Card className="relative w-full overflow-hidden rounded-xl py-6 shadow-none">
          <BorderBeam
            size={96}
            duration={9}
            borderWidth={1.5}
            colorFrom="#097fe8"
            colorTo="#9c7054"
          />
          <CardContent className="space-y-6 px-6">
            <div className="space-y-2 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-xl bg-foreground text-background">
                <BeaconLogo size={22} />
              </div>
              <h1 className="text-xl font-bold tracking-tight">{siteName}</h1>
              <p className="text-xs text-text-secondary">
                管理控制面身份验证 · 登录一次后将通过持久 HttpOnly Cookie 保持会话
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="beacon-username"
                  className="block text-xs font-medium text-text-secondary"
                >
                  管理员账号
                </label>
                <Input
                  id="beacon-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="bg-surface shadow-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="beacon-password"
                  className="block text-xs font-medium text-text-secondary"
                >
                  访问密码
                </label>
                <Input
                  id="beacon-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入管理员密码"
                  className="bg-surface shadow-none"
                />
              </div>

              {error && (
                <BlurFade duration={0.2} offset={4}>
                  <div className="rounded-md border border-error/25 bg-error/10 px-3 py-2 text-xs text-error">
                    {error}
                  </div>
                </BlurFade>
              )}

              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Lock className="size-3.5" />
                )}
                <span>{submitting ? "正在验证..." : "登录管理控制台"}</span>
              </Button>
            </form>

            <div className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2.5 text-[11px] text-text-secondary">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <div className="space-y-0.5">
                <p>由 Go 后端签发同源 HttpOnly 会话 Cookie，并内置 Origin 校验与连续失败防爆破保护。</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </BlurFade>
    </div>
  );
}

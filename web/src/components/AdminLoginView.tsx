import { useState } from "react";
import { ArrowLeft, Lock, Moon, ShieldCheck, Sun } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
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
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="fixed right-4 top-4 flex items-center gap-2">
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
      </div>

      <div className="w-full max-w-md animate-beacon-enter">
        <Card className="apple-card w-full border-0 py-6">
          <CardContent className="space-y-6 px-6">
            <div className="space-y-2 text-center">
              <div className="mx-auto grid size-11 place-items-center rounded-xl bg-foreground text-background shadow-xs">
                <BeaconLogo size={22} />
              </div>
              <h1 className="text-xl font-semibold tracking-tight">{siteName}</h1>
              <p className="text-xs text-muted-foreground">
                管理控制面登录 · 请使用管理员账号继续
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label
                  htmlFor="beacon-username"
                  className="text-xs font-medium text-muted-foreground"
                >
                  管理员账号
                </Label>
                <Input
                  id="beacon-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="bg-surface/70"
                />
              </div>

              <div className="space-y-1.5">
                <Label
                  htmlFor="beacon-password"
                  className="text-xs font-medium text-muted-foreground"
                >
                  访问密码
                </Label>
                <Input
                  id="beacon-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入管理员密码"
                  className="bg-surface/70"
                />
              </div>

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
                {submitting ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Lock className="size-3.5" />
                )}
                <span>{submitting ? "正在验证..." : "登录管理控制台"}</span>
              </Button>
            </form>

            <div className="flex items-start gap-2 rounded-md border border-border bg-surface/60 px-3 py-2.5 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <p>已启用加密会话认证与连续失败登录限流保护。</p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

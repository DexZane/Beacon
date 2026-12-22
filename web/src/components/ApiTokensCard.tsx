import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Key, ShieldAlert, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { createApiToken, fetchApiTokens, revokeApiToken } from "../api/client";
import type { APIToken, APITokenScope } from "../types/contract";
import { copyToClipboard } from "../utils/clipboard";
import { formatDateTime } from "../utils/format";

const TOKEN_SCOPES: Array<{ id: APITokenScope; label: string }> = [
  { id: "nodes:read", label: "nodes:read" },
  { id: "metrics:read", label: "metrics:read" },
  { id: "probes:read", label: "probes:read" },
  { id: "events:read", label: "events:read" },
];

export function ApiTokensCard() {
  const [tokens, setTokens] = useState<APIToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["nodes:read", "metrics:read"]);
  const [expiresDays, setExpiresDays] = useState("");
  const [creating, setCreating] = useState(false);

  const [newRawToken, setNewRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [revokingToken, setRevokingToken] = useState<APIToken | null>(null);

  const loadTokens = useCallback(async () => {
    try {
      const list = await fetchApiTokens();
      setTokens(list ?? []);
    } catch {
      // ignore if unavailable
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const toggleScope = (scope: string) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.warning("请输入 API Token 名称");
      return;
    }
    if (scopes.length === 0) {
      toast.warning("请至少选择一个只读作用域");
      return;
    }
    const daysNum = expiresDays.trim() ? Math.round(Number(expiresDays)) : undefined;
    if (daysNum !== undefined && (Number.isNaN(daysNum) || daysNum <= 0)) {
      toast.warning("有效天数必须为正整数，留空表示永不过期");
      return;
    }

    setCreating(true);
    try {
      const res = await createApiToken({
        name: name.trim(),
        scopes,
        expires_in_days: daysNum,
      });
      setTokens((prev) => [res.token, ...prev]);
      setNewRawToken(res.raw_token);
      setCopiedToken(false);
      setName("");
      setExpiresDays("");
      toast.success(`已创建只读 API Token「${res.token.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建 API Token 失败");
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokingToken) return;
    const token = revokingToken;
    try {
      await revokeApiToken(token.id);
      setTokens((prev) =>
        prev.map((t) => (t.id === token.id ? { ...t, revoked: true } : t)),
      );
      setRevokingToken(null);
      toast.success(`已吊销 API Token「${token.name}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "吊销 API Token 失败");
    }
  };

  const handleCopyRawToken = () => {
    if (!newRawToken) return;
    void copyToClipboard(newRawToken).then((ok) => {
      if (!ok) {
        toast.error("复制失败，请手动选中令牌复制");
        return;
      }
      setCopiedToken(true);
      toast.success("API Token 已复制到剪贴板");
      setTimeout(() => setCopiedToken(false), 1800);
    });
  };

  return (
    <>
      <Card className="apple-card border-0 py-5">
        <CardContent className="space-y-4 px-5">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Key className="size-4 text-primary" />
              <h2 className="text-sm font-semibold">只读 API Tokens</h2>
            </div>
            <span className="text-xs text-muted-foreground">用于外部只读接入 Bearer 鉴权</span>
          </div>

          {newRawToken && (
            <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
                  <ShieldAlert className="size-3.5" />
                  令牌仅显示这一次，关闭后无法再次查看完整明文
                </span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => setNewRawToken(null)}
                  aria-label="关闭明文提示"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              <div className="flex items-center gap-2 rounded border border-border bg-card px-2.5 py-2">
                <code className="min-w-0 flex-1 overflow-x-auto font-mono-num text-xs">
                  {newRawToken}
                </code>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={handleCopyRawToken}
                >
                  {copiedToken ? (
                    <Check className="size-3.5 text-success" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                  <span>{copiedToken ? "已复制" : "复制"}</span>
                </Button>
              </div>
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="space-y-3 rounded-md border border-border bg-surface/60 p-3.5"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input
                aria-label="只读令牌名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="令牌名称 (如: Grafana 同步)"
                className="h-8 bg-card text-xs sm:col-span-2"
              />
              <Input
                aria-label="令牌有效天数"
                type="number"
                min="1"
                value={expiresDays}
                onChange={(e) => setExpiresDays(e.target.value)}
                placeholder="有效天数 (留空=永不过期)"
                className="h-8 bg-card font-mono-num text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-xs text-muted-foreground">作用域:</span>
                {TOKEN_SCOPES.map((sc) => (
                  <label
                    key={sc.id}
                    className="inline-flex cursor-pointer items-center gap-1.5 font-mono-num text-xs"
                  >
                    <Checkbox
                      aria-label={`作用域 ${sc.label}`}
                      checked={scopes.includes(sc.id)}
                      onCheckedChange={() => toggleScope(sc.id)}
                    />
                    <span>{sc.label}</span>
                  </label>
                ))}
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={creating}
                className="h-8 bg-primary text-xs text-on-primary hover:bg-primary-hover"
              >
                {creating ? "创建中..." : "创建只读令牌"}
              </Button>
            </div>
          </form>

          <div className="space-y-2">
            {!loading && tokens.length === 0 && (
              <div className="py-4 text-center text-xs text-muted-foreground">
                暂无只读 API Token。可用于外部系统通过{" "}
                <code className="font-mono-num">Authorization: Bearer</code> 读取监控数据。
              </div>
            )}

            {tokens.map((tok) => (
              <div
                key={tok.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface/50 p-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{tok.name}</span>
                    <code className="rounded bg-card px-1.5 py-0.5 font-mono-num text-xs text-muted-foreground">
                      {tok.prefix}...
                    </code>
                    {tok.revoked ? (
                      <Badge
                        variant="secondary"
                        className="rounded-sm bg-error/10 px-1.5 py-0 text-xs text-error"
                      >
                        已吊销
                      </Badge>
                    ) : (
                      <Badge
                        variant="secondary"
                        className="rounded-sm bg-success/10 px-1.5 py-0 text-xs text-success"
                      >
                        有效
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(tok.scopes ?? []).map((sc) => (
                      <Badge
                        key={sc}
                        variant="outline"
                        className="bg-card px-1.5 py-0 font-mono-num text-xs text-muted-foreground"
                      >
                        {sc}
                      </Badge>
                    ))}
                  </div>
                  <div className="font-mono-num text-xs text-text-muted">
                    创建: {formatDateTime(tok.created_at)} · 到期:{" "}
                    {tok.expires_at > 0 ? formatDateTime(tok.expires_at) : "永不过期"} · 最近使用:{" "}
                    {tok.last_used_at > 0 ? formatDateTime(tok.last_used_at) : "未使用"}
                  </div>
                </div>

                {!tok.revoked && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setRevokingToken(tok)}
                    className="border-error/30 text-error hover:bg-error/10"
                  >
                    <Trash2 className="size-3" />
                    <span>吊销</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(revokingToken)}
        onOpenChange={(open) => {
          if (!open) setRevokingToken(null);
        }}
        title="确认吊销 API Token"
        description={
          revokingToken
            ? `吊销令牌「${revokingToken.name}」后，使用该令牌的所有外部调用将立即被拒绝。`
            : ""
        }
        confirmLabel="确认吊销"
        destructive
        onConfirm={handleConfirmRevoke}
      />
    </>
  );
}

import { useEffect, useState } from "react";
import { Fingerprint, KeyRound, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormInputField } from "@/components/ui/form-field";
import { deletePasskey, fetchPasskeys } from "../api/client";
import type { PasskeyItem } from "../types/contract";
import { isWebAuthnSupported, registerPasskey } from "../utils/webauthn";

export function PasskeySecurityCard() {
  const [items, setItems] = useState<PasskeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PasskeyItem | null>(null);
  const [deviceName, setDeviceName] = useState("");
  const [serverError, setServerError] = useState<string | null>(null);
  const supported = isWebAuthnSupported();
  const serverErrorId = "passkey-server-error";

  const load = async () => {
    setLoading(true);
    try {
      const list = await fetchPasskeys();
      setItems(list ?? []);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supported || registering) return;
    setRegistering(true);
    setServerError(null);
    try {
      const fallbackName =
        deviceName.trim() ||
        (/Mac/i.test(navigator.userAgent)
          ? "Mac Touch ID"
          : /iPhone|iPad/i.test(navigator.userAgent)
            ? "iOS Passkey"
            : /Windows/i.test(navigator.userAgent)
              ? "Windows Hello"
              : "安全密钥");
      const saved = await registerPasskey(fallbackName);
      setItems((prev) => [saved, ...prev]);
      setDeviceName("");
      toast.success(`已绑定 Passkey：${saved.name}`);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "绑定 Passkey 失败");
    } finally {
      setRegistering(false);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    setDeletingId(id);
    setServerError(null);
    try {
      await deletePasskey(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      toast.success(`已移除 Passkey：${name}`);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "移除 Passkey 失败");
    } finally {
      setDeletingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    await handleDelete(target.id, target.name);
  };

  return (
    <>
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Fingerprint className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">Passkey 无密码通行密钥 ({items.length})</h3>
          </div>
          <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
            WEBAUTHN
          </Badge>
        </div>

        <p className="text-xs text-muted-foreground">
          支持使用 Touch ID、Face ID、Windows Hello 或 YubiKey 等硬件安全密钥一键免密登录管理后台（需 HTTPS 或 localhost 环境）。
        </p>

        {!supported && (
          <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            当前浏览环境不支持 WebAuthn API，请通过 HTTPS 域名或 localhost 访问以启用 Passkey。
          </div>
        )}

        <form onSubmit={handleRegister} noValidate className="flex flex-wrap items-end gap-2">
          <FormInputField
            id="passkey-device-name"
            label="设备备注名"
            value={deviceName}
            onChange={(e) => {
              setDeviceName(e.target.value);
              if (serverError) setServerError(null);
            }}
            placeholder="例如 MacBook Touch ID / YubiKey"
            disabled={!supported || registering}
            aria-describedby={serverError ? serverErrorId : undefined}
            containerClassName="min-w-[200px] flex-1"
            className="h-8 bg-surface text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!supported || registering}
            className="h-8 text-xs"
          >
            <Plus className="size-3.5" />
            <span>{registering ? "等待设备验证..." : "绑定当前设备 Passkey"}</span>
          </Button>
        </form>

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

        {items.length === 0 ? (
          <div className="py-2 text-center text-xs text-muted-foreground">
            {loading ? "正在加载 Passkey 列表..." : "暂未绑定任何 Passkey 通行密钥"}
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((pk) => (
              <div
                key={pk.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/40 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <KeyRound className="size-3.5 shrink-0 text-primary" />
                    <span className="font-medium text-foreground">{pk.name}</span>
                    {pk.transports && (
                      <Badge variant="secondary" className="text-[10px]">
                        {pk.transports}
                      </Badge>
                    )}
                  </div>
                  <div className="font-mono-num text-[11px] text-muted-foreground">
                    绑定于 {new Date(pk.created_at * 1000).toLocaleString("zh-CN")} ·{" "}
                    {pk.last_used_at
                      ? `最近使用 ${new Date(pk.last_used_at * 1000).toLocaleString("zh-CN")}`
                      : "尚未使用"}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={deletingId === pk.id}
                  onClick={() => setPendingDelete(pk)}
                  className="text-error hover:bg-error/10 hover:text-error"
                >
                  <Trash2 className="size-3" />
                  <span>{deletingId === pk.id ? "移除中" : "移除"}</span>
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>

    <ConfirmDialog
      open={Boolean(pendingDelete)}
      onOpenChange={(open) => {
        if (!open) setPendingDelete(null);
      }}
      title={pendingDelete ? `确认移除 Passkey「${pendingDelete.name}」` : "确认移除 Passkey"}
      description={
        pendingDelete
          ? `移除 Passkey「${pendingDelete.name}」后将无法再使用该设备免密登录，此操作为永久删除且不可撤销。`
          : ""
      }
      confirmLabel="确认移除"
      destructive
      onConfirm={handleConfirmDelete}
    />
    </>
  );
}

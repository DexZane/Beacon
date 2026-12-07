import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  RotateCw,
  SlidersHorizontal,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  changeAdminPassword,
  fetchInstallScript,
  patchSettings,
  rotateEnrollToken,
} from "../api/client";
import { AuditLogPanel } from "../components/AuditLogPanel";
import { TagMultiSelect } from "../components/TagMultiSelect";
import type { AuditLogItem, ProbeTask, SiteSettings } from "../types/contract";
import { PRESET_GROUPS, PRESET_TAGS, matchesSelector } from "../utils/format";

interface SystemViewProps {
  authenticated: boolean;
  initialized: boolean;
  adminUsername: string;
  appVer: string;
  site: SiteSettings;
  groups: string[];
  allTags: string[];
  probes: ProbeTask[];
  audits: AuditLogItem[];
  auditNextCursor: number;
  auditHasMore: boolean;
  activeEnrollToken: string;
  normalizedQuery: string;
  onSiteChange: (next: SiteSettings) => void;
  onEnrollTokenChange: (token: string) => void;
  onAuditsReplace: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
  onAuditsAppend: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
}

export function SystemView({
  authenticated,
  initialized,
  adminUsername,
  appVer,
  site,
  groups,
  allTags,
  probes,
  audits,
  auditNextCursor,
  auditHasMore,
  activeEnrollToken,
  normalizedQuery,
  onSiteChange,
  onEnrollTokenChange,
  onAuditsReplace,
  onAuditsAppend,
}: SystemViewProps) {
  const [siteNameDraft, setSiteNameDraft] = useState(site.site_name);
  const [installGroup, setInstallGroup] = useState<string>(PRESET_GROUPS[0]);
  const [installTags, setInstallTags] = useState("");
  const [remoteInstallCmd, setRemoteInstallCmd] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [oldPasswordDraft, setOldPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");

  useEffect(() => {
    setSiteNameDraft(site.site_name);
  }, [site.site_name]);

  useEffect(() => {
    if (!authenticated || !initialized) return;
    let cancelled = false;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    fetchInstallScript({
      server_url: origin,
      group: installGroup || "default",
      tags: cleanTags,
    })
      .then((res) => {
        if (cancelled) return;
        setRemoteInstallCmd(res.command);
        onEnrollTokenChange(res.enroll_token);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authenticated, initialized, installGroup, installTags, activeEnrollToken]);

  const installCommand = useMemo(() => {
    if (remoteInstallCmd) return remoteInstallCmd;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const tok = activeEnrollToken || "<ENROLL_TOKEN>";
    return `sh install.sh agent --server ${origin} --token ${tok} --group ${installGroup || "default"}${cleanTags ? ` --tags ${cleanTags}` : ""}`;
  }, [remoteInstallCmd, activeEnrollToken, installGroup, installTags]);

  const installPreviewProbes = useMemo(() => {
    const mockNode = {
      group: installGroup || "default",
      tags: installTags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    return probes.filter((p) => matchesSelector(mockNode, p.selector));
  }, [installGroup, installTags, probes]);

  const handlePatchSite = async (patch: Partial<SiteSettings>, successMsg?: string) => {
    try {
      const updated = await patchSettings(patch);
      onSiteChange(updated);
      setSiteNameDraft(updated.site_name);
      if (successMsg) toast.success(successMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存设置失败");
    }
  };

  const handleRotateEnrollToken = async () => {
    try {
      const res = await rotateEnrollToken();
      onEnrollTokenChange(res.enroll_token);
      toast.success("已轮换 Agent 注册密钥，旧注册令牌立即失效");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "轮换密钥失败");
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldPasswordDraft || newPasswordDraft.length < 8) {
      toast.warning("请输入当前密码，且新密码长度至少 8 位");
      return;
    }
    try {
      await changeAdminPassword(oldPasswordDraft, newPasswordDraft);
      setOldPasswordDraft("");
      setNewPasswordDraft("");
      toast.success("管理员密码已更新，其他历史会话已自动注销");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改密码失败");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-[26px] leading-tight font-bold tracking-tight">系统与审计</h1>
          <p className="mt-1 text-[13px] text-text-secondary">
            控制面全局配置、节点一键接入与不可变操作审计
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start rounded-full bg-success/10 px-3 py-1 text-success"
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-success" />
          配置同步正常
        </Badge>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <Card className="py-5 shadow-none">
            <CardContent className="space-y-4 px-5">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="size-4 text-primary" />
                  <h2 className="text-base font-bold">站点设置与公开页脱敏策略</h2>
                </div>
                <span className="font-mono-num text-xs text-text-muted">GLOBAL_CONFIG</span>
              </div>

              <div>
                <label className="mb-1.5 block text-[13px] text-text-secondary">站点名称</label>
                <div className="flex items-center gap-2.5">
                  <Input
                    type="text"
                    value={siteNameDraft}
                    onChange={(e) => setSiteNameDraft(e.target.value)}
                    className="flex-1 bg-surface shadow-none"
                  />
                  <Button
                    type="button"
                    onClick={() => {
                      if (!siteNameDraft.trim()) return;
                      void handlePatchSite(
                        { site_name: siteNameDraft.trim() },
                        `站点名称已更新为「${siteNameDraft.trim()}」`,
                      );
                    }}
                  >
                    保存
                  </Button>
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[13px] text-text-secondary">
                  公开脱敏与默认视图策略
                </span>
                <div className="divide-y divide-border-subtle rounded-md border border-border bg-surface/50">
                  <div className="flex items-center justify-between px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium">公开看板隐藏真实 IP</div>
                      <div className="text-xs text-text-secondary">
                        公开页仅展示节点区域与脱敏段（如 137.xx.xx.189）
                      </div>
                    </div>
                    <Switch
                      checked={site.mask_ip_on_public}
                      onCheckedChange={(next) => {
                        void handlePatchSite(
                          { mask_ip_on_public: next },
                          next ? "已开启公开看板 IP 脱敏" : "已关闭公开看板 IP 脱敏",
                        );
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium">公开看板隐藏账单价格</div>
                      <div className="text-xs text-text-secondary">
                        屏蔽实例月付成本与续费周期
                      </div>
                    </div>
                    <Switch
                      checked={site.mask_billing_on_public}
                      onCheckedChange={(next) => {
                        void handlePatchSite(
                          { mask_billing_on_public: next },
                          next ? "已开启公开看板账单脱敏" : "已关闭公开看板账单脱敏",
                        );
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium">默认公开看板风格</div>
                      <div className="text-xs text-text-secondary">
                        极简专业状态页 / HAVEN 空间玻璃看板
                      </div>
                    </div>
                    <div className="inline-flex rounded border border-border bg-card p-0.5 text-xs">
                      <Button
                        type="button"
                        size="xs"
                        variant={site.public_view_mode === "minimal" ? "default" : "ghost"}
                        onClick={() =>
                          void handlePatchSite(
                            { public_view_mode: "minimal" },
                            "默认公开看板已切换为极简风",
                          )
                        }
                      >
                        极简风
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={site.public_view_mode === "spatial" ? "default" : "ghost"}
                        onClick={() =>
                          void handlePatchSite(
                            { public_view_mode: "spatial" },
                            "默认公开看板已切换为空间玻璃风",
                          )
                        }
                      >
                        空间玻璃
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="py-5 shadow-none">
            <CardContent className="space-y-4 px-5">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <Terminal className="size-4 text-primary" />
                  <h2 className="text-base font-bold">一键 Agent 安装命令生成器</h2>
                </div>
                <span className="font-mono-num text-xs text-primary">ENROLL_CLI</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1 text-xs">
                  <span className="block text-text-secondary">目标分组 (--group)</span>
                  <Select value={installGroup} onValueChange={setInstallGroup}>
                    <SelectTrigger className="w-full bg-surface shadow-none">
                      <SelectValue placeholder="选择分组" />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from(new Set([...PRESET_GROUPS, ...groups])).map((g) => (
                        <SelectItem key={g} value={g}>
                          {g}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1 text-xs">
                  <span className="block text-text-secondary">节点标签 (--tags，可多选)</span>
                  <TagMultiSelect
                    options={Array.from(new Set([...PRESET_TAGS, ...allTags]))}
                    value={installTags
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)}
                    onChange={(next) => setInstallTags(next.join(","))}
                  />
                </div>
              </div>

              <div className="rounded-md border border-border bg-surface p-3.5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-num text-xs text-text-secondary">
                    CLI · ENROLLMENT (
                    {activeEnrollToken ? `${activeEnrollToken.slice(0, 14)}...` : "动态令牌"})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void handleRotateEnrollToken()}
                      title="吊销当前注册密钥并生成新密钥"
                    >
                      <RotateCw className="size-3.5" />
                      <span>轮换注册密钥</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void navigator.clipboard?.writeText(installCommand);
                        setCopiedCmd(true);
                        toast.success("Agent 安装命令已复制到剪贴板");
                        setTimeout(() => setCopiedCmd(false), 1800);
                      }}
                    >
                      {copiedCmd ? (
                        <Check className="size-3.5 text-success" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      <span>{copiedCmd ? "已复制" : "一键复制"}</span>
                    </Button>
                  </div>
                </div>
                <pre className="overflow-x-auto font-mono-num text-xs leading-relaxed">
                  <code>{installCommand}</code>
                </pre>
              </div>

              <div className="text-xs text-text-secondary">
                接入后将自动继承{" "}
                <strong className="font-mono-num text-primary">
                  {installPreviewProbes.length}
                </strong>{" "}
                条探测任务：{installPreviewProbes.map((p) => p.name).join("、") || "无"}
              </div>
            </CardContent>
          </Card>

          <Card className="py-5 shadow-none">
            <CardContent className="space-y-4 px-5">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="size-4 text-primary" />
                  <h2 className="text-base font-bold">管理员凭据安全 ({adminUsername})</h2>
                </div>
                <span className="font-mono-num text-xs text-text-muted">{appVer}</span>
              </div>
              <form
                onSubmit={handleChangePassword}
                className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              >
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={oldPasswordDraft}
                  onChange={(e) => setOldPasswordDraft(e.target.value)}
                  placeholder="当前密码"
                  className="bg-surface shadow-none"
                />
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={newPasswordDraft}
                  onChange={(e) => setNewPasswordDraft(e.target.value)}
                  placeholder="新密码 (至少 8 位)"
                  className="bg-surface shadow-none"
                />
                <Button type="submit">更新管理员密码</Button>
              </form>
            </CardContent>
          </Card>
        </div>

        <AuditLogPanel
          audits={audits}
          auditNextCursor={auditNextCursor}
          auditHasMore={auditHasMore}
          normalizedQuery={normalizedQuery}
          onAuditsReplace={onAuditsReplace}
          onAuditsAppend={onAuditsAppend}
        />
      </div>
    </div>
  );
}

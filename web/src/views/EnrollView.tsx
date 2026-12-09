import { useEffect, useMemo, useState } from "react";
import { Check, Copy, RotateCw, Terminal } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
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
import { fetchInstallScript, rotateEnrollToken } from "../api/client";
import { TagMultiSelect } from "../components/TagMultiSelect";
import type { ProbeTask } from "../types/contract";
import { copyToClipboard } from "../utils/clipboard";
import {
  PRESET_GROUPS,
  PRESET_TAGS,
  matchesSelector,
} from "../utils/format";

interface EnrollViewProps {
  authenticated: boolean;
  initialized: boolean;
  groups: string[];
  allTags: string[];
  probes: ProbeTask[];
  activeEnrollToken: string;
  onEnrollTokenChange: (token: string) => void;
}

export function EnrollView({
  authenticated,
  initialized,
  groups,
  allTags,
  probes,
  activeEnrollToken,
  onEnrollTokenChange,
}: EnrollViewProps) {
  const [installGroup, setInstallGroup] = useState<string>(PRESET_GROUPS[0]);
  const [installTags, setInstallTags] = useState("");
  const [installDocker, setInstallDocker] = useState(false);
  const [installThermal, setInstallThermal] = useState(false);
  const [installServices, setInstallServices] = useState("");
  const [remoteInstallCmd, setRemoteInstallCmd] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);

  useEffect(() => {
    if (!authenticated || !initialized) return;
    let cancelled = false;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanServices = installServices
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    fetchInstallScript({
      server_url: origin,
      group: installGroup || "default",
      tags: cleanTags,
      docker: installDocker,
      services: cleanServices,
      thermal: installThermal,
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
  }, [
    authenticated,
    initialized,
    installGroup,
    installTags,
    installDocker,
    installServices,
    installThermal,
    activeEnrollToken,
  ]);

  const installCommand = useMemo(() => {
    if (remoteInstallCmd) return remoteInstallCmd;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const cleanServices = installServices
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const tok = activeEnrollToken || "<ENROLL_TOKEN>";
    return `sh install.sh agent --server ${origin} --token ${tok} --group ${installGroup || "default"}${cleanTags ? ` --tags ${cleanTags}` : ""}${installDocker ? " --docker" : ""}${cleanServices ? ` --services ${cleanServices}` : ""}${installThermal ? " --thermal" : ""}`;
  }, [
    remoteInstallCmd,
    activeEnrollToken,
    installGroup,
    installTags,
    installDocker,
    installServices,
    installThermal,
  ]);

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

  const handleRotateEnrollToken = async () => {
    try {
      const res = await rotateEnrollToken();
      onEnrollTokenChange(res.enroll_token);
      setConfirmRotateOpen(false);
      toast.success("已轮换 Agent 注册密钥，旧注册令牌立即失效");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "轮换密钥失败");
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">接入节点</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            生成 Agent 一键安装命令、配置节点分组标签与轮换注册密钥
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-primary-container px-3 py-1 font-mono-num text-xs text-on-primary-container"
        >
          自动继承 {installPreviewProbes.length} 项探测任务
        </Badge>
      </div>

      <Card className="apple-card border-0 py-5">
        <CardContent className="space-y-4 px-5">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Terminal className="size-4 text-primary" />
              <h2 className="text-sm font-semibold">一键 Agent 安装命令生成器</h2>
            </div>
            <span className="font-mono-num text-xs text-muted-foreground">
              已选 {installPreviewProbes.length} 项自动探测任务
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1 text-xs">
              <span className="block text-muted-foreground">目标分组 (--group)</span>
              <Select value={installGroup} onValueChange={setInstallGroup}>
                <SelectTrigger className="w-full bg-surface/60">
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
              <span className="block text-muted-foreground">节点标签 (--tags，可多选)</span>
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

          <div className="grid grid-cols-1 gap-3 rounded-md border border-border-subtle bg-surface/40 p-3 sm:grid-cols-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-medium text-foreground">Docker 容器观测</div>
                <div className="text-muted-foreground">附加 --docker</div>
              </div>
              <Switch checked={installDocker} onCheckedChange={setInstallDocker} />
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-medium text-foreground">硬件温度观测</div>
                <div className="text-muted-foreground">附加 --thermal</div>
              </div>
              <Switch checked={installThermal} onCheckedChange={setInstallThermal} />
            </div>
            <div className="space-y-1 text-xs">
              <span className="block text-muted-foreground">系统服务 (--services)</span>
              <Input
                value={installServices}
                onChange={(e) => setInstallServices(e.target.value)}
                placeholder="如 nginx,docker"
                className="h-7 bg-card font-mono-num text-xs"
              />
            </div>
          </div>

          <div className="rounded-md border border-border bg-surface/60 p-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-num text-xs text-muted-foreground">
                接入令牌：
                {activeEnrollToken ? `${activeEnrollToken.slice(0, 14)}...` : "动态令牌"}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setConfirmRotateOpen(true)}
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
                    void copyToClipboard(installCommand).then((ok) => {
                      if (!ok) {
                        toast.error("复制失败，请手动选中命令复制");
                        return;
                      }
                      setCopiedCmd(true);
                      toast.success("Agent 安装命令已复制到剪贴板");
                      setTimeout(() => setCopiedCmd(false), 1800);
                    });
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

          <div className="text-xs text-muted-foreground">
            接入后将自动继承{" "}
            <strong className="font-mono-num text-primary">
              {installPreviewProbes.length}
            </strong>{" "}
            条探测任务：{installPreviewProbes.map((p) => p.name).join("、") || "无"}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmRotateOpen}
        onOpenChange={setConfirmRotateOpen}
        title="确认轮换 Agent 注册密钥"
        description="生成新注册密钥后，旧安装命令中的注册令牌将立即失效，已连接的现有节点不受影响。"
        confirmLabel="确认轮换"
        destructive
        onConfirm={handleRotateEnrollToken}
      />
    </div>
  );
}

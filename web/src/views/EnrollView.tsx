import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Radar, RotateCw, SlidersHorizontal, Terminal } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FormField,
  FormInputField,
  FormSelectField,
  FormSwitchField,
} from "@/components/ui/form-field";
import { SelectItem } from "@/components/ui/select";
import { fetchInstallScript, rotateEnrollToken } from "../api/client";
import { TagMultiSelect } from "../components/TagMultiSelect";
import type { ProbeTask } from "../types/contract";
import { copyToClipboard } from "../utils/clipboard";
import {
  PRESET_GROUPS,
  PRESET_TAGS,
  matchesSelector,
  posixShellQuote,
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
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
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
      fetchInstallScript(
        {
          server_url: origin,
          group: installGroup || "default",
          tags: cleanTags,
          docker: installDocker,
          services: cleanServices,
          thermal: installThermal,
        },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setRemoteInstallCmd(res.command);
          onEnrollTokenChange(res.enroll_token);
        })
        .catch((err) => {
          if (
            controller.signal.aborted ||
            (err instanceof Error && err.name === "AbortError")
          ) {
            return;
          }
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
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
    const group = installGroup || "default";
    return `sh install.sh agent --server ${posixShellQuote(origin)} --token ${posixShellQuote(tok)} --group ${posixShellQuote(group)}${cleanTags ? ` --tags ${posixShellQuote(cleanTags)}` : ""}${installDocker ? " --docker" : ""}${cleanServices ? ` --services ${posixShellQuote(cleanServices)}` : ""}${installThermal ? " --thermal" : ""}`;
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
    <div className="max-w-6xl space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">接入节点</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            配置节点分组、标签与扩展采集能力，右侧实时生成一键安装命令并预览自动继承的探测策略
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-primary-container px-3 py-1 font-mono-num text-xs text-on-primary-container"
        >
          自动继承 {installPreviewProbes.length} 项探测任务
        </Badge>
      </div>

      {/* 7:5 Split Layout: Left Config Parameters + Right Sticky Terminal Preview & Inherited Rules */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* Left Column (7 cols): Parameters */}
        <Card className="m3-outlined-card py-5 lg:col-span-7">
          <CardContent className="space-y-5 px-5">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="size-4 text-primary" />
                <h2 className="text-sm font-semibold">节点接入参数配置</h2>
              </div>
              <span className="font-mono-num text-xs text-muted-foreground">
                令牌前缀：{activeEnrollToken ? `${activeEnrollToken.slice(0, 12)}...` : "动态生成"}
              </span>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] gap-4">
              <FormSelectField
                label="目标分组 (--group)"
                labelClassName="text-foreground"
                description="用于公开状态页分组展示与声明式策略匹配"
                value={installGroup}
                onValueChange={setInstallGroup}
                placeholder="选择分组"
                triggerClassName="bg-surface/60"
              >
                {Array.from(new Set([...PRESET_GROUPS, ...groups])).map((g) => (
                  <SelectItem key={g} value={g}>
                    {g}
                  </SelectItem>
                ))}
              </FormSelectField>
              <FormField
                label="节点标签 (--tags，可多选)"
                labelClassName="text-foreground"
                description="匹配对应标签的探测与告警规则将自动下发"
              >
                {(field) => (
                  <TagMultiSelect
                    id={field.id}
                    aria-describedby={field.ariaDescribedBy}
                    options={Array.from(new Set([...PRESET_TAGS, ...allTags]))}
                    value={installTags
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)}
                    onChange={(next) => setInstallTags(next.join(","))}
                  />
                )}
              </FormField>
            </div>

            <div className="space-y-3 rounded-xl border border-border-subtle bg-surface/40 p-4">
              <div className="text-xs font-semibold text-foreground">扩展采集器选项</div>
              <div className="divide-y divide-border-subtle">
                <FormSwitchField
                  containerClassName="py-2.5 first:pt-0"
                  label="Docker 容器观测"
                  labelClassName="text-xs"
                  description={
                    <>
                      附加 <code className="font-mono-num">--docker</code>，上报运行中容器数量与状态
                    </>
                  }
                  checked={installDocker}
                  onCheckedChange={setInstallDocker}
                />
                <FormSwitchField
                  containerClassName="py-2.5"
                  label="硬件温度观测"
                  labelClassName="text-xs"
                  description={
                    <>
                      附加 <code className="font-mono-num">--thermal</code>，采集 CPU / NVMe 传感器温度
                    </>
                  }
                  checked={installThermal}
                  onCheckedChange={setInstallThermal}
                />
                <FormInputField
                  containerClassName="pt-2.5"
                  label="关键 systemd 服务 (--services)"
                  labelClassName="text-foreground"
                  value={installServices}
                  onChange={(e) => setInstallServices(e.target.value)}
                  placeholder="逗号分隔，例如：nginx,docker,postgresql"
                  className="h-8 bg-card font-mono-num text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface/50 px-4 py-3 text-xs">
              <div>
                <div className="font-medium text-foreground">Agent 注册密钥管理</div>
                <div className="mt-0.5 text-muted-foreground">
                  怀疑令牌泄露时可随时轮换，已接入的在线节点不受影响
                </div>
              </div>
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
            </div>
          </CardContent>
        </Card>

        {/* Right Column (5 cols): Sticky Live Command Preview & Inherited Rules */}
        <div className="space-y-4 lg:sticky lg:top-20 lg:col-span-5">
          <Card className="m3-outlined-card overflow-hidden py-0">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface/60 px-4 py-3">
              <div className="flex items-center gap-2">
                <Terminal className="size-4 text-primary" />
                <h2 className="text-sm font-semibold">实时安装命令预览</h2>
              </div>
              <Button
                type="button"
                size="xs"
                variant="default"
                className="h-7 gap-1 rounded-full bg-primary px-3 text-xs text-on-primary hover:bg-primary-hover"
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
                {copiedCmd ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                <span>{copiedCmd ? "已复制" : "一键复制"}</span>
              </Button>
            </div>
            <CardContent className="bg-slate-950 p-4 text-slate-100">
              <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono-num text-xs leading-relaxed">
                <code>{installCommand}</code>
              </pre>
            </CardContent>
          </Card>

          <Card className="m3-outlined-card py-4">
            <CardContent className="space-y-3 px-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Radar className="size-4 text-primary" />
                  <h3 className="text-sm font-semibold">自动继承的探测规则清单</h3>
                </div>
                <Badge
                  variant="secondary"
                  className="rounded-full bg-primary/10 font-mono-num text-xs text-primary"
                >
                  {installPreviewProbes.length} 项
                </Badge>
              </div>
              {installPreviewProbes.length === 0 ? (
                <div className="rounded-lg border border-border-subtle bg-surface/50 px-3 py-4 text-center text-xs text-muted-foreground">
                  当前分组与标签暂未命中任何声明式探测任务
                </div>
              ) : (
                <div className="max-h-[260px] space-y-2 overflow-y-auto beacon-scroll pr-0.5">
                  {installPreviewProbes.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface/50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="whitespace-normal break-words font-medium text-foreground">{p.name}</div>
                        <div className="whitespace-normal break-words font-mono-num text-[11px] text-muted-foreground">
                          {p.target} · 每 {p.interval_sec}s
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className="shrink-0 rounded-sm font-mono-num text-[10px] uppercase"
                      >
                        {p.kind}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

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

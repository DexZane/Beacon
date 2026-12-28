import { useMemo } from "react";
import {
  Activity,
  AlertCircle,
  BellRing,
  Cpu,
  ExternalLink,
  GitCompareArrows,
  History,
  KeyRound,
  Layers,
  LayoutDashboard,
  Moon,
  Search,
  Server,
  Settings2,
  Sparkles,
  Sun,
  Terminal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { useNodeById, useNodesMeta, type NodeMetaItem } from "../stores/telemetryStore";
import type { NodeStatus } from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import type { ColorPaletteId } from "../utils/colorPalette";
import type { Domain, SurfaceMode } from "./ConsoleLayout";

type PaletteNodeInput = NodeMetaItem & { live?: { cpu: number } };

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes?: readonly PaletteNodeInput[];
  designPref?: DesignPreference;
  resolvedDesign?: DesignSystem;
  colorPalette?: ColorPaletteId;
  dark: boolean;
  onSelectDomain: (d: Domain) => void;
  onSelectNode: (id: string) => void;
  onNavigateSurface: (s: SurfaceMode) => void;
  onCycleDesignPref?: () => void;
  onCycleColorPalette?: () => void;
  onOpenThemeStudio?: () => void;
  onToggleDark: () => void;
  onOpenCompare: () => void;
  onQuickFilterFleet?: (preset: { status?: "__all__" | "offline"; sort?: "default" | "cpu" }) => void;
}

interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  nodeBadge?: {
    nodeId: string;
    status: NodeStatus;
    liveCpu?: number;
  };
  dotClass?: string;
  keywords: string;
  icon: typeof LayoutDashboard;
  run: () => void;
}

function CommandNodeBadge({
  nodeId,
  status,
  liveCpu,
  enabled,
}: {
  nodeId: string;
  status: NodeStatus;
  liveCpu?: number;
  enabled: boolean;
}) {
  const liveNode = useNodeById(
    enabled && status === "online" && liveCpu === undefined ? nodeId : null,
  );
  const label =
    status === "online"
      ? `CPU ${(liveCpu ?? liveNode?.live.cpu ?? 0).toFixed(0)}%`
      : status === "grace"
        ? "宽限"
        : status === "muted"
          ? "已静默"
          : "离线";
  return (
    <Badge
      variant="outline"
      className="shrink-0 bg-card font-mono-num text-xs text-muted-foreground"
    >
      {label}
    </Badge>
  );
}

export function CommandPalette({
  open,
  onOpenChange,
  nodes: nodesProp,
  designPref = "auto",
  resolvedDesign = "material",
  colorPalette = "rainbow",
  dark,
  onSelectDomain,
  onSelectNode,
  onNavigateSurface,
  onCycleDesignPref,
  onCycleColorPalette,
  onOpenThemeStudio,
  onToggleDark,
  onOpenCompare,
  onQuickFilterFleet,
}: CommandPaletteProps) {
  const storeNodes = useNodesMeta();
  const nodes: readonly PaletteNodeInput[] = nodesProp ?? storeNodes;
  const { nodeItems, navItems, actionItems } = useMemo(() => {
    const closeAnd = (fn: () => void) => () => {
      onOpenChange(false);
      fn();
    };

    const nav: PaletteItem[] = [
      {
        id: "nav-overview",
        title: "全局大盘",
        subtitle: "KPI 汇总、健康热力图与最近事件流",
        keywords: "overview dashboard 全局大盘 首页",
        icon: LayoutDashboard,
        run: closeAnd(() => onSelectDomain("overview")),
      },
      {
        id: "nav-fleet",
        title: "基础设施 (Fleet)",
        subtitle: "节点列表、筛选分组与批量操作",
        keywords: "fleet nodes 基础设施 节点",
        icon: Server,
        run: closeAnd(() => onSelectDomain("fleet")),
      },
      {
        id: "nav-probes",
        title: "网络探测",
        subtitle: "多点拨测任务与延迟热力矩阵",
        keywords: "probes ping tcp http 网络探测 拨测",
        icon: Activity,
        run: closeAnd(() => onSelectDomain("probes")),
      },
      {
        id: "nav-alerting",
        title: "告警中心",
        subtitle: "告警事件、阈值规则、通知渠道与 Hook",
        keywords: "alerting rules hooks 告警中心",
        icon: BellRing,
        run: closeAnd(() => onSelectDomain("alerting")),
      },
      {
        id: "nav-enroll",
        title: "接入节点",
        subtitle: "生成 Agent 一键安装命令与轮换注册密钥",
        keywords: "enroll agent install token 接入节点 安装",
        icon: Terminal,
        run: closeAnd(() => onSelectDomain("enroll")),
      },
      {
        id: "nav-security",
        title: "凭证与安全",
        subtitle: "API Token、管理员密码与服务端版本更新",
        keywords: "security password token update 凭证 安全 密钥 更新",
        icon: KeyRound,
        run: closeAnd(() => onSelectDomain("security")),
      },
      {
        id: "nav-audit",
        title: "操作审计",
        subtitle: "不可变控制面操作审计日志",
        keywords: "audit log 操作审计 日志",
        icon: History,
        run: closeAnd(() => onSelectDomain("audit")),
      },
      {
        id: "nav-system",
        title: "系统设置",
        subtitle: "站点常规脱敏、品牌主题与数据库备份导入",
        keywords: "system settings branding backup 系统设置 主题 备份",
        icon: Settings2,
        run: closeAnd(() => onSelectDomain("system")),
      },
      {
        id: "nav-public",
        title: "查看公开状态页",
        subtitle: "切换至公开运行状态看板",
        keywords: "public status 公开状态页",
        icon: ExternalLink,
        run: closeAnd(() => onNavigateSurface("public")),
      },
    ];

    const actions: PaletteItem[] = [
      ...(onCycleDesignPref
        ? [
            {
              id: "act-design-engine",
              title: `切换设计风格（当前：${
                designPref === "auto"
                  ? `自动 · ${resolvedDesign === "apple" ? "LiquidGlass" : "Material 3"}`
                  : designPref === "apple"
                    ? "LiquidGlass"
                    : "Material 3"
              }）`,
              subtitle: "在自动（跟随浏览器内核）/ Material 3 极简 / LiquidGlass 间切换",
              keywords:
                "design browser engine safari chrome edge material apple liquidglass spatial minimal 空间风 极简风 内核 风格",
              icon: Layers,
              run: closeAnd(onCycleDesignPref),
            },
          ]
        : []),
      ...(onOpenThemeStudio
        ? [
            {
              id: "act-theme-studio",
              title: "打开主题工作台（彩虹配色 / Allo 字体）",
              subtitle: "实时预览并自定义设计风格、彩虹光谱、字体与圆润度",
              keywords: "theme studio rainbow allo rond font 主题 工作台 彩虹 字体 圆润度 预览",
              icon: Sparkles,
              run: closeAnd(onOpenThemeStudio),
            },
          ]
        : []),

      {
        id: "act-theme",
        title: dark ? "切换为浅色模式" : "切换为暗色模式",
        subtitle: "明暗主题切换",
        keywords: "theme dark light 浅色 暗色 主题",
        icon: dark ? Sun : Moon,
        run: closeAnd(onToggleDark),
      },
    ];

    if (onQuickFilterFleet) {
      const offlineCount = nodes.filter((n) => n.status === "offline").length;
      actions.push(
        {
          id: "act-filter-offline",
          title: "筛选离线节点",
          subtitle: offlineCount > 0 ? `当前有 ${offlineCount} 台节点离线` : "快速定位基础设施中的离线节点",
          badge: offlineCount > 0 ? `${offlineCount} 台` : undefined,
          keywords: "offline down filter fleet 离线 故障 筛选",
          icon: AlertCircle,
          run: closeAnd(() => onQuickFilterFleet({ status: "offline", sort: "default" })),
        },
        {
          id: "act-sort-high-cpu",
          title: "查看高负载节点（按 CPU 降序）",
          subtitle: "跳转至基础设施并按实时 CPU 使用率排序",
          keywords: "high load cpu sort fleet 高负载 排序",
          icon: Cpu,
          run: closeAnd(() => onQuickFilterFleet({ status: "__all__", sort: "cpu" })),
        },
      );
    }

    if (nodes.length >= 2) {
      actions.push({
        id: "act-compare",
        title: "多节点指标对比",
        subtitle: `对比已接入的 ${nodes.length} 台节点 CPU / 内存 / 带宽`,
        keywords: "compare metrics 多节点对比 曲线",
        icon: GitCompareArrows,
        run: closeAnd(onOpenCompare),
      });
    }

    const nodeList: PaletteItem[] = nodes.map((n) => ({
      id: `node-${n.id}`,
      title: n.name,
      subtitle: `${n.geo_city || n.region || "默认区"} · ${n.group}${n.ipv4 ? ` · ${n.ipv4}` : ""}`,
      nodeBadge: {
        nodeId: n.id,
        status: n.status,
        liveCpu: n.live?.cpu,
      },
      dotClass:
        n.status === "online"
          ? "bg-success"
          : n.status === "grace"
            ? "bg-warning"
            : n.status === "muted"
              ? "bg-muted-foreground"
              : "bg-error",
      keywords: `${n.name} ${n.group} ${n.region} ${n.geo_city ?? ""} ${n.ipv4 ?? ""} ${n.tags.join(" ")} ${n.status}`,
      icon: Server,
      run: closeAnd(() => onSelectNode(n.id)),
    }));

    return { nodeItems: nodeList, navItems: nav, actionItems: actions };
  }, [
    colorPalette,
    dark,
    designPref,
    nodes,
    onCycleColorPalette,
    onCycleDesignPref,
    onNavigateSurface,
    onOpenThemeStudio,
    onOpenChange,
    onOpenCompare,
    onQuickFilterFleet,
    onSelectDomain,
    onSelectNode,
    onToggleDark,
    resolvedDesign,
  ]);

  const renderItem = (it: PaletteItem) => {
    const Icon = it.icon;
    return (
      <CommandItem
        key={it.id}
        value={`${it.title} ${it.subtitle ?? ""} ${it.keywords}`}
        onSelect={it.run}
        className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {it.dotClass ? (
            <span className={`size-2 shrink-0 rounded-full ${it.dotClass}`} />
          ) : (
            <Icon className="size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{it.title}</div>
            {it.subtitle && (
              <div className="truncate text-xs text-muted-foreground">
                {it.subtitle}
              </div>
            )}
          </div>
        </div>
        {it.nodeBadge ? (
          <CommandNodeBadge
            nodeId={it.nodeBadge.nodeId}
            status={it.nodeBadge.status}
            liveCpu={it.nodeBadge.liveCpu}
            enabled={open}
          />
        ) : (
          it.badge && (
            <Badge
              variant="outline"
              className="shrink-0 bg-card font-mono-num text-xs text-muted-foreground"
            >
              {it.badge}
            </Badge>
          )
        )}
      </CommandItem>
    );
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="全局命令面板"
      description="搜索节点、切换视图或执行快捷操作"
      showCloseButton={false}
      contentLang="zh-CN"
      className="max-w-xl"
    >
      <CommandInput
        aria-label="搜索节点、页面或快捷命令"
        placeholder="输入节点名称、IP、页面或快捷命令…"
      />
      <CommandList className="max-h-96 p-1">
        <CommandEmpty className="flex flex-col items-center justify-center gap-1.5 py-10 text-center text-xs text-muted-foreground">
          <Search className="size-4 opacity-60" />
          <span>未找到匹配的节点或快捷命令</span>
        </CommandEmpty>

        {nodeItems.length > 0 && (
          <CommandGroup heading="服务器节点">
            {nodeItems.map(renderItem)}
          </CommandGroup>
        )}

        {nodeItems.length > 0 && <CommandSeparator />}

        <CommandGroup heading="页面导航">
          {navItems.map(renderItem)}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="快捷操作">
          {actionItems.map(renderItem)}
        </CommandGroup>
      </CommandList>

      <div className="flex items-center justify-between border-t border-border bg-surface/50 px-4 py-2 text-xs text-muted-foreground">
        <KbdGroup className="gap-1.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-0.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span className="ml-0.5">选择</span>
          </span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Enter</Kbd>
            <span>打开</span>
          </span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Esc</Kbd>
            <span>关闭</span>
          </span>
        </KbdGroup>
        <span className="font-mono-num">{nodes.length} 台节点已索引</span>
      </div>
    </CommandDialog>
  );
}

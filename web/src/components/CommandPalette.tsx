import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  BellRing,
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
  Sun,
  Terminal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { NodeItem } from "../types/contract";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import type { Domain, SurfaceMode } from "./ConsoleLayout";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: NodeItem[];
  designPref?: DesignPreference;
  resolvedDesign?: DesignSystem;
  dark: boolean;
  onSelectDomain: (d: Domain) => void;
  onSelectNode: (id: string) => void;
  onNavigateSurface: (s: SurfaceMode) => void;
  onCycleDesignPref?: () => void;
  onToggleDark: () => void;
  onOpenCompare: () => void;
}

interface PaletteItem {
  id: string;
  section: "页面导航" | "快捷操作" | "服务器节点";
  title: string;
  subtitle?: string;
  badge?: string;
  dotClass?: string;
  keywords: string;
  icon: typeof LayoutDashboard;
  run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  nodes,
  designPref = "auto",
  resolvedDesign = "material",
  dark,
  onSelectDomain,
  onSelectNode,
  onNavigateSurface,
  onCycleDesignPref,
  onToggleDark,
  onOpenCompare,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      onOpenChange(false);
      fn();
    };

    const navItems: PaletteItem[] = [
      {
        id: "nav-overview",
        section: "页面导航",
        title: "全局大盘",
        subtitle: "KPI 汇总、健康热力图与最近事件流",
        keywords: "overview dashboard 全局大盘 首页",
        icon: LayoutDashboard,
        run: closeAnd(() => onSelectDomain("overview")),
      },
      {
        id: "nav-fleet",
        section: "页面导航",
        title: "基础设施 (Fleet)",
        subtitle: "节点列表、筛选分组与批量操作",
        keywords: "fleet nodes 基础设施 节点",
        icon: Server,
        run: closeAnd(() => onSelectDomain("fleet")),
      },
      {
        id: "nav-probes",
        section: "页面导航",
        title: "网络探测",
        subtitle: "多点拨测任务与延迟热力矩阵",
        keywords: "probes ping tcp http 网络探测 拨测",
        icon: Activity,
        run: closeAnd(() => onSelectDomain("probes")),
      },
      {
        id: "nav-alerting",
        section: "页面导航",
        title: "告警中心",
        subtitle: "告警事件、阈值规则、通知渠道与 Hook",
        keywords: "alerting rules hooks 告警中心",
        icon: BellRing,
        run: closeAnd(() => onSelectDomain("alerting")),
      },
      {
        id: "nav-enroll",
        section: "页面导航",
        title: "接入节点",
        subtitle: "生成 Agent 一键安装命令与轮换注册密钥",
        keywords: "enroll agent install token 接入节点 安装", 
        icon: Terminal,
        run: closeAnd(() => onSelectDomain("enroll")),
      },
      {
        id: "nav-security",
        section: "页面导航",
        title: "凭证与安全",
        subtitle: "API Token、管理员密码与服务端版本更新",
        keywords: "security password token update 凭证 安全 密钥 更新",
        icon: KeyRound,
        run: closeAnd(() => onSelectDomain("security")),
      },
      {
        id: "nav-audit",
        section: "页面导航",
        title: "操作审计",
        subtitle: "不可变控制面操作审计日志",
        keywords: "audit log 操作审计 日志",
        icon: History,
        run: closeAnd(() => onSelectDomain("audit")),
      },
      {
        id: "nav-system",
        section: "页面导航",
        title: "系统设置",
        subtitle: "站点常规脱敏、品牌主题与数据库备份导入",
        keywords: "system settings branding backup 系统设置 主题 备份",
        icon: Settings2,
        run: closeAnd(() => onSelectDomain("system")),
      },
      {
        id: "nav-public",
        section: "页面导航",
        title: "查看公开状态页",
        subtitle: "切换至公开运行状态看板",
        keywords: "public status 公开状态页",
        icon: ExternalLink,
        run: closeAnd(() => onNavigateSurface("public")),
      },
    ];

    const actionItems: PaletteItem[] = [
      ...(onCycleDesignPref
        ? [
            {
              id: "act-design-engine",
              section: "快捷操作" as const,
              title: `切换设计风格（当前：${
                designPref === "auto"
                  ? `自动 · ${resolvedDesign === "apple" ? "Apple 空间玻璃" : "Material 3"}`
                  : designPref === "apple"
                    ? "Apple 空间玻璃"
                    : "Material 3"
              }）`,
              subtitle: "在自动（跟随浏览器内核）/ Material 3 极简 / Apple 空间玻璃间切换",
              keywords: "design browser engine safari chrome edge material apple spatial minimal 空间风 极简风 内核 风格",
              icon: Layers,
              run: closeAnd(onCycleDesignPref),
            },
          ]
        : []),
      {
        id: "act-theme",
        section: "快捷操作",
        title: dark ? "切换为浅色模式" : "切换为暗色模式",
        subtitle: "Notion Light / Dark 主题切换",
        keywords: "theme dark light 浅色 暗色 主题",
        icon: dark ? Sun : Moon,
        run: closeAnd(onToggleDark),
      },
    ];

    if (nodes.length >= 2) {
      actionItems.push({
        id: "act-compare",
        section: "快捷操作",
        title: "多节点指标对比",
        subtitle: `对比已接入的 ${nodes.length} 台节点 CPU / 内存 / 带宽`,
        keywords: "compare metrics 多节点对比 曲线",
        icon: GitCompareArrows,
        run: closeAnd(onOpenCompare),
      });
    }

    const nodeItems: PaletteItem[] = nodes.map((n) => ({
      id: `node-${n.id}`,
      section: "服务器节点",
      title: n.name,
      subtitle: `${n.region || "默认区"} · ${n.group}${n.ipv4 ? ` · ${n.ipv4}` : ""}`,
      badge:
        n.status === "online"
          ? `CPU ${n.live.cpu.toFixed(0)}%`
          : n.status === "grace"
            ? "宽限"
            : n.status === "muted"
              ? "已静默"
              : "离线",
      dotClass:
        n.status === "online"
          ? "bg-success"
          : n.status === "grace"
            ? "bg-warning"
            : n.status === "muted"
              ? "bg-muted-foreground"
              : "bg-error",
      keywords: `${n.name} ${n.group} ${n.region} ${n.ipv4 ?? ""} ${n.tags.join(" ")}`,
      icon: Server,
      run: closeAnd(() => onSelectNode(n.id)),
    }));

    return [...nodeItems, ...navItems, ...actionItems];
  }, [
    dark,
    designPref,
    nodes,
    onCycleDesignPref,
    onNavigateSurface,
    onOpenChange,
    onOpenCompare,
    onSelectDomain,
    onSelectNode,
    onToggleDark,
    resolvedDesign,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    return items.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        (it.subtitle ?? "").toLowerCase().includes(q) ||
        it.keywords.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const grouped = useMemo(() => {
    const order: Array<PaletteItem["section"]> = ["服务器节点", "页面导航", "快捷操作"];
    return order
      .map((sec) => ({
        section: sec,
        list: filtered.filter((x) => x.section === sec),
      }))
      .filter((g) => g.list.length > 0);
  }, [filtered]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (filtered.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[activeIdx]?.run();
    }
  };

  let flatCounter = -1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[10%] max-w-xl translate-y-0 p-0 sm:top-1/2 sm:-translate-y-1/2"
      >
        <DialogTitle className="sr-only">全局命令面板</DialogTitle>
        <DialogDescription className="sr-only">
          搜索节点、切换视图或执行快捷操作
        </DialogDescription>

        <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入节点名称、IP、页面或快捷命令…"
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
          />
          <Kbd className="border border-border bg-surface px-1.5 font-mono-num">
            ESC
          </Kbd>
        </div>

        <ScrollArea className="max-h-96 p-2">
          {filtered.length === 0 ? (
            <Empty className="py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Search className="size-4" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">未找到匹配项</EmptyTitle>
                <EmptyDescription className="text-xs">
                  未找到匹配 “{query}” 的节点或命令
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="space-y-3">
              {grouped.map((g) => (
                <div key={g.section} className="space-y-1">
                  <div className="px-2.5 py-1 text-xs font-medium text-text-muted">
                    {g.section}
                  </div>
                  {g.list.map((it) => {
                    flatCounter++;
                    const idx = flatCounter;
                    const active = idx === activeIdx;
                    const Icon = it.icon;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={it.run}
                        className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left transition-colors ${
                          active
                            ? "bg-primary/10 text-foreground"
                            : "text-foreground hover:bg-surface"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {it.dotClass ? (
                            <span className={`size-2 shrink-0 rounded-full ${it.dotClass}`} />
                          ) : (
                            <Icon
                              className={`size-4 shrink-0 ${
                                active ? "text-primary" : "text-muted-foreground"
                              }`}
                            />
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
                        {it.badge && (
                          <Badge
                            variant="outline"
                            className="shrink-0 bg-card font-mono-num text-xs text-muted-foreground"
                          >
                            {it.badge}
                          </Badge>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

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
      </DialogContent>
    </Dialog>
  );
}

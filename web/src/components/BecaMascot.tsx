import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getInlineLang } from "@/components/ui/lang-region";
import { useI18n } from "../i18n";
import { isSafeLogoUrl } from "../hooks/usePublicBranding";
import type { AlertEvent, NodeItem, SiteSettings } from "../types/contract";

type BecaMascotNode = Pick<NodeItem, "id" | "name" | "status">;

interface BecaMascotProps {
  site: SiteSettings;
  dark: boolean;
  nodes: readonly BecaMascotNode[];
  events: AlertEvent[];
  onSelectNode?: (id: string) => void;
}

type MascotMood = "normal" | "warning" | "offline" | "night";

const COLLAPSE_KEY = "beacon.mascot.collapsed";

function shouldAutoCollapse(): boolean {
  if (typeof window === "undefined") return false;
  if (window.innerWidth < 640) return true;
  const rootFontSize = Number.parseFloat(
    window.getComputedStyle(document.documentElement).fontSize || "16",
  );
  if (!Number.isFinite(rootFontSize) || rootFontSize <= 0) return false;
  return (
    rootFontSize > 20 ||
    window.innerWidth / rootFontSize < 50 ||
    window.innerHeight / rootFontSize < 35
  );
}

export const BecaMascot = memo(function BecaMascot({
  site,
  dark,
  nodes,
  events,
  onSelectNode,
}: BecaMascotProps) {
  const { locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_KEY);
      if (saved === "1") return true;
      if (saved === "0") return false;
      return shouldAutoCollapse();
    } catch {
      return shouldAutoCollapse();
    }
  });
  const [bubbleOpen, setBubbleOpen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [idleReady, setIdleReady] = useState(false);
  const lastAlertSigRef = useRef<string>("");
  const bubbleId = useId();
  const mascotTriggerRef = useRef<HTMLButtonElement | null>(null);
  const expandButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusRef = useRef<"trigger" | "expand" | null>(null);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === "expand" && collapsed) {
      expandButtonRef.current?.focus();
    } else if (target === "trigger" && !collapsed) {
      mascotTriggerRef.current?.focus();
    }
  }, [collapsed, bubbleOpen]);

  useEffect(() => {
    if (!bubbleOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        pendingFocusRef.current = "trigger";
        setBubbleOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bubbleOpen]);

  // 延后至浏览器空闲时再挂载吉祥物媒体，避免抢占首屏关键路径带宽与主线程
  useEffect(() => {
    if (typeof window === "undefined") {
      setIdleReady(true);
      return;
    }
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(() => setIdleReady(true), { timeout: 1200 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setIdleReady(true), 300);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncAutoCollapse = () => {
      try {
        const saved = localStorage.getItem(COLLAPSE_KEY);
        if (saved === "1" || saved === "0") return;
      } catch {
        // ignore
      }
      if (shouldAutoCollapse()) {
        setCollapsed(true);
        setBubbleOpen(false);
      }
    };
    syncAutoCollapse();
    window.addEventListener("resize", syncAutoCollapse);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncAutoCollapse);
      ro.observe(document.documentElement);
    }
    return () => {
      window.removeEventListener("resize", syncAutoCollapse);
      ro?.disconnect();
    };
  }, [idleReady]);

  const stats = useMemo(() => {
    let online = 0;
    let offline = 0;
    let grace = 0;
    const attentionNodes: BecaMascotNode[] = [];
    const firingNodeIds = new Set<string>();
    let firing = 0;
    for (const e of events) {
      if (e.status === "firing") {
        firing++;
        firingNodeIds.add(e.node_id);
      }
    }
    for (const n of nodes) {
      if (n.status === "offline") {
        offline++;
        attentionNodes.push(n);
      } else if (n.status === "grace") {
        grace++;
        online++;
        attentionNodes.push(n);
      } else {
        online++;
        if (firingNodeIds.has(n.id)) {
          attentionNodes.push(n);
        }
      }
    }
    return { online, offline, grace, firing, total: nodes.length, attentionNodes };
  }, [nodes, events]);

  // Record alert signature without auto-opening a bubble that obscures node cards
  useEffect(() => {
    const sig = stats.attentionNodes.map((n) => `${n.id}:${n.status}`).join(",");
    lastAlertSigRef.current = sig;
  }, [stats.attentionNodes]);

  const mood: MascotMood = useMemo(() => {
    if (stats.offline > 0) return "offline";
    if (stats.firing > 0 || stats.grace > 0) return "warning";
    if (dark) return "night";
    return "normal";
  }, [stats, dark]);

  const rawUrl = useMemo(() => {
    const fallback = (site.mascot_normal_url ?? "").trim();
    let chosen = fallback;
    if (mood === "offline") chosen = (site.mascot_offline_url ?? "").trim() || fallback;
    else if (mood === "warning") chosen = (site.mascot_warning_url ?? "").trim() || fallback;
    else if (mood === "night") chosen = (site.mascot_night_url ?? "").trim() || fallback;

    if (/^\/branding\/beca-(normal|warning|offline|night)\.gif$/i.test(chosen)) {
      chosen = chosen.replace(/\.gif$/i, ".webp");
    }
    if (reducedMotion && /^\/branding\/beca-(normal|warning|offline|night)\.webp$/i.test(chosen)) {
      chosen = chosen.replace(/\.webp$/i, "-static.webp");
    }
    return chosen;
  }, [mood, reducedMotion, site]);

  useEffect(() => {
    setImgError(false);
  }, [rawUrl]);

  if (!idleReady || !site.mascot_enabled || !isSafeLogoUrl(rawUrl) || imgError) {
    return null;
  }

  const mascotName = (site.mascot_name ?? "").trim() || "Beca";

  const moodMeta = {
    normal: {
      label: isEn ? "Operational" : "巡检正常",
      dotClass: "bg-success",
      defaultMsg:
        stats.total > 0
          ? isEn
            ? `All ${stats.total} nodes are online and healthy`
            : `全部 ${stats.total} 台节点在线运行中`
          : isEn
            ? "Control plane ready, waiting for nodes"
            : "控制面已就绪，等待节点接入",
    },
    warning: {
      label: isEn ? "Attention" : "状态关注",
      dotClass: "bg-warning",
      defaultMsg:
        stats.firing > 0
          ? isEn
            ? `${stats.firing} active alert${stats.firing > 1 ? "s" : ""} firing`
            : `当前有 ${stats.firing} 项告警触发中，请留意`
          : isEn
            ? `${stats.grace} node${stats.grace > 1 ? "s" : ""} experiencing heartbeat jitter`
            : `有 ${stats.grace} 台节点出现心跳波动`,
    },
    offline: {
      label: isEn ? "Node Offline" : "节点离线",
      dotClass: "bg-error",
      defaultMsg: isEn
        ? `${stats.offline} node${stats.offline > 1 ? "s" : ""} offline — click below to inspect`
        : `检测到 ${stats.offline} 台节点离线，点击下方直达详情`,
    },
    night: {
      label: isEn ? "Night Watch" : "夜间值守",
      dotClass: "bg-primary",
      defaultMsg:
        stats.total > 0
          ? isEn
            ? `${stats.online}/${stats.total} nodes running quietly overnight`
            : `夜深了，${stats.online}/${stats.total} 台节点安静运行中`
          : isEn
            ? "Night watch active, all calm"
            : "夜间值守中，一切平稳",
    },
  }[mood];

  const toggleCollapse = (next: boolean) => {
    pendingFocusRef.current = next ? "expand" : "trigger";
    setCollapsed(next);
    if (next) setBubbleOpen(false);
    try {
      localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
    } catch {
      // ignore
    }
  };

  if (collapsed) {
    return (
      <aside
        aria-label={mascotName}
        className="fixed bottom-[12px] right-[12px] z-30 pb-[env(safe-area-inset-bottom)]"
      >
        <button
          ref={expandButtonRef}
          type="button"
          onClick={() => toggleCollapse(false)}
          className="apple-glass inline-flex min-h-[24px] min-w-[24px] items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-foreground shadow-md transition-transform hover:scale-105"
          title={isEn ? `Expand ${mascotName}` : `展开 ${mascotName}`}
        >
          <span className={`size-2 rounded-full ${moodMeta.dotClass}`} />
          <Sparkles className="size-3 text-primary" />
          <span>{mascotName}</span>
          {stats.attentionNodes.length > 0 && (
            <span className="rounded-full bg-error px-1.5 py-0.2 font-mono-num text-[10px] text-on-error">
              {stats.attentionNodes.length}
            </span>
          )}
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label={mascotName}
      className="pointer-events-none fixed bottom-[12px] right-[12px] z-30 flex flex-col items-end gap-2 pb-[env(safe-area-inset-bottom)] sm:bottom-[20px] sm:right-[20px]"
    >
      {bubbleOpen && (
        <div
          id={bubbleId}
          className="pointer-events-auto apple-glass animate-beacon-enter w-68 rounded-2xl border border-border p-3 text-xs shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <span className={`size-2 rounded-full ${moodMeta.dotClass}`} />
              <span>{mascotName}</span>
              <span className="rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                {moodMeta.label}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                pendingFocusRef.current = "trigger";
                setBubbleOpen(false);
              }}
              className="text-muted-foreground hover:bg-surface hover:text-foreground"
              aria-label={isEn ? "Close bubble" : "关闭气泡"}
            >
              <X className="size-3.5" />
            </Button>
          </div>
          {(() => {
            const customGreeting = site.mascot_greeting?.trim();
            const message =
              mood === "normal" || mood === "night"
                ? customGreeting || moodMeta.defaultMsg
                : moodMeta.defaultMsg;
            return (
              <p
                className="mt-1.5 leading-relaxed text-muted-foreground"
                lang={getInlineLang(message, documentLang)}
              >
                {message}
              </p>
            );
          })()}
          {onSelectNode && stats.attentionNodes.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border/60 pt-2">
              {stats.attentionNodes.slice(0, 3).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    setBubbleOpen(false);
                    onSelectNode(n.id);
                  }}
                  className="inline-flex min-h-6 max-w-full items-center gap-1 rounded-full border border-border bg-card/80 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                >
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      n.status === "offline" ? "bg-error" : "bg-warning"
                    }`}
                  />
                  <span className="truncate">{n.name}</span>
                  <ArrowUpRight className="size-3 shrink-0 opacity-70" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="pointer-events-auto group relative flex items-end">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => toggleCollapse(true)}
          title={isEn ? `Collapse ${mascotName}` : `收起 ${mascotName}`}
          aria-label={isEn ? `Collapse ${mascotName}` : `收起 ${mascotName}`}
          className="apple-glass absolute -right-[4px] -top-[4px] z-10 min-h-[24px] min-w-[24px] border border-border text-muted-foreground opacity-80 shadow-xs transition-opacity hover:opacity-100 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
        >
          <ChevronDown className="size-3" />
        </Button>
        <button
          ref={mascotTriggerRef}
          type="button"
          aria-expanded={bubbleOpen}
          aria-controls={bubbleOpen ? bubbleId : undefined}
          onClick={() => setBubbleOpen((v) => !v)}
          title={
            isEn
              ? `${mascotName} · ${moodMeta.label} (click for status)`
              : `${mascotName} · ${moodMeta.label}（点击查看状态）`
          }
          className="relative flex h-[80px] w-[80px] items-center justify-center rounded-2xl transition-transform duration-200 hover:scale-105 active:scale-95 sm:h-[112px] sm:w-[112px]"
        >
          <img
            src={rawUrl}
            alt={mascotName}
            loading="lazy"
            decoding="async"
            onError={() => setImgError(true)}
            className="h-full w-full object-contain drop-shadow-md"
          />
          <span
            className={`absolute bottom-[4px] right-[4px] h-[10px] w-[10px] rounded-full ring-2 ring-background ${moodMeta.dotClass}`}
          />
        </button>
      </div>
    </aside>
  );
});

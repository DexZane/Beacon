import { useState } from "react";
import { Check, Link2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface PublicFilterBarProps {
  variant: "minimal" | "spatial";
  groups: string[];
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  totalCount: number;
  filteredCount: number;
}

export function PublicFilterBar({
  variant,
  groups,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  totalCount,
  filteredCount,
}: PublicFilterBarProps) {
  const [copiedScope, setCopiedScope] = useState(false);
  const isSpatial = variant === "spatial";
  const allGroups = ["__all__", ...groups];

  const copyScopedLink = () => {
    if (selectedGroup === "__all__") return;
    const url = `${window.location.origin}/s/${encodeURIComponent(selectedGroup)}`;
    void navigator.clipboard?.writeText(url).then(() => {
      setCopiedScope(true);
      toast.success(`已复制「${selectedGroup}」独立状态页链接`);
      setTimeout(() => setCopiedScope(false), 1800);
    });
  };

  if (isSpatial) {
    return (
      <div className="spatial-light-card flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
        <div className="flex w-full items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0">
          {allGroups.map((g) => {
            const active = selectedGroup === g;
            return (
              <button
                key={g}
                type="button"
                onClick={() => onSelectGroup(g)}
                className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition-all ${
                  active
                    ? "spatial-mint-grad font-semibold shadow-xs"
                    : "bg-surface/70 text-muted-foreground hover:bg-surface hover:text-foreground"
                }`}
              >
                {g === "__all__" ? `全部 (${totalCount})` : g}
              </button>
            );
          })}
          {(selectedGroup !== "__all__" || searchQuery.trim() !== "") && (
            <span className="ml-1 shrink-0 whitespace-nowrap font-mono-num text-xs text-muted-foreground">
              命中 {filteredCount}/{totalCount}
            </span>
          )}
          {selectedGroup !== "__all__" && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={copyScopedLink}
              title="复制当前分组独立公开状态页链接"
              className="h-6 shrink-0 gap-1 rounded-full px-2 text-xs text-primary"
            >
              {copiedScope ? <Check className="size-3" /> : <Link2 className="size-3" />}
              <span>{copiedScope ? "已复制" : "分享链接"}</span>
            </Button>
          )}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索节点、地区或标签..."
            className="h-9 w-full rounded-full border-border bg-card/80 pr-8 pl-8 text-xs text-foreground placeholder:text-muted-foreground sm:h-8"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
      <div className="flex w-full items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0">
        {allGroups.map((g) => {
          const active = selectedGroup === g;
          return (
            <Button
              key={g}
              type="button"
              size="xs"
              variant={active ? "secondary" : "outline"}
              onClick={() => onSelectGroup(g)}
              className={`shrink-0 whitespace-nowrap rounded-lg px-3 text-xs ${
                active
                  ? "border-transparent bg-secondary-container font-semibold text-on-secondary-container hover:bg-secondary-container/90"
                  : "border-border bg-transparent text-text-secondary hover:bg-surface hover:text-foreground"
              }`}
            >
              {g === "__all__" ? `全部 (${totalCount})` : g}
            </Button>
          );
        })}
        {(selectedGroup !== "__all__" || searchQuery.trim() !== "") && (
          <span className="ml-1 shrink-0 whitespace-nowrap font-mono-num text-xs text-text-muted">
            命中 {filteredCount}/{totalCount}
          </span>
        )}
        {selectedGroup !== "__all__" && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={copyScopedLink}
            title="复制当前分组独立公开状态页链接"
            className="h-6 shrink-0 gap-1 rounded-full px-2 text-xs text-primary"
          >
            {copiedScope ? <Check className="size-3" /> : <Link2 className="size-3" />}
            <span>{copiedScope ? "已复制" : "分享链接"}</span>
          </Button>
        )}
      </div>

      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-text-muted" />
        <Input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜索节点、地区或标签..."
          className="h-9 rounded-full border-transparent bg-[var(--md-sys-color-surface-container-high)]/70 pr-8 pl-8 text-xs shadow-none focus:border-primary/40 focus:bg-card sm:h-8"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            aria-label="清空搜索"
            className="absolute top-1/2 right-2.5 -translate-y-1/2 text-text-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

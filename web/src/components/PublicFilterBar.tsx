import { Search, X } from "lucide-react";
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
  const isSpatial = variant === "spatial";
  const allGroups = ["__all__", ...groups];

  if (isSpatial) {
    return (
      <div className="spatial-glass flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {allGroups.map((g) => {
            const active = selectedGroup === g;
            return (
              <button
                key={g}
                type="button"
                onClick={() => onSelectGroup(g)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-all ${
                  active
                    ? "bg-[#8ef0d6]/20 text-[#8ef0d6] ring-1 ring-[#8ef0d6]/45"
                    : "bg-white/8 text-white/70 hover:bg-white/15 hover:text-white"
                }`}
              >
                {g === "__all__" ? `全部 (${totalCount})` : g}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-white/50" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索节点、地区或标签..."
            className="h-8 w-full rounded-full border border-white/15 bg-black/25 pr-8 pl-8 text-xs text-white placeholder:text-white/45 outline-none focus:border-[#8ef0d6]/50"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-white/55 hover:text-white"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {allGroups.map((g) => {
          const active = selectedGroup === g;
          return (
            <Button
              key={g}
              type="button"
              size="xs"
              variant={active ? "default" : "outline"}
              onClick={() => onSelectGroup(g)}
              className={`rounded-full px-3 text-xs ${
                active ? "" : "bg-surface text-text-secondary hover:text-foreground"
              }`}
            >
              {g === "__all__" ? `全部 (${totalCount})` : g}
            </Button>
          );
        })}
        {(selectedGroup !== "__all__" || searchQuery.trim() !== "") && (
          <span className="ml-1 font-mono-num text-[11px] text-text-muted">
            命中 {filteredCount}/{totalCount}
          </span>
        )}
      </div>

      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-muted" />
        <Input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜索节点、地区或标签..."
          className="h-8 bg-surface pr-7 pl-8 text-xs shadow-none"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            aria-label="清空搜索"
            className="absolute top-1/2 right-2 -translate-y-1/2 text-text-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

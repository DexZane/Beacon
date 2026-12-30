import { memo, useMemo, useState } from "react";
import { ArrowDownWideNarrow, Check, Grid3x3, LayoutGrid, Link2, List } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { getInlineLang } from "@/components/ui/lang-region";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useI18n } from "../i18n";

export type PublicSortMode = "default" | "cpu" | "ram" | "traffic" | "conns" | "uptime";
export type PublicDensityMode = "cards" | "compact-cards" | "table";

interface PublicFilterBarProps {
  variant: "minimal" | "spatial";
  groups: string[];
  selectedGroup: string;
  onSelectGroup: (group: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  totalCount: number;
  filteredCount: number;
  sortBy?: PublicSortMode;
  onSortChange?: (sort: PublicSortMode) => void;
  showConnSort?: boolean;
  density?: PublicDensityMode;
  onDensityChange?: (density: PublicDensityMode) => void;
}

export const PublicFilterBar = memo(function PublicFilterBar({
  variant,
  groups,
  selectedGroup,
  onSelectGroup,
  searchQuery,
  onSearchChange,
  totalCount,
  filteredCount,
  sortBy = "default",
  onSortChange,
  showConnSort = false,
  density = "cards",
  onDensityChange,
}: PublicFilterBarProps) {
  const { locale, documentLang, t } = useI18n();
  const isEn = locale === "en-US";
  const [copiedScope, setCopiedScope] = useState(false);
  const isSpatial = variant === "spatial";
  const isFiltered = selectedGroup !== "__all__" || searchQuery.trim() !== "";
  const allGroups = useMemo(() => ["__all__", ...groups], [groups]);

  const copyScopedLink = () => {
    if (selectedGroup === "__all__") return;
    const url = `${window.location.origin}/s/${encodeURIComponent(selectedGroup)}`;
    void navigator.clipboard?.writeText(url).then(() => {
      setCopiedScope(true);
      toast.success(
        isEn
          ? `Copied scoped status link for "${selectedGroup}"`
          : `已复制「${selectedGroup}」独立状态页链接`,
      );
      setTimeout(() => setCopiedScope(false), 1800);
    });
  };

  if (isSpatial) {
    return (
      <div className="spatial-light-card flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
        <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
          <ToggleGroup
            type="single"
            wrap
            spacing={1.5}
            value={selectedGroup}
            onValueChange={(v) => {
              if (v) onSelectGroup(v);
            }}
            className="flex flex-wrap items-center gap-1.5"
          >
            {allGroups.map((g) => (
              <ToggleGroupItem
                key={g}
                value={g}
                lang={g === "__all__" ? undefined : getInlineLang(g, documentLang)}
                className="h-7 shrink-0 whitespace-nowrap rounded-full bg-surface/70 px-3 text-xs font-medium text-muted-foreground hover:bg-surface hover:text-foreground data-[state=on]:spatial-mint-grad data-[state=on]:font-semibold data-[state=on]:shadow-xs"
              >
                {g === "__all__" ? `${t("public.filter.all")} (${totalCount})` : g}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={
              isFiltered
                ? "ml-1 shrink-0 whitespace-nowrap font-mono-num text-xs text-muted-foreground"
                : "sr-only"
            }
          >
            {isFiltered
              ? isEn
                ? `Matched ${filteredCount}/${totalCount}`
                : `命中 ${filteredCount}/${totalCount}`
              : ""}
          </span>
          {selectedGroup !== "__all__" && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={copyScopedLink}
              title={
                isEn
                  ? "Copy standalone public status link for this group"
                  : "复制当前分组独立公开状态页链接"
              }
              className="h-6 shrink-0 gap-1 rounded-full px-2 text-xs text-primary"
            >
              {copiedScope ? <Check className="size-3" /> : <Link2 className="size-3" />}
              <span>{copiedScope ? (isEn ? "Copied" : "已复制") : isEn ? "Share link" : "分享链接"}</span>
            </Button>
          )}
        </div>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          {showConnSort && onSortChange && (
            <Button
              type="button"
              size="xs"
              variant={sortBy === "conns" ? "default" : "outline"}
              aria-pressed={sortBy === "conns"}
              onClick={() => onSortChange(sortBy === "conns" ? "default" : "conns")}
              title={
                isEn
                  ? "Sort descending by active TCP+UDP connections"
                  : "按单机 TCP+UDP 活跃连接数降序排列"
              }
              className={`h-8 shrink-0 gap-1 rounded-full px-3 text-xs ${
                sortBy === "conns"
                  ? "spatial-mint-grad border-0 font-semibold"
                  : "border-border bg-card/80 text-muted-foreground hover:text-foreground"
              }`}
            >
              <ArrowDownWideNarrow className="size-3.5" />
              <span>
                {sortBy === "conns"
                  ? isEn
                    ? "Conns ↓"
                    : "连接数降序"
                  : isEn
                    ? "By Conns"
                    : "按连接数"}
              </span>
            </Button>
          )}
          <SearchInput
            aria-label={t("public.filter.searchAria")}
            value={searchQuery}
            onValueChange={onSearchChange}
            clearLabel={t("public.filter.clearSearch")}
            placeholder={t("public.filter.searchPlaceholder")}
            containerClassName="flex-1 sm:w-64 sm:flex-none"
            iconClassName="left-3"
            className="h-9 w-full rounded-full border-border bg-card/80 text-xs text-foreground placeholder:text-muted-foreground sm:h-8"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
      <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
        <ToggleGroup
          type="single"
          wrap
          spacing={1.5}
          value={selectedGroup}
          onValueChange={(v) => {
            if (v) onSelectGroup(v);
          }}
          className="flex flex-wrap items-center gap-1.5"
        >
          {allGroups.map((g) => (
            <ToggleGroupItem
              key={g}
              value={g}
              variant="outline"
              lang={g === "__all__" ? undefined : getInlineLang(g, documentLang)}
              className="h-7 shrink-0 whitespace-nowrap rounded-lg border-border bg-transparent px-3 text-xs text-text-secondary hover:bg-surface hover:text-foreground data-[state=on]:border-transparent data-[state=on]:bg-secondary-container data-[state=on]:font-semibold data-[state=on]:text-on-secondary-container"
            >
              {g === "__all__" ? `${t("public.filter.all")} (${totalCount})` : g}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={
            isFiltered
              ? "ml-1 shrink-0 whitespace-nowrap font-mono-num text-xs text-text-muted"
              : "sr-only"
          }
        >
          {isFiltered
            ? isEn
              ? `Matched ${filteredCount}/${totalCount}`
              : `命中 ${filteredCount}/${totalCount}`
            : ""}
        </span>
        {selectedGroup !== "__all__" && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={copyScopedLink}
            title={
              isEn
                ? "Copy standalone public status link for this group"
                : "复制当前分组独立公开状态页链接"
            }
            className="h-6 shrink-0 gap-1 rounded-full px-2 text-xs text-primary"
          >
            {copiedScope ? <Check className="size-3" /> : <Link2 className="size-3" />}
            <span>{copiedScope ? (isEn ? "Copied" : "已复制") : isEn ? "Share link" : "分享链接"}</span>
          </Button>
        )}
      </div>

      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
        {onDensityChange && (
          <div
            role="group"
            aria-label={isEn ? "Public page view density" : "公开页视图密度"}
            className="inline-flex h-8 shrink-0 items-center rounded-full border border-border bg-surface/75 p-0.5"
          >
            <button
              type="button"
              onClick={() => onDensityChange("cards")}
              title={isEn ? "Comfortable 2-column card view" : "舒适双列卡片视图"}
              aria-label={isEn ? "2-Col — Comfortable 2-column card view" : "双列 — 舒适双列卡片视图"}
              aria-pressed={density === "cards"}
              className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                density === "cards"
                  ? "bg-card text-primary shadow-2xs dark:text-primary-hover"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <LayoutGrid className="size-3.5" />
              <span className="hidden sm:inline">{isEn ? "2-Col" : "双列"}</span>
            </button>
            <button
              type="button"
              onClick={() => onDensityChange("compact-cards")}
              title={isEn ? "Compact 3-column card view" : "宽屏三列紧凑卡片视图"}
              aria-label={isEn ? "3-Col — Compact 3-column card view" : "三列 — 宽屏三列紧凑卡片视图"}
              aria-pressed={density === "compact-cards"}
              className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                density === "compact-cards"
                  ? "bg-card text-primary shadow-2xs dark:text-primary-hover"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Grid3x3 className="size-3.5" />
              <span className="hidden sm:inline">{isEn ? "3-Col" : "三列"}</span>
            </button>
            <button
              type="button"
              onClick={() => onDensityChange("table")}
              title={
                isEn
                  ? "Collapsible grouped table view (best for 20–100+ nodes)"
                  : "可按分组折叠的高密度表格（适合 20–100+ 节点）"
              }
              aria-label={isEn ? "High-density grouped table view" : "高密度分组表格视图"}
              aria-pressed={density === "table"}
              className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors ${
                density === "table"
                  ? "bg-card text-primary shadow-2xs dark:text-primary-hover"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <List className="size-3.5" />
              <span className="hidden sm:inline">{isEn ? "Table" : "表格"}</span>
            </button>
          </div>
        )}
        {onSortChange && (
          <Select
            value={sortBy}
            onValueChange={(v) => onSortChange(v as PublicSortMode)}
          >
            <SelectTrigger
              size="sm"
              aria-label={t("public.filter.sortAria")}
              className="h-8 w-auto min-w-[116px] shrink-0 gap-1 rounded-full border-border bg-card px-2.5 text-xs"
            >
              <ArrowDownWideNarrow className="size-3.5 shrink-0 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{t("public.filter.sort.default")}</SelectItem>
              <SelectItem value="cpu">{isEn ? "CPU ↓" : "CPU 降序"}</SelectItem>
              <SelectItem value="ram">{isEn ? "RAM ↓" : "内存降序"}</SelectItem>
              <SelectItem value="traffic">{isEn ? "Quota %" : "流量占比"}</SelectItem>
              {showConnSort && (
                <SelectItem value="conns">{isEn ? "Conns ↓" : "连接数降序"}</SelectItem>
              )}
              <SelectItem value="uptime">{isEn ? "30d Uptime" : "30日可用率"}</SelectItem>
            </SelectContent>
          </Select>
        )}
        <SearchInput
          aria-label={t("public.filter.searchAria")}
          value={searchQuery}
          onValueChange={onSearchChange}
          clearLabel={t("public.filter.clearSearch")}
          placeholder={t("public.filter.searchPlaceholder")}
          containerClassName="min-w-[140px] flex-1 sm:w-60 sm:flex-none"
          iconClassName="left-3 text-text-muted"
          clearButtonClassName="text-text-muted"
          className="h-9 rounded-full border-transparent bg-[var(--md-sys-color-surface-container-high)]/70 text-xs shadow-none focus:border-primary/40 focus:bg-card sm:h-8"
        />
      </div>
    </div>
  );
});

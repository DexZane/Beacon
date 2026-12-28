import { useRef } from "react";
import { Globe2, Plus, Tag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PRESET_GROUPS, PRESET_TAGS } from "../../utils/format";

interface NodeGroupTagsSectionProps {
  group: string;
  onGroupChange: (v: string) => void;
  tags: string[];
  onToggleTag: (tag: string) => void;
  customTagInput: string;
  onCustomTagInputChange: (v: string) => void;
  onAddCustomTags: () => void;
}

export function NodeGroupTagsSection({
  group,
  onGroupChange,
  tags,
  onToggleTag,
  customTagInput,
  onCustomTagInputChange,
  onAddCustomTags,
}: NodeGroupTagsSectionProps) {
  const customTagInputRef = useRef<HTMLInputElement | null>(null);
  const customTagButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(
    new Map(),
  );

  const customTags = tags.filter(
    (t) => !PRESET_TAGS.includes(t as (typeof PRESET_TAGS)[number]),
  );

  const handleRemoveCustomTag = (tag: string, index: number) => {
    const remaining = customTags.filter((t) => t !== tag);
    const nextFocusTag =
      remaining.length > 0
        ? remaining[Math.min(index, remaining.length - 1)]
        : null;
    onToggleTag(tag);
    requestAnimationFrame(() => {
      if (nextFocusTag) {
        const nextBtn = customTagButtonRefs.current.get(nextFocusTag);
        if (nextBtn?.isConnected) {
          nextBtn.focus();
          return;
        }
      }
      customTagInputRef.current?.focus();
    });
  };

  return (
    <section className="space-y-3 border-t border-border-subtle pt-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        <Globe2 className="size-3.5 text-primary" />
        <span>分组（按地区预设或自定义）</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {PRESET_GROUPS.map((g) => (
          <Button
            key={g}
            type="button"
            size="xs"
            variant={group === g ? "default" : "outline"}
            aria-pressed={group === g}
            onClick={() => onGroupChange(g)}
            className="h-7 px-2.5 text-xs"
          >
            {g}
          </Button>
        ))}
        <Input
          aria-label="自定义分组"
          value={group}
          onChange={(e) => onGroupChange(e.target.value)}
          placeholder="自定义分组"
          className="h-7 w-32 bg-surface/60 text-xs"
        />
      </div>

      <div className="flex items-center gap-1.5 pt-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        <Tag className="size-3.5 text-primary" />
        <span>标签（IP 属性 / 线路 / 用途预设）</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {PRESET_TAGS.map((t) => {
          const active = tags.includes(t);
          return (
            <Button
              key={t}
              type="button"
              size="xs"
              variant={active ? "default" : "outline"}
              aria-pressed={active}
              onClick={() => onToggleTag(t)}
              className="h-6 px-2 text-xs"
            >
              {active ? "✓ " : ""}
              {t}
            </Button>
          );
        })}
      </div>

      {customTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">已选自定义:</span>
          {customTags.map((t, index) => (
            <Badge
              key={t}
              asChild
              variant="secondary"
              className="cursor-pointer gap-1 rounded-sm bg-primary-container text-xs text-on-primary-container outline-none hover:bg-primary-container/85"
            >
              <button
                ref={(el) => {
                  if (el) {
                    customTagButtonRefs.current.set(t, el);
                  } else {
                    customTagButtonRefs.current.delete(t);
                  }
                }}
                type="button"
                aria-label={`移除标签 ${t}`}
                onClick={() => handleRemoveCustomTag(t, index)}
              >
                #{t} ×
              </button>
            </Badge>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2">
        <Input
          ref={customTagInputRef}
          aria-label="自定义标签"
          value={customTagInput}
          onChange={(e) => onCustomTagInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onAddCustomTags();
            }
          }}
          placeholder="输入自定义标签（逗号分隔，回车添加）"
          className="h-8 flex-1 bg-surface/60 text-xs"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onAddCustomTags}
          className="h-8 text-xs"
        >
          <Plus className="size-3.5" />
          添加
        </Button>
      </div>
    </section>
  );
}

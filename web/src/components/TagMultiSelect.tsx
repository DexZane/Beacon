import { useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";

interface TagMultiSelectProps {
  options: readonly string[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}

export function TagMultiSelect({
  options,
  value,
  onChange,
  placeholder = "选择标签（可多选）",
}: TagMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState("");

  const mergedOptions = Array.from(new Set([...options, ...value]));

  const toggle = (tag: string) => {
    if (value.includes(tag)) {
      onChange(value.filter((t) => t !== tag));
    } else {
      onChange([...value, tag]);
    }
  };

  const addCustom = () => {
    const parts = customDraft
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange(Array.from(new Set([...value, ...parts])));
    setCustomDraft("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-surface px-3 py-1.5 text-left text-xs transition-colors outline-none hover:border-ring/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {value.length === 0 ? (
              <span className="text-muted-foreground">{placeholder}</span>
            ) : (
              value.map((t) => (
                <Badge
                  key={t}
                  variant="secondary"
                  className="gap-1 rounded-sm bg-card px-1.5 py-0 text-xs font-normal text-foreground"
                >
                  <span>{t}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(t);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        toggle(t);
                      }
                    }}
                    className="rounded-xs text-text-muted hover:text-foreground"
                  >
                    <X className="size-3" />
                  </span>
                </Badge>
              ))
            )}
          </div>
          <ChevronDown
            className={`size-4 shrink-0 text-muted-foreground transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) p-2"
      >
        <ScrollArea className="max-h-52 pr-1">
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
            {mergedOptions.map((tag) => {
              const checked = value.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggle(tag)}
                  className={`flex items-center justify-between gap-1.5 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                    checked
                      ? "bg-primary/12 font-medium text-primary"
                      : "text-foreground hover:bg-surface"
                  }`}
                >
                  <span className="truncate">{tag}</span>
                  {checked && <Check className="size-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </ScrollArea>

        <div className="mt-2 flex items-center gap-1.5 border-t border-border-subtle pt-2">
          <Input
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCustom();
              }
            }}
            placeholder="自定义标签（回车添加）"
            className="h-7 flex-1 bg-surface text-xs shadow-none"
          />
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={addCustom}
            className="h-7 px-2"
          >
            <Plus className="size-3" />
          </Button>
          {value.length > 0 && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onChange([])}
              className="h-7 px-2 text-text-muted hover:text-foreground"
            >
              清空
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

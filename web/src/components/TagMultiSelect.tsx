import { useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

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
  const [searchDraft, setSearchDraft] = useState("");

  const mergedOptions = Array.from(new Set([...options, ...value]));

  const toggle = (tag: string) => {
    if (value.includes(tag)) {
      onChange(value.filter((t) => t !== tag));
    } else {
      onChange([...value, tag]);
    }
  };

  const addCustom = (raw: string) => {
    const parts = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    onChange(Array.from(new Set([...value, ...parts])));
    setSearchDraft("");
  };

  const trimmedSearch = searchDraft.trim();
  const canCreateCustom =
    trimmedSearch.length > 0 && !mergedOptions.includes(trimmedSearch);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-surface px-2.5 py-1 text-left text-xs transition-colors hover:border-ring/60 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
          {value.length === 0 ? (
            <PopoverTrigger asChild>
              <button
                type="button"
                className="flex min-h-6 w-full items-center justify-between gap-2 px-0.5 text-left text-xs outline-none"
              >
                <span className="text-muted-foreground">{placeholder}</span>
                <ChevronDown
                  className={`size-4 shrink-0 text-muted-foreground transition-transform ${
                    open ? "rotate-180" : ""
                  }`}
                />
              </button>
            </PopoverTrigger>
          ) : (
            <>
              <div
                className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-1"
                onClick={() => setOpen((v) => !v)}
              >
                {value.map((t) => (
                  <Badge
                    key={t}
                    variant="secondary"
                    className="gap-0.5 rounded-sm bg-card py-0 pl-2 pr-0.5 text-xs font-normal text-foreground"
                  >
                    <span>{t}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`移除标签 ${t}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(t);
                      }}
                      className="rounded-sm text-text-muted hover:text-foreground"
                    >
                      <X className="size-3" />
                    </Button>
                  </Badge>
                ))}
              </div>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={placeholder}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <ChevronDown
                    className={`size-4 transition-transform ${
                      open ? "rotate-180" : ""
                    }`}
                  />
                </Button>
              </PopoverTrigger>
            </>
          )}
        </div>
      </PopoverAnchor>

      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) p-0"
      >
        <Command>
          <CommandInput
            value={searchDraft}
            onValueChange={setSearchDraft}
            placeholder="搜索或输入自定义标签..."
            className="h-8 text-xs"
          />
          <CommandList className="max-h-52">
            <CommandEmpty className="py-3 text-center text-xs text-muted-foreground">
              {canCreateCustom ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => addCustom(trimmedSearch)}
                  className="gap-1 text-xs text-primary"
                >
                  <Plus className="size-3" />
                  <span>创建标签「{trimmedSearch}」</span>
                </Button>
              ) : (
                "未找到匹配标签"
              )}
            </CommandEmpty>
            <CommandGroup>
              {mergedOptions.map((tag) => {
                const checked = value.includes(tag);
                return (
                  <CommandItem
                    key={tag}
                    value={tag}
                    onSelect={() => toggle(tag)}
                    className="flex cursor-pointer items-center justify-between text-xs"
                  >
                    <span className="truncate">{tag}</span>
                    <Check
                      className={`size-3.5 shrink-0 ${
                        checked ? "opacity-100 text-primary" : "opacity-0"
                      }`}
                    />
                  </CommandItem>
                );
              })}
              {canCreateCustom && (
                <CommandItem
                  value={`__create__${trimmedSearch}`}
                  onSelect={() => addCustom(trimmedSearch)}
                  className="flex cursor-pointer items-center gap-1.5 text-xs text-primary"
                >
                  <Plus className="size-3.5 shrink-0" />
                  <span>添加自定义标签「{trimmedSearch}」</span>
                </CommandItem>
              )}
            </CommandGroup>
          </CommandList>
          {value.length > 0 && (
            <div className="flex items-center justify-between border-t border-border px-2.5 py-1.5 text-[11px] text-muted-foreground">
              <span>已选 {value.length} 个标签</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onChange([])}
                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              >
                清空
              </Button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

import { useRef, useState } from "react";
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
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

interface TagMultiSelectProps {
  id?: string;
  options: readonly string[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

export function TagMultiSelect({
  id,
  options,
  value,
  onChange,
  placeholder = "选择标签（可多选）",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: TagMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const commandInputRef = useRef<HTMLInputElement | null>(null);
  const chipRemoveRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const mergedOptions = Array.from(new Set([...options, ...value]));

  const toggle = (tag: string) => {
    if (value.includes(tag)) {
      onChange(value.filter((t) => t !== tag));
    } else {
      onChange([...value, tag]);
    }
  };

  const handleRemoveChip = (tag: string, index: number) => {
    const remaining = value.filter((t) => t !== tag);
    const nextFocusTag =
      remaining.length > 0
        ? remaining[Math.min(index, remaining.length - 1)]
        : null;
    onChange(remaining);
    requestAnimationFrame(() => {
      if (nextFocusTag) {
        const nextBtn = chipRemoveRefs.current.get(nextFocusTag);
        if (nextBtn?.isConnected) {
          nextBtn.focus();
          return;
        }
      }
      triggerRef.current?.focus();
    });
  };

  const handleClearAll = () => {
    onChange([]);
    requestAnimationFrame(() => {
      if (commandInputRef.current?.isConnected) {
        commandInputRef.current.focus();
      } else {
        triggerRef.current?.focus();
      }
    });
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

  const triggerAriaLabel =
    ariaLabel ?? (!id && !ariaLabelledBy ? placeholder : undefined);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-surface px-2.5 py-1 text-left text-xs transition-colors hover:border-ring/60 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {value.map((t, index) => (
              <Badge
                key={t}
                variant="secondary"
                className="gap-0.5 rounded-sm bg-card py-0 pl-2 pr-0.5 text-xs font-normal text-foreground"
              >
                <span>{t}</span>
                <Button
                  ref={(el) => {
                    if (el) {
                      chipRemoveRefs.current.set(t, el);
                    } else {
                      chipRemoveRefs.current.delete(t);
                    }
                  }}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => handleRemoveChip(t, index)}
                  aria-label={`移除标签 ${t}`}
                  className="rounded-sm text-text-muted hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </Badge>
            ))}
            <PopoverTrigger asChild>
              <button
                ref={triggerRef}
                id={id}
                type="button"
                aria-label={triggerAriaLabel}
                aria-labelledby={ariaLabelledBy}
                aria-describedby={ariaDescribedBy}
                aria-expanded={open}
                className="inline-flex min-h-6 min-w-6 flex-1 items-center justify-between gap-2 px-0.5 text-left outline-none"
              >
                {value.length === 0 ? (
                  <span className="text-muted-foreground">{placeholder}</span>
                ) : (
                  <span className="sr-only">
                    {`已选 ${value.length} 个标签，点击选择更多`}
                  </span>
                )}
                <ChevronDown
                  aria-hidden="true"
                  className={`ml-auto size-4 shrink-0 text-muted-foreground transition-transform ${
                    open ? "rotate-180" : ""
                  }`}
                />
              </button>
            </PopoverTrigger>
          </div>
        </div>
      </PopoverAnchor>

      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) p-0"
      >
        <Command>
          <CommandInput
            ref={commandInputRef}
            value={searchDraft}
            onValueChange={setSearchDraft}
            aria-label="搜索或输入自定义标签"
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
                onClick={handleClearAll}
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

import { useMemo } from "react";
import { Layers, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNodesMeta, type NodeMetaItem } from "../stores/telemetryStore";
import type { SelectorRule } from "../types/contract";
import { PRESET_GROUPS, PRESET_TAGS, matchesSelector } from "../utils/format";
import { TagMultiSelect } from "./TagMultiSelect";

interface SelectorEditorProps {
  value: SelectorRule;
  onChange: (next: SelectorRule) => void;
  nodes?: readonly NodeMetaItem[];
  compact?: boolean;
}

export function SelectorEditor({
  value,
  onChange,
  nodes: nodesProp,
  compact = false,
}: SelectorEditorProps) {
  const storeNodes = useNodesMeta();
  const nodes = nodesProp ?? storeNodes;
  const allGroups = useMemo(
    () =>
      Array.from(
        new Set([...nodes.map((n) => n.group).filter(Boolean), ...PRESET_GROUPS, ...value.groups]),
      ),
    [nodes, value.groups],
  );

  const allTags = useMemo(
    () =>
      Array.from(
        new Set([...nodes.flatMap((n) => n.tags), ...PRESET_TAGS, ...value.tags]),
      ),
    [nodes, value.tags],
  );

  const matchedNodes = useMemo(
    () => nodes.filter((n) => matchesSelector(n, value)),
    [nodes, value],
  );

  const toggleGroup = (g: string) => {
    const exists = value.groups.includes(g);
    onChange({
      ...value,
      groups: exists ? value.groups.filter((x) => x !== g) : [...value.groups, g],
    });
  };

  return (
    <div className={compact ? "space-y-2.5" : "space-y-3"}>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1.5 text-text-secondary">
            <Layers className="size-3.5 text-primary" />
            <span>目标分组（多选，留空=全部分组）</span>
          </span>
          {value.groups.length > 0 && (
            <button
              type="button"
              onClick={() => onChange({ ...value, groups: [] })}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              清空分组
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {allGroups.map((g) => {
            const active = value.groups.includes(g);
            return (
              <Button
                key={g}
                type="button"
                size="xs"
                variant={active ? "default" : "outline"}
                aria-pressed={active}
                onClick={() => toggleGroup(g)}
                className="h-6 px-2 text-xs"
              >
                {active ? "✓ " : ""}
                {g}
              </Button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="block text-xs text-text-secondary">
          目标标签（多选，命中任一标签即匹配，留空=不限标签）
        </span>
        <TagMultiSelect
          options={allTags}
          value={value.tags}
          onChange={(tags) => onChange({ ...value, tags })}
          placeholder="选择匹配标签（留空不限）"
        />
      </div>

      <div className="rounded-md border border-border-subtle bg-surface/70 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-text-secondary">
            <Users className="size-3.5 text-primary" />
            <span>实时命中预览</span>
          </span>
          <span className="font-mono-num text-primary">
            已命中 {matchedNodes.length}/{nodes.length} 台节点
          </span>
        </div>
        {matchedNodes.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {matchedNodes.slice(0, compact ? 8 : 16).map((n) => (
              <Badge
                key={n.id}
                variant="secondary"
                className="rounded-sm bg-card px-1.5 py-0 text-xs font-normal text-foreground"
              >
                <span
                  className={`mr-1 size-1.5 rounded-full ${
                    n.status === "online"
                      ? "bg-success"
                      : n.status === "grace"
                        ? "bg-warning"
                        : "bg-error"
                  }`}
                />
                {n.name}
              </Badge>
            ))}
            {matchedNodes.length > (compact ? 8 : 16) && (
              <span className="self-center font-mono-num text-xs text-muted-foreground">
                +{matchedNodes.length - (compact ? 8 : 16)} 台
              </span>
            )}
          </div>
        ) : (
          <div className="mt-1 text-xs text-warning">
            当前选择器未命中任何已接入节点
          </div>
        )}
      </div>
    </div>
  );
}

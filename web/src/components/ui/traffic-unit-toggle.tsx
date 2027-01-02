import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import type { TrafficUnit } from "../../utils/trafficUnit";

interface TrafficUnitToggleProps {
  value: TrafficUnit;
  onValueChange: (unit: TrafficUnit) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}

const TRAFFIC_UNITS: readonly TrafficUnit[] = ["MB", "GB"];

export function TrafficUnitToggle({
  value,
  onValueChange,
  ariaLabel,
  disabled = false,
  className,
}: TrafficUnitToggleProps) {
  return (
    <ToggleGroup
      type="single"
      wrap={false}
      disabled={disabled}
      aria-label={ariaLabel}
      value={value}
      onValueChange={(next) => {
        if (next === "MB" || next === "GB") {
          onValueChange(next);
        }
      }}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-0.5 rounded-md border border-input bg-surface/60 p-0.5",
        className,
      )}
    >
      {TRAFFIC_UNITS.map((unit) => (
        <ToggleGroupItem
          key={unit}
          value={unit}
          className="h-7 min-w-0 shrink-0 rounded-sm px-2 font-mono-num text-xs text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-primary-container data-[state=on]:font-semibold data-[state=on]:text-on-primary-container"
        >
          {unit}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

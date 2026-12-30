import * as React from "react"
import { cn } from "@/lib/utils"
import { Progress as ProgressPrimitive } from "radix-ui"

export type ProgressVariant = "default" | "cpu" | "ram" | "disk" | "traffic"

function resolveIndicatorClass(variant: ProgressVariant, value: number): string {
  if (variant === "default") return "bg-primary"
  if (value >= 88) {
    return "bg-error"
  }
  if (value >= 75) {
    return "bg-warning"
  }
  switch (variant) {
    case "cpu":
      return "bg-metric-cpu"
    case "ram":
      return "bg-metric-ram"
    case "disk":
      return "bg-metric-disk"
    case "traffic":
      return "bg-metric-traffic"
  }
}

type BaseProgressProps = Omit<
  React.ComponentProps<typeof ProgressPrimitive.Root>,
  "aria-label" | "aria-labelledby"
> & {
  variant?: ProgressVariant
}

export type ProgressProps = BaseProgressProps &
  (
    | { "aria-label": string; "aria-labelledby"?: string }
    | { "aria-label"?: string; "aria-labelledby": string }
  )

function Progress({
  className,
  value,
  variant = "default",
  ...props
}: ProgressProps) {
  const numericVal = typeof value === "number" && Number.isFinite(value) ? value : 0
  const safeVal = Math.max(0, Math.min(100, numericVal))
  const indicatorClass = resolveIndicatorClass(variant, safeVal)

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={safeVal}
      max={100}
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full border border-progress-track-border bg-progress-track",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        data-variant={variant}
        className={cn(
          "h-full w-full flex-1 rounded-full transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
          indicatorClass
        )}
        style={{ transform: `translateX(-${100 - safeVal}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }

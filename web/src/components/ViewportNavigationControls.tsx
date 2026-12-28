import { memo, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface ViewportNavigationLabels {
  toolbar: string;
  zoomIn: string;
  zoomOut: string;
  panLeft: string;
  panRight: string;
  panUp?: string;
  panDown?: string;
  reset: string;
}

export interface ViewportNavigationControlsProps {
  mode: "1d" | "2d";
  labels: ViewportNavigationLabels;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onPanLeft: () => void;
  onPanRight: () => void;
  onPanUp?: () => void;
  onPanDown?: () => void;
  onReset: () => void;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canPanLeft: boolean;
  canPanRight: boolean;
  canPanUp?: boolean;
  canPanDown?: boolean;
  canReset: boolean;
  zoomLabel?: string;
  leadingControls?: ReactNode;
  className?: string;
}

function ToolbarIconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          onClick={onClick}
          aria-label={label}
          className="text-foreground hover:bg-surface disabled:opacity-40"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export const ViewportNavigationControls = memo(function ViewportNavigationControls({
  mode,
  labels,
  onZoomIn,
  onZoomOut,
  onPanLeft,
  onPanRight,
  onPanUp,
  onPanDown,
  onReset,
  canZoomIn,
  canZoomOut,
  canPanLeft,
  canPanRight,
  canPanUp = false,
  canPanDown = false,
  canReset,
  zoomLabel,
  leadingControls,
  className,
}: ViewportNavigationControlsProps) {
  return (
    <TooltipProvider delayDuration={150}>
      <div
        role="toolbar"
        aria-label={labels.toolbar}
        className={cn(
          "inline-flex items-center gap-0.5 rounded-full border border-border/80 bg-card/85 p-1 shadow-xs backdrop-blur-md",
          className,
        )}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {leadingControls && (
          <>
            {leadingControls}
            <span className="mx-0.5 h-3.5 w-px bg-border/70" aria-hidden="true" />
          </>
        )}

        <ToolbarIconButton
          label={labels.zoomIn}
          disabled={!canZoomIn}
          onClick={onZoomIn}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        {zoomLabel && (
          <span
            aria-hidden="true"
            className="min-w-[2.5rem] text-center font-mono-num text-[10px] font-medium text-muted-foreground select-none"
          >
            {zoomLabel}
          </span>
        )}

        <ToolbarIconButton
          label={labels.zoomOut}
          disabled={!canZoomOut}
          onClick={onZoomOut}
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </ToolbarIconButton>

        <span className="mx-0.5 h-3.5 w-px bg-border/70" aria-hidden="true" />

        <ToolbarIconButton
          label={labels.panLeft}
          disabled={!canPanLeft}
          onClick={onPanLeft}
        >
          <ArrowLeft className="size-3" aria-hidden="true" />
        </ToolbarIconButton>

        {mode === "2d" && onPanUp && labels.panUp && (
          <ToolbarIconButton
            label={labels.panUp}
            disabled={!canPanUp}
            onClick={onPanUp}
          >
            <ArrowUp className="size-3" aria-hidden="true" />
          </ToolbarIconButton>
        )}

        {mode === "2d" && onPanDown && labels.panDown && (
          <ToolbarIconButton
            label={labels.panDown}
            disabled={!canPanDown}
            onClick={onPanDown}
          >
            <ArrowDown className="size-3" aria-hidden="true" />
          </ToolbarIconButton>
        )}

        <ToolbarIconButton
          label={labels.panRight}
          disabled={!canPanRight}
          onClick={onPanRight}
        >
          <ArrowRight className="size-3" aria-hidden="true" />
        </ToolbarIconButton>

        <span className="mx-0.5 h-3.5 w-px bg-border/70" aria-hidden="true" />

        <ToolbarIconButton
          label={labels.reset}
          disabled={!canReset}
          onClick={onReset}
        >
          <RotateCcw className="size-3" aria-hidden="true" />
        </ToolbarIconButton>
      </div>
    </TooltipProvider>
  );
});

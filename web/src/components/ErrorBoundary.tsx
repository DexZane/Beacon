import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
  label?: string;
  compact?: boolean;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error || "Unknown render error"),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 保留控制台排错堆栈，避免静默吞掉异常
    console.error(`[ErrorBoundary:${this.props.label ?? "root"}]`, error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: "" });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    if (this.props.fallback) {
      return this.props.fallback;
    }
    if (this.props.compact) {
      return (
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-2 rounded-xl border border-error/30 bg-error/5 px-4 py-6 text-center text-xs text-muted-foreground"
        >
          <div className="flex items-center gap-1.5 font-medium text-error">
            <AlertTriangle className="size-4" />
            <span>{this.props.label ? `${this.props.label} 渲染异常` : "组件渲染异常"}</span>
          </div>
          {this.state.message && (
            <p className="max-w-md truncate font-mono-num text-[11px] opacity-80">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface"
          >
            <RotateCcw className="size-3" />
            <span>重试渲染</span>
          </button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div className="w-full max-w-md rounded-2xl border border-error/30 bg-card p-6 shadow-sm">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-error/10 text-error">
            <AlertTriangle className="size-5" />
          </div>
          <h2 className="text-base font-bold text-foreground">
            {this.props.label ? `${this.props.label} 遇到渲染错误` : "页面渲染遇到异常"}
          </h2>
          <p className="mt-1.5 text-xs text-muted-foreground">
            已隔离本次前端异常以防止整页白屏。您可以点击重试，或刷新页面恢复。
          </p>
          {this.state.message && (
            <pre className="mt-3 max-h-24 overflow-auto rounded-lg border border-border bg-surface p-2 text-left font-mono-num text-[11px] text-error">
              {this.state.message}
            </pre>
          )}
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-on-primary transition-colors hover:bg-primary-hover"
            >
              <RotateCcw className="size-3.5" />
              <span>尝试恢复</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-dim"
            >
              <span>刷新页面</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

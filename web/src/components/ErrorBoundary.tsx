import { Component, type ContextType, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { I18nContext, type Locale } from "../i18n";

interface ErrorBoundaryProps {
  children: ReactNode;
  label?: string;
  compact?: boolean;
  pageLevel?: boolean;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

interface ResolvedCopy {
  langAttr?: Locale;
  compactTitle: string;
  compactRetry: string;
  pageTitle: string;
  pageDescription: string;
  retry: string;
  reload: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  static contextType = I18nContext;
  declare context: ContextType<typeof I18nContext>;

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

  private resolveCopy(): ResolvedCopy {
    const label = this.props.label;
    const fallbackZh: ResolvedCopy = {
      langAttr: "zh-CN",
      compactTitle: label ? `${label} 渲染异常` : "组件渲染异常",
      compactRetry: "重试渲染",
      pageTitle: label ? `${label} 遇到渲染错误` : "页面渲染遇到异常",
      pageDescription: "已隔离本次前端异常以防止整页白屏。您可以点击重试，或刷新页面恢复。",
      retry: "尝试恢复",
      reload: "刷新页面",
    };

    try {
      const ctx = this.context;
      if (!ctx || !ctx.hasProvider) {
        return fallbackZh;
      }
      const targetLang = ctx.documentLang;
      const translate = (key: string) => ctx.tForLocale(targetLang, key);
      const compactTitle = label
        ? translate("errorBoundary.compactTitleWithLabel").replace("{label}", label)
        : translate("errorBoundary.compactTitle");
      const pageTitle = label
        ? translate("errorBoundary.pageTitleWithLabel").replace("{label}", label)
        : translate("errorBoundary.pageTitle");

      return {
        langAttr: undefined,
        compactTitle,
        compactRetry: translate("errorBoundary.compactRetry"),
        pageTitle,
        pageDescription: translate("errorBoundary.pageDescription"),
        retry: translate("errorBoundary.retry"),
        reload: translate("errorBoundary.reload"),
      };
    } catch {
      return fallbackZh;
    }
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    if (this.props.fallback) {
      return this.props.fallback;
    }

    const copy = this.resolveCopy();

    if (this.props.compact) {
      return (
        <div
          role="alert"
          lang={copy.langAttr}
          className="flex flex-col items-center justify-center gap-2 rounded-xl border border-error/30 bg-error/5 px-4 py-6 text-center text-xs text-muted-foreground"
        >
          <div className="flex items-center gap-1.5 font-medium text-error">
            <AlertTriangle className="size-4" aria-hidden="true" />
            <span>{copy.compactTitle}</span>
          </div>
          {this.state.message && (
            <p className="max-w-md truncate font-mono-num text-[11px]">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>{copy.compactRetry}</span>
          </button>
        </div>
      );
    }

    const isPageLevel = this.props.pageLevel !== false;
    const Wrapper = isPageLevel ? "main" : "div";
    const Heading = isPageLevel ? "h1" : "h2";

    return (
      <Wrapper
        lang={copy.langAttr}
        className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-error/30 bg-card p-6 shadow-sm"
        >
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-error/10 text-error">
            <AlertTriangle className="size-5" aria-hidden="true" />
          </div>
          <Heading className="text-base font-bold text-foreground">
            {copy.pageTitle}
          </Heading>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {copy.pageDescription}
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
              <RotateCcw className="size-3.5" aria-hidden="true" />
              <span>{copy.retry}</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-dim"
            >
              <span>{copy.reload}</span>
            </button>
          </div>
        </div>
      </Wrapper>
    );
  }
}

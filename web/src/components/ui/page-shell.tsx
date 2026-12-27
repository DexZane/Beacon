import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useI18n, type Locale } from "@/i18n";
import { cn } from "@/lib/utils";

export const MAIN_CONTENT_ID = "beacon-main-content";

export type PageShellChrome = "none" | "console" | "public";

interface PageShellScrollContextValue {
  setStickySubbarDelta: (delta: 1 | -1) => void;
  setBottomToolbarDelta: (delta: 1 | -1) => void;
}

const PageShellScrollContext = createContext<PageShellScrollContextValue | null>(null);

export interface PageShellScrollChromeOptions {
  stickySubbar?: boolean;
  bottomToolbar?: boolean;
}

/**
 * Declaratively notifies the enclosing PageShell that a stacked sticky subbar
 * or fixed bottom toolbar is mounted, updating shared CSS scroll-padding tokens.
 */
export function usePageShellScrollChrome({
  stickySubbar = false,
  bottomToolbar = false,
}: PageShellScrollChromeOptions) {
  const ctx = useContext(PageShellScrollContext);

  useEffect(() => {
    if (!ctx || !stickySubbar) return;
    ctx.setStickySubbarDelta(1);
    return () => ctx.setStickySubbarDelta(-1);
  }, [ctx, stickySubbar]);

  useEffect(() => {
    if (!ctx || !bottomToolbar) return;
    ctx.setBottomToolbarDelta(1);
    return () => ctx.setBottomToolbarDelta(-1);
  }, [ctx, bottomToolbar]);
}

export interface PageShellProps {
  /** Optional decorative background layer rendered before page landmarks. */
  background?: ReactNode;
  /** Optional top banner (e.g. demo notice) rendered inside a named region landmark. */
  topBanner?: ReactNode;
  /** Accessible label for the top banner region landmark. Defaults to localized banner label. */
  topBannerLabel?: string;
  /** Optional language for the top banner landmark when it differs from documentLang. */
  topBannerLang?: Locale;
  /** Optional header/banner landmark rendered above <main>. */
  header?: ReactNode;
  /** Optional content rendered after <main> (e.g. mobile nav, drawers, mascot). */
  afterMain?: ReactNode;
  /** Layout chrome preset declaring top/bottom sticky chrome heights for CSS scroll-padding. */
  scrollChrome?: PageShellChrome;
  /** Declaratively marks a stacked sticky subbar active for top scroll-padding. */
  hasStickySubbar?: boolean;
  /** Declaratively marks a fixed bottom toolbar active for bottom scroll-padding and main padding. */
  hasBottomToolbar?: boolean;
  /** Classes for the outer layout container. */
  className?: string;
  /** Classes for the <main> landmark element. */
  mainClassName?: string;
  children: ReactNode;
}

export function PageShell({
  background,
  topBanner,
  topBannerLabel,
  topBannerLang,
  header,
  afterMain,
  scrollChrome = "none",
  hasStickySubbar = false,
  hasBottomToolbar = false,
  className,
  mainClassName,
  children,
}: PageShellProps) {
  const { documentLang, t } = useI18n();
  const bannerAriaLabel = topBannerLabel || t("landmark.topBanner");
  const effectiveTopBannerLang =
    topBannerLang && topBannerLang !== documentLang ? topBannerLang : undefined;
  const [stickySubbarCount, setStickySubbarCount] = useState(0);
  const [bottomToolbarCount, setBottomToolbarCount] = useState(0);

  const setStickySubbarDelta = useCallback((delta: 1 | -1) => {
    setStickySubbarCount((c) => Math.max(0, c + delta));
  }, []);

  const setBottomToolbarDelta = useCallback((delta: 1 | -1) => {
    setBottomToolbarCount((c) => Math.max(0, c + delta));
  }, []);

  const scrollContextValue = useMemo<PageShellScrollContextValue>(
    () => ({ setStickySubbarDelta, setBottomToolbarDelta }),
    [setStickySubbarDelta, setBottomToolbarDelta],
  );

  const stickySubbarActive = hasStickySubbar || stickySubbarCount > 0;
  const bottomToolbarActive = hasBottomToolbar || bottomToolbarCount > 0;

  useEffect(() => {
    if (typeof document === "undefined" || scrollChrome === "none") return;
    const root = document.documentElement;
    root.setAttribute("data-beacon-chrome", scrollChrome);
    return () => {
      if (root.getAttribute("data-beacon-chrome") === scrollChrome) {
        root.removeAttribute("data-beacon-chrome");
      }
    };
  }, [scrollChrome]);

  useEffect(() => {
    if (typeof document === "undefined" || !stickySubbarActive) return;
    const root = document.documentElement;
    root.setAttribute("data-beacon-sticky-subbar", "true");
    return () => {
      root.removeAttribute("data-beacon-sticky-subbar");
    };
  }, [stickySubbarActive]);

  useEffect(() => {
    if (typeof document === "undefined" || !bottomToolbarActive) return;
    const root = document.documentElement;
    root.setAttribute("data-beacon-bottom-toolbar", "true");
    return () => {
      root.removeAttribute("data-beacon-bottom-toolbar");
    };
  }, [bottomToolbarActive]);

  return (
    <PageShellScrollContext.Provider value={scrollContextValue}>
      <div
        data-beacon-shell=""
        data-beacon-chrome={scrollChrome !== "none" ? scrollChrome : undefined}
        data-beacon-sticky-subbar={stickySubbarActive ? "true" : undefined}
        data-beacon-bottom-toolbar={bottomToolbarActive ? "true" : undefined}
        className={className}
      >
        {background}
        {topBanner ? (
          <div role="region" aria-label={bannerAriaLabel} lang={effectiveTopBannerLang}>
            {topBanner}
          </div>
        ) : null}
        {header}
        <main
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
          className={cn(
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
            mainClassName,
          )}
        >
          {children}
        </main>
        {afterMain}
      </div>
    </PageShellScrollContext.Provider>
  );
}

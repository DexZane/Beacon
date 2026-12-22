import type { ReactNode } from "react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export const MAIN_CONTENT_ID = "beacon-main-content";

export interface PageShellProps {
  /** Optional decorative background layer rendered before page landmarks. */
  background?: ReactNode;
  /** Optional top banner (e.g. demo notice) rendered inside a named region landmark. */
  topBanner?: ReactNode;
  /** Accessible label for the top banner region landmark. Defaults to localized banner label. */
  topBannerLabel?: string;
  /** Optional header/banner landmark rendered above <main>. */
  header?: ReactNode;
  /** Optional content rendered after <main> (e.g. mobile nav, drawers, mascot). */
  afterMain?: ReactNode;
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
  header,
  afterMain,
  className,
  mainClassName,
  children,
}: PageShellProps) {
  const { t } = useI18n();
  const bannerAriaLabel = topBannerLabel || t("landmark.topBanner");

  return (
    <div className={className}>
      {background}
      {topBanner ? (
        <div role="region" aria-label={bannerAriaLabel}>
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
  );
}

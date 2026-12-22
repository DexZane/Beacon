import { useEffect } from "react";
import type { Domain, SurfaceMode } from "../components/ConsoleLayout";
import { useI18n } from "../i18n";
import { resolveDocumentTitle } from "../utils/documentTitle";

export interface UseDocumentTitleOptions {
  surface: SurfaceMode;
  domain: Domain;
  initialized: boolean;
  authenticated: boolean;
  siteName?: string;
}

export function useDocumentTitle({
  surface,
  domain,
  initialized,
  authenticated,
  siteName,
}: UseDocumentTitleOptions): void {
  const { locale, t } = useI18n();

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = resolveDocumentTitle({
      surface,
      domain,
      initialized,
      authenticated,
      siteName,
      t,
    });
  }, [surface, domain, initialized, authenticated, siteName, locale, t]);
}

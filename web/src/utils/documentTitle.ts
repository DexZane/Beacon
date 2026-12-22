export type DocumentTitleDomain =
  | "overview"
  | "fleet"
  | "probes"
  | "alerting"
  | "enroll"
  | "security"
  | "audit"
  | "system";

export type DocumentTitleSurface = "console" | "public";

export interface ResolveDocumentTitleParams {
  surface: DocumentTitleSurface;
  domain: DocumentTitleDomain;
  initialized: boolean;
  authenticated: boolean;
  siteName?: string;
  t: (key: string, fallback?: string) => string;
}

export function resolveRouteTitleKey(params: {
  surface: DocumentTitleSurface;
  domain: DocumentTitleDomain;
  initialized: boolean;
  authenticated: boolean;
}): string {
  if (!params.initialized) {
    return "title.setup";
  }
  if (params.surface === "public") {
    return "title.public";
  }
  if (!params.authenticated) {
    return "title.login";
  }
  return `title.domain.${params.domain}`;
}

export function resolveDocumentTitle({
  surface,
  domain,
  initialized,
  authenticated,
  siteName,
  t,
}: ResolveDocumentTitleParams): string {
  const routeKey = resolveRouteTitleKey({
    surface,
    domain,
    initialized,
    authenticated,
  });
  const routeLabel = t(routeKey);
  const resolvedSite = siteName?.trim() || "Beacon";
  if (!routeLabel || routeLabel === resolvedSite) {
    return resolvedSite;
  }
  return `${routeLabel} · ${resolvedSite}`;
}

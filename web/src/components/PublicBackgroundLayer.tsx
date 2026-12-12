import { memo, useEffect, useState } from "react";
import { isSafeLogoUrl } from "../hooks/usePublicBranding";
import type { SiteSettings } from "../types/contract";

interface PublicBackgroundLayerProps {
  site: SiteSettings;
  dark: boolean;
}

export const PublicBackgroundLayer = memo(function PublicBackgroundLayer({
  site,
  dark,
}: PublicBackgroundLayerProps) {
  const [mediaError, setMediaError] = useState(false);

  const bgType = site.bg_type ?? "none";
  const bgUrl = (site.bg_url ?? "").trim();

  useEffect(() => {
    setMediaError(false);
  }, [bgType, bgUrl]);

  if (bgType !== "image" || !isSafeLogoUrl(bgUrl) || mediaError) {
    return null;
  }

  const blurPx = Math.min(24, Math.max(0, Number(site.bg_blur ?? 0)));
  const opacity = Math.min(0.9, Math.max(0, Number(site.bg_overlay_opacity ?? 25) / 100));
  const filterStyle = blurPx > 0 ? `blur(${blurPx}px)` : undefined;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      <img
        src={bgUrl}
        alt=""
        decoding="async"
        onError={() => setMediaError(true)}
        style={{ filter: filterStyle }}
        className="h-full w-full scale-105 object-cover"
      />
      <div
        className="absolute inset-0 transition-colors duration-300"
        style={{
          backgroundColor: dark
            ? `rgba(6, 7, 20, ${Math.max(opacity, 0.55)})`
            : `rgba(248, 247, 255, ${opacity})`,
        }}
      />
    </div>
  );
});

import { memo, useEffect, useState } from "react";
import { isSafeLogoUrl } from "../hooks/usePublicBranding";
import type { SiteSettings } from "../types/contract";

interface PublicBackgroundLayerProps {
  site: SiteSettings;
  dark: boolean;
}

export const PublicBackgroundLayer = memo(function PublicBackgroundLayer({ site, dark }: PublicBackgroundLayerProps) {
  const [reducedMotion, setReducedMotion] = useState(false);
  const [saveData, setSaveData] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const [posterError, setPosterError] = useState(false);

  const bgType = site.bg_type ?? "none";
  const bgUrl = (site.bg_url ?? "").trim();
  const posterUrl = (site.bg_poster_url ?? "").trim();

  useEffect(() => {
    setMediaError(false);
    setPosterError(false);
  }, [bgType, bgUrl, posterUrl]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.("change", onChange);

    const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (nav.connection?.saveData) {
      setSaveData(true);
    }
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  if (bgType === "none" || !bgType || !isSafeLogoUrl(bgUrl)) {
    return null;
  }

  const blurPx = Math.min(24, Math.max(0, Number(site.bg_blur ?? 0)));
  const opacity = Math.min(0.9, Math.max(0, Number(site.bg_overlay_opacity ?? 35) / 100));
  const useStaticPoster = bgType === "video" && (reducedMotion || saveData || mediaError);
  const hasPoster = isSafeLogoUrl(posterUrl);

  if (useStaticPoster && (!hasPoster || posterError)) {
    return null;
  }
  if (bgType === "image" && mediaError) {
    return null;
  }

  const filterStyle = blurPx > 0 ? `blur(${blurPx}px)` : undefined;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      {bgType === "video" && !useStaticPoster ? (
        <video
          key={bgUrl}
          src={bgUrl}
          poster={hasPoster ? posterUrl : undefined}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
          onError={() => setMediaError(true)}
          style={{ filter: filterStyle }}
          className="h-full w-full scale-105 object-cover"
        />
      ) : (
        <img
          src={bgType === "video" ? posterUrl : bgUrl}
          alt=""
          onError={() => (bgType === "video" ? setPosterError(true) : setMediaError(true))}
          style={{ filter: filterStyle }}
          className="h-full w-full scale-105 object-cover"
        />
      )}
      <div
        className="absolute inset-0 transition-colors duration-300"
        style={{
          backgroundColor: dark
            ? `rgba(10, 14, 22, ${opacity})`
            : `rgba(248, 250, 252, ${opacity})`,
        }}
      />
    </div>
  );
});

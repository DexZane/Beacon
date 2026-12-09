import { Terminal } from "lucide-react";

export type OsFamily =
  | "alpine"
  | "debian"
  | "ubuntu"
  | "centos"
  | "arch"
  | "windows"
  | "darwin"
  | "freebsd"
  | "linux";

export function resolveOsFamily(os?: string | null): OsFamily | null {
  if (!os) return null;
  const s = os.trim().toLowerCase();
  if (!s) return null;
  if (s.includes("alpine")) return "alpine";
  if (s.includes("debian")) return "debian";
  if (s.includes("ubuntu")) return "ubuntu";
  if (
    s.includes("centos") ||
    s.includes("rhel") ||
    s.includes("red hat") ||
    s.includes("rocky") ||
    s.includes("alma") ||
    s.includes("fedora")
  ) {
    return "centos";
  }
  if (s.includes("arch")) return "arch";
  if (s.includes("win")) return "windows";
  if (s.includes("darwin") || s.includes("mac") || s.includes("osx")) return "darwin";
  if (s.includes("freebsd") || s.includes("bsd")) return "freebsd";
  if (s.includes("linux")) return "linux";
  return null;
}

function OsSvg({ family }: { family: OsFamily }) {
  switch (family) {
    case "alpine":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <polygon
            points="12,2 21,7 21,17 12,22 3,17 3,7"
            fill="#0D597F"
          />
          <path
            d="M6.5,15.5 L10.6,9 L13.4,13.4 L15.2,10.8 L17.8,15.5 Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "debian":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <path
            d="M12,3.5 C16.7,3.5 20,6.7 20,11.2 C20,15.2 16.9,18.2 13,18.2 C10.1,18.2 8,16.1 8,13.4 C8,11.2 9.7,9.5 11.8,9.5 C13.5,9.5 14.8,10.7 14.8,12.3 C14.8,13.6 13.8,14.5 12.6,14.5 C11.7,14.5 11,13.9 11,13.1"
            fill="none"
            stroke="#A80030"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "ubuntu":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" fill="#E95420" />
          <circle
            cx="12"
            cy="12"
            r="4.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.9"
          />
          <circle cx="12" cy="5.6" r="1.4" fill="#FFFFFF" />
          <circle cx="6.5" cy="15.2" r="1.4" fill="#FFFFFF" />
          <circle cx="17.5" cy="15.2" r="1.4" fill="#FFFFFF" />
        </svg>
      );
    case "centos":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <rect x="4" y="4" width="7.2" height="7.2" rx="1" fill="#932279" />
          <rect x="12.8" y="4" width="7.2" height="7.2" rx="1" fill="#EFA724" />
          <rect x="4" y="12.8" width="7.2" height="7.2" rx="1" fill="#262577" />
          <rect x="12.8" y="12.8" width="7.2" height="7.2" rx="1" fill="#9CCD2A" />
        </svg>
      );
    case "arch":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <path
            d="M12,2.5 C10.4,6.4 9.3,8.9 7.5,12.7 C8.7,13.9 10.1,15.3 12.2,16.7 C10,15.8 8.4,15 7.1,14.1 C5.3,17.7 3.8,20.3 3,21.5 C6.3,19.6 9,18.7 12,18.7 C15,18.7 17.7,19.6 21,21.5 C17.6,15.3 15.2,9.8 12,2.5 Z"
            fill="#1793D1"
          />
        </svg>
      );
    case "windows":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <rect x="3" y="3" width="8.3" height="8.3" rx="1" fill="#0078D4" />
          <rect x="12.7" y="3" width="8.3" height="8.3" rx="1" fill="#0078D4" />
          <rect x="3" y="12.7" width="8.3" height="8.3" rx="1" fill="#0078D4" />
          <rect x="12.7" y="12.7" width="8.3" height="8.3" rx="1" fill="#0078D4" />
        </svg>
      );
    case "darwin":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <path
            d="M15.4,12.6 C15.4,10.5 17.1,9.4 17.2,9.3 C16.2,7.9 14.7,7.7 14.2,7.7 C12.9,7.6 11.7,8.5 11,8.5 C10.3,8.5 9.3,7.7 8.2,7.7 C6.8,7.7 5.5,8.5 4.8,9.8 C3.3,12.4 4.4,16.2 5.8,18.3 C6.5,19.3 7.4,20.5 8.5,20.4 C9.6,20.4 10,19.7 11.3,19.7 C12.6,19.7 13,20.4 14.1,20.4 C15.3,20.4 16,19.3 16.7,18.3 C17.5,17.1 17.9,15.9 17.9,15.8 C17.8,15.8 15.4,14.9 15.4,12.6 Z"
            fill="currentColor"
          />
          <path
            d="M13.3,6.2 C13.9,5.5 14.3,4.5 14.2,3.5 C13.3,3.5 12.2,4.1 11.6,4.8 C11.1,5.4 10.6,6.4 10.7,7.4 C11.7,7.5 12.7,6.9 13.3,6.2 Z"
            fill="currentColor"
          />
        </svg>
      );
    case "freebsd":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <circle cx="12" cy="12.5" r="7.5" fill="#AB2B28" />
          <path d="M6.2,7.4 L4,3.8 L8.5,5.5 Z" fill="#AB2B28" />
          <path d="M17.8,7.4 L20,3.8 L15.5,5.5 Z" fill="#AB2B28" />
          <circle cx="9.6" cy="11.5" r="1.1" fill="#FFFFFF" />
          <circle cx="14.4" cy="11.5" r="1.1" fill="#FFFFFF" />
        </svg>
      );
    case "linux":
      return (
        <svg viewBox="0 0 24 24" className="block size-full" aria-hidden="true">
          <ellipse cx="12" cy="13.5" rx="6.5" ry="7.5" fill="#1F2937" />
          <ellipse cx="12" cy="14.6" rx="4" ry="5.2" fill="#F9FAFB" />
          <circle cx="10.4" cy="9.2" r="1" fill="#FFFFFF" />
          <circle cx="13.6" cy="9.2" r="1" fill="#FFFFFF" />
          <ellipse cx="12" cy="10.7" rx="1.9" ry="0.9" fill="#F59E0B" />
          <ellipse cx="9.2" cy="20.2" rx="2.1" ry="1" fill="#F59E0B" />
          <ellipse cx="14.8" cy="20.2" rx="2.1" ry="1" fill="#F59E0B" />
        </svg>
      );
  }
}

interface OsIconProps {
  os?: string | null;
  size?: "xs" | "sm" | "md";
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<OsIconProps["size"]>, string> = {
  xs: "size-3.5",
  sm: "size-4",
  md: "size-4.5",
};

export function OsIcon({ os, size = "xs", className = "" }: OsIconProps) {
  const family = resolveOsFamily(os);
  if (!family) {
    return (
      <Terminal
        className={`shrink-0 text-muted-foreground ${SIZE_CLASSES[size]} ${className}`}
        aria-hidden="true"
      />
    );
  }

  return (
    <span
      title={os || family}
      className={`inline-flex shrink-0 items-center justify-center ${SIZE_CLASSES[size]} ${className}`}
    >
      <OsSvg family={family} />
    </span>
  );
}

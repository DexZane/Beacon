import { useId } from "react";

interface BeaconLogoProps {
  className?: string;
  size?: number;
}

/**
 * Beacon 品牌矢量标志（连续折叠几何 B 字标 · 彩虹棱镜渐变版）
 * 适配浅色/暗色双态与 LiquidGlass 空间玻璃视图。
 */
export function BeaconLogo({ className = "", size = 20 }: BeaconLogoProps) {
  const uid = useId();
  const maskId = `${uid}-mask`;
  const gradId = `${uid}-rainbow`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="6"
          y1="4"
          x2="26"
          y2="28"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FF5E62" />
          <stop offset="26%" stopColor="#F59E0B" />
          <stop offset="50%" stopColor="#10B981" />
          <stop offset="75%" stopColor="#0EA5E9" />
          <stop offset="100%" stopColor="#6366F1" />
        </linearGradient>
        <mask id={maskId}>
          <rect width="32" height="32" fill="white" />
          {/* 负空间隔断：在中央交叉处为前景斜带留出利落呼吸间隙 */}
          <path
            d="M 22.3 11.4 L 9.7 20.6"
            stroke="black"
            strokeWidth="5.6"
            strokeLinecap="butt"
          />
        </mask>
      </defs>

      {/* 后层折带：左上直角 -> 穿行至右下圆弧 */}
      <path
        d="M 18.2 5.5 H 9.5 V 11.4 L 22.3 20.6 A 4.8 4.8 0 0 1 18.2 26.5 H 14.5"
        stroke={`url(#${gradId})`}
        strokeWidth="3.2"
        strokeLinecap="butt"
        strokeLinejoin="miter"
        mask={`url(#${maskId})`}
      />

      {/* 前层折带：右上圆弧 -> 穿行至左下直角 */}
      <path
        d="M 14.5 5.5 H 18.2 A 4.8 4.8 0 0 1 22.3 11.4 L 9.7 20.6 V 26.5 H 18.2"
        stroke={`url(#${gradId})`}
        strokeWidth="3.2"
        strokeLinecap="butt"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

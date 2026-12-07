import { useId } from "react";

interface BeaconLogoProps {
  className?: string;
  size?: number;
}

/**
 * Beacon 品牌矢量标志（方案 02：连续折叠几何 B 字标）
 * 使用 currentColor 继承容器前景色，适配亮暗双态与空间玻璃视图。
 */
export function BeaconLogo({ className = "", size = 20 }: BeaconLogoProps) {
  const maskId = useId();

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
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="butt"
        strokeLinejoin="miter"
        mask={`url(#${maskId})`}
      />

      {/* 前层折带：右上圆弧 -> 穿行至左下直角 */}
      <path
        d="M 14.5 5.5 H 18.2 A 4.8 4.8 0 0 1 22.3 11.4 L 9.7 20.6 V 26.5 H 18.2"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="butt"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

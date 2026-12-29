interface SeriesLineSwatchProps {
  color: string;
  dashPattern?: ReadonlyArray<number>;
  width?: number;
  height?: number;
  strokeWidth?: number;
  className?: string;
}

/**
 * Shared decorative inline SVG line swatch matching a chart series color and
 * `strokeDasharray` pattern (WCAG 2.2 SC 1.4.1).
 */
export function SeriesLineSwatch({
  color,
  dashPattern,
  width = 20,
  height = 10,
  strokeWidth = 2,
  className = "",
}: SeriesLineSwatchProps) {
  const y = height / 2;
  const dashArray = dashPattern && dashPattern.length > 0 ? dashPattern.join(" ") : undefined;

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-slot="series-line-swatch"
      data-dash={dashArray ?? "solid"}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={`shrink-0 overflow-visible ${className}`}
    >
      <line
        x1={1}
        y1={y}
        x2={width - 1}
        y2={y}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="butt"
        strokeDasharray={dashArray}
      />
    </svg>
  );
}

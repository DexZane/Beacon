export type TrafficUnit = "MB" | "GB";

export const MB_BYTES = 1024 * 1024;
export const GB_BYTES = 1024 * 1024 * 1024;
export const MB_PER_GB = 1024;

/**
 * Formats a non-negative traffic number cleanly without floating-point noise
 * (e.g. `1.00000000001` -> `"1"`, `0.5000` -> `"0.5"`).
 */
export function formatTrafficNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const rounded = Number(value.toFixed(maxDecimals));
  if (!Number.isFinite(rounded) || rounded <= 0) return "0";
  return String(rounded);
}

/**
 * Picks a sensible initial display unit and formatted value for a byte count
 * when opening the edit modal:
 * - `<= 0` uses `defaultUnit` with `"0"`.
 * - `< 1 GB` uses `"MB"` so sub-GB values remain intuitive and exact.
 * - `>= 1 GB` prefers `"GB"` when cleanly representable (up to 2 decimal places)
 *   or when the value is arbitrary live telemetry bytes; preserves `"MB"` if the
 *   stored value is an exact integer MB count not cleanly representable in 2-decimal GB
 *   (e.g. `1500 MB`) so no precision is lost on reload.
 */
export function selectInitialTrafficUnit(
  bytes: number,
  defaultUnit: TrafficUnit = "GB",
): { value: string; unit: TrafficUnit } {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return { value: "0", unit: defaultUnit };
  }

  if (bytes < GB_BYTES) {
    return {
      value: formatTrafficNumber(bytes / MB_BYTES, 2),
      unit: "MB",
    };
  }

  const gb = bytes / GB_BYTES;
  const gbRounded2 = Math.round(gb * 100) / 100;
  const isCleanGb = Math.abs(gb - gbRounded2) < 1e-9;

  if (isCleanGb) {
    return {
      value: formatTrafficNumber(gb, 2),
      unit: "GB",
    };
  }

  // Exact integer MB count that doesn't map cleanly to 2-decimal GB (e.g. 1500 MB)
  if (bytes % MB_BYTES === 0) {
    return {
      value: String(bytes / MB_BYTES),
      unit: "MB",
    };
  }

  return {
    value: formatTrafficNumber(gb, 2),
    unit: "GB",
  };
}

/**
 * Converts a user-entered traffic string when switching between MB and GB.
 * Preserves empty strings and invalid/negative drafts untouched; formats
 * converted numbers cleanly without floating-point noise.
 */
export function convertTrafficValue(
  raw: string,
  fromUnit: TrafficUnit,
  toUnit: TrafficUnit,
): string {
  if (fromUnit === toUnit) return raw;
  const trimmed = raw.trim();
  if (trimmed === "") return "";

  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return raw;
  if (n === 0) return "0";

  if (fromUnit === "MB" && toUnit === "GB") {
    return formatTrafficNumber(n / MB_PER_GB, 4);
  }
  return formatTrafficNumber(n * MB_PER_GB, 2);
}

/**
 * Converts a traffic input string + unit to integer bytes for the backend API.
 * Empty, invalid, or <= 0 inputs resolve to `0` (unlimited / zeroed).
 */
export function trafficValueToBytes(raw: string, unit: TrafficUnit): number {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const multiplier = unit === "GB" ? GB_BYTES : MB_BYTES;
  return Math.round(n * multiplier);
}

/**
 * Parses an optional traffic draft string + unit (e.g. batch edit) to integer bytes.
 * Returns `null` when empty, invalid, or negative so unset drafts are omitted.
 */
export function parseTrafficDraftToBytes(
  raw: string,
  unit: TrafficUnit,
): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  const multiplier = unit === "GB" ? GB_BYTES : MB_BYTES;
  return Math.round(n * multiplier);
}

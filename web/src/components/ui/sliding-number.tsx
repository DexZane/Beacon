import { memo } from "react";

type SlidingNumberProps = {
  value: number;
  padStart?: boolean;
  decimalSeparator?: string;
};

export const SlidingNumber = memo(function SlidingNumber({
  value,
  padStart = false,
  decimalSeparator = ".",
}: SlidingNumberProps) {
  const neg = value < 0;
  const absValue = Math.abs(value);
  const [integerPart, decimalPart] = absValue.toString().split(".");
  const integerValue = parseInt(integerPart, 10);
  const paddedInteger =
    padStart && integerValue < 10 ? `0${integerPart}` : integerPart;

  return (
    <span className="inline-flex items-center tabular-nums">
      {neg ? "-" : ""}
      {paddedInteger}
      {decimalPart ? `${decimalSeparator}${decimalPart}` : ""}
    </span>
  );
});

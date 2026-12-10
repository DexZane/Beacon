import { memo } from "react";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const DigitReel = memo(function DigitReel({ digit }: { digit: number }) {
  const safeDigit = Number.isFinite(digit) ? Math.max(0, Math.min(9, digit)) : 0;

  return (
    <span
      aria-hidden="true"
      className="relative inline-block h-[1em] w-[1ch] overflow-hidden align-top leading-none"
    >
      <span
        className="flex flex-col transition-transform duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
        style={{ transform: `translate3d(0, -${safeDigit * 10}%, 0)` }}
      >
        {DIGITS.map((n) => (
          <span key={n} className="flex h-[1em] items-center justify-center leading-none">
            {n}
          </span>
        ))}
      </span>
    </span>
  );
});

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
  const absValue = Math.abs(value);
  const [integerPart, decimalPart] = absValue.toString().split(".");
  const integerValue = parseInt(integerPart, 10) || 0;
  const paddedInteger =
    padStart && integerValue < 10 ? `0${integerPart}` : integerPart;
  const integerDigits = paddedInteger.split("");

  return (
    <span
      className="inline-flex items-center leading-none tabular-nums"
      aria-label={String(value)}
    >
      {value < 0 && <span>-</span>}
      {integerDigits.map((ch, idx) => (
        <DigitReel
          key={`i-${integerDigits.length - idx}`}
          digit={Number(ch)}
        />
      ))}
      {decimalPart && (
        <>
          <span>{decimalSeparator}</span>
          {decimalPart.split("").map((ch, idx) => (
            <DigitReel key={`d-${idx}`} digit={Number(ch)} />
          ))}
        </>
      )}
    </span>
  );
});

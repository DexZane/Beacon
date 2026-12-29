'use client';
import { memo, useEffect } from 'react';
import {
  MotionValue,
  motion,
  useSpring,
  useTransform,
  useReducedMotion,
} from 'motion/react';

const TRANSITION = {
  type: 'spring' as const,
  stiffness: 280,
  damping: 24,
  mass: 0.3,
};

function Digit({
  value,
  place,
  reduceMotion,
}: {
  value: number;
  place: number;
  reduceMotion: boolean;
}) {
  const valueRoundedToPlace = Math.floor(value / place) % 10;
  const animatedValue = useSpring(valueRoundedToPlace, TRANSITION);

  useEffect(() => {
    if (reduceMotion) {
      animatedValue.jump(valueRoundedToPlace);
    } else {
      animatedValue.set(valueRoundedToPlace);
    }
  }, [animatedValue, valueRoundedToPlace, reduceMotion]);

  return (
    <div className='relative inline-block w-[1ch] overflow-x-visible overflow-y-clip leading-none tabular-nums'>
      <div className='invisible'>0</div>
      {Array.from({ length: 10 }, (_, i) => (
        <Number key={i} mv={animatedValue} number={i} />
      ))}
    </div>
  );
}

function Number({ mv, number }: { mv: MotionValue<number>; number: number }) {
  const y = useTransform(mv, (latest) => {
    const placeValue = latest % 10;
    const offset = (10 + number - placeValue) % 10;
    let memo = offset;

    if (offset > 5) {
      memo -= 10;
    }

    return `${memo * 100}%`;
  });

  return (
    <motion.span
      style={{ y }}
      className='absolute inset-0 flex items-center justify-center'
    >
      {number}
    </motion.span>
  );
}

type SlidingNumberProps = {
  value: number;
  padStart?: boolean;
  decimalSeparator?: string;
  /** Fix the number of decimal digits shown (e.g. 1 → "5.0"). */
  decimalPlaces?: number;
};

export const SlidingNumber = memo(function SlidingNumber({
  value,
  padStart = false,
  decimalSeparator = '.',
  decimalPlaces,
}: SlidingNumberProps) {
  const reduceMotion = Boolean(useReducedMotion());
  const absValue = Math.abs(value);
  const formatted =
    decimalPlaces != null ? absValue.toFixed(decimalPlaces) : absValue.toString();
  const [integerPart, decimalPart] = formatted.split('.');
  const integerValue = parseInt(integerPart, 10);
  const paddedInteger =
    padStart && integerValue < 10 ? `0${integerPart}` : integerPart;
  const integerDigits = paddedInteger.split('');
  const integerPlaces = integerDigits.map((_, i) =>
    Math.pow(10, integerDigits.length - i - 1)
  );

  return (
    <div className='flex items-center'>
      {value < 0 && '-'}
      {integerDigits.map((_, index) => (
        <Digit
          key={`pos-${integerPlaces[index]}`}
          value={integerValue}
          place={integerPlaces[index]}
          reduceMotion={reduceMotion}
        />
      ))}
      {decimalPart && (
        <>
          <span>{decimalSeparator}</span>
          {decimalPart.split('').map((_, index) => (
            <Digit
              key={`decimal-${index}`}
              value={parseInt(decimalPart, 10)}
              place={Math.pow(10, decimalPart.length - index - 1)}
              reduceMotion={reduceMotion}
            />
          ))}
        </>
      )}
    </div>
  );
});

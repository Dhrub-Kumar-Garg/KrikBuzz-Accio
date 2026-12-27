'use client';

import { useEffect, useRef, useState } from 'react';

export interface FlashValueProps {
  value: string | number;
  tone?: 'green' | 'red';
  className?: string;
}

/**
 * Flashes only the individual value span when its primitive value changes.
 * CSS disables the animation automatically under `prefers-reduced-motion: reduce`.
 */
export function FlashValue({ value, tone = 'green', className }: FlashValueProps) {
  const prevRef = useRef<string | number>(value);
  const [flashing, setFlashing] = useState(false);

  useEffect(() => {
    if (Object.is(prevRef.current, value)) {
      return;
    }
    prevRef.current = value;
    setFlashing(true);
    const timer = window.setTimeout(() => {
      setFlashing(false);
    }, 650);
    return () => {
      window.clearTimeout(timer);
    };
  }, [value]);

  return (
    <span
      className={['kb-flash', className].filter(Boolean).join(' ')}
      data-flash={flashing ? 'true' : undefined}
      data-flash-tone={tone}
    >
      {value}
    </span>
  );
}

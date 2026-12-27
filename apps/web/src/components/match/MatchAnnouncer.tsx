'use client';

import { useEffect, useRef, useState } from 'react';
import { buildMatchAnnouncement } from '@/lib/matchAnnouncer';
import { useMatch } from '@/providers/MatchProvider';

/**
 * Single polite live region announcing wickets and completed overs only.
 */
export function MatchAnnouncer() {
  const { balls, cycle } = useMatch();
  const seenMaxSeqRef = useRef<number>(0);
  const lastCycleRef = useRef<number | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');

  useEffect(() => {
    if (lastCycleRef.current !== null && cycle !== null && cycle !== lastCycleRef.current) {
      seenMaxSeqRef.current = 0;
    }
    lastCycleRef.current = cycle;

    const result = buildMatchAnnouncement(seenMaxSeqRef.current, balls);
    seenMaxSeqRef.current = result.nextSeenMaxSeq;
    if (result.text !== null) {
      setAnnouncement(result.text);
    }
  }, [balls, cycle]);

  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {announcement}
    </div>
  );
}

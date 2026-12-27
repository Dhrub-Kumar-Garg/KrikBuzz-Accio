import type { Ball } from '@krikbuzz/shared';

/**
 * Builds a polite screen-reader announcement strictly for wickets and completed overs.
 * Returns null for all other deliveries so fans are never spammed ball by ball.
 */
export function buildMatchAnnouncement(
  prevSeenMaxSeq: number,
  balls: readonly Ball[],
): { text: string | null; nextSeenMaxSeq: number } {
  const maxSeq = balls.reduce((max, b) => Math.max(max, b.seq), prevSeenMaxSeq);
  if (prevSeenMaxSeq <= 0) {
    // Baseline seed on initial page load should stay silent.
    return { text: null, nextSeenMaxSeq: maxSeq };
  }

  const fresh = balls.filter((b) => b.seq > prevSeenMaxSeq).sort((a, b) => a.seq - b.seq);
  if (fresh.length === 0) {
    return { text: null, nextSeenMaxSeq: maxSeq };
  }

  // Announce the latest significant event (wicket or completed over) in this batch.
  const latest = fresh[fresh.length - 1];
  if (!latest) {
    return { text: null, nextSeenMaxSeq: maxSeq };
  }

  const parts: string[] = [];
  if (latest.isWicket) {
    const dismissal = latest.wicketType ? latest.wicketType.replace('_', ' ') : 'out';
    parts.push(
      `Wicket. ${latest.dismissedBatter ?? latest.batter}, ${dismissal}. Score ${String(latest.scoreboard.runs)} for ${String(latest.scoreboard.wickets)} after ${latest.scoreboard.overs} overs.`,
    );
  }
  if (latest.legalBall && latest.ballInOver === 6) {
    const overBalls = balls.filter((b) => b.innings === latest.innings && b.over === latest.over);
    const runsInOver = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
    parts.push(
      `End of over ${String(latest.over)}. ${String(runsInOver)} run${runsInOver === 1 ? '' : 's'} in the over. Score ${String(latest.scoreboard.runs)} for ${String(latest.scoreboard.wickets)}.`,
    );
  }

  return {
    text: parts.length > 0 ? parts.join(' ') : null,
    nextSeenMaxSeq: maxSeq,
  };
}

import type { Ball, PredictionDistributionResponse } from '@krikbuzz/shared';

export const TV_SYNC_DELAY_OPTIONS = [0, 10, 20, 30] as const;
export type TvSyncDelaySeconds = (typeof TV_SYNC_DELAY_OPTIONS)[number];

export interface AwaySummary {
  fromSeq: number;
  toSeq: number;
  firstMissedSeq: number;
  ballCount: number;
  runs: number;
  wickets: number;
  fours: number;
  sixes: number;
  boundaries: number;
}

export function buildAwaySummary(fromSeq: number, balls: readonly Ball[]): AwaySummary | null {
  if (balls.length === 0) {
    return null;
  }
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) {
    return null;
  }

  let runs = 0;
  let wickets = 0;
  let fours = 0;
  let sixes = 0;
  for (const ball of sorted) {
    runs += ball.totalRuns;
    if (ball.isWicket) wickets += 1;
    if (!ball.isWicket && ball.runsOffBat === 4) fours += 1;
    if (!ball.isWicket && ball.runsOffBat === 6) sixes += 1;
  }

  return {
    fromSeq,
    toSeq: last.seq,
    firstMissedSeq: first.seq,
    ballCount: sorted.length,
    runs,
    wickets,
    fours,
    sixes,
    boundaries: fours + sixes,
  };
}

export interface TimestampedEntry<T> {
  atMs: number;
  value: T;
}

export function selectDelayedSnapshot<T>(
  history: readonly TimestampedEntry<T>[],
  delaySeconds: TvSyncDelaySeconds,
  nowMs: number,
  liveValue: T,
): { value: T; isBuffering: boolean } {
  if (delaySeconds === 0 || history.length === 0) {
    return { value: liveValue, isBuffering: false };
  }
  const targetMs = nowMs - delaySeconds * 1000;
  let chosen: TimestampedEntry<T> | null = null;
  for (const entry of history) {
    if (entry.atMs <= targetMs) {
      chosen = entry;
    } else {
      break;
    }
  }
  if (chosen) {
    return { value: chosen.value, isBuffering: false };
  }
  const earliest = history[0];
  return {
    value: earliest ? earliest.value : liveValue,
    isBuffering: true,
  };
}

export interface PairedOverMomentum {
  over: number;
  inn1Runs: number | null;
  inn1Wickets: number;
  inn2Runs: number | null;
  inn2Wickets: number;
}

export function computePairedInningsMomentum(balls: readonly Ball[]): PairedOverMomentum[] {
  const byInningsOver = new Map<string, { runs: number; wickets: number }>();
  let maxOver = 0;

  for (const ball of balls) {
    if (ball.over > maxOver) maxOver = ball.over;
    const key = `${String(ball.innings)}:${String(ball.over)}`;
    const existing = byInningsOver.get(key);
    if (existing) {
      existing.runs += ball.totalRuns;
      if (ball.isWicket) existing.wickets += 1;
    } else {
      byInningsOver.set(key, {
        runs: ball.totalRuns,
        wickets: ball.isWicket ? 1 : 0,
      });
    }
  }

  const rows: PairedOverMomentum[] = [];
  for (let over = 1; over <= maxOver; over += 1) {
    const inn1 = byInningsOver.get(`1:${String(over)}`) ?? null;
    const inn2 = byInningsOver.get(`2:${String(over)}`) ?? null;
    if (!inn1 && !inn2) continue;
    rows.push({
      over,
      inn1Runs: inn1?.runs ?? null,
      inn1Wickets: inn1?.wickets ?? 0,
      inn2Runs: inn2?.runs ?? null,
      inn2Wickets: inn2?.wickets ?? 0,
    });
  }
  return rows;
}

export interface FanCallSplitItem {
  bucket: '0-5' | '6-10' | '11+';
  count: number;
  pct: number;
}

export function computeFanCallSplit(
  distribution: PredictionDistributionResponse | null,
): FanCallSplitItem[] {
  const buckets: readonly ('0-5' | '6-10' | '11+')[] = ['0-5', '6-10', '11+'];
  if (!distribution || distribution.total <= 0) {
    return buckets.map((bucket) => ({ bucket, count: 0, pct: 0 }));
  }
  return buckets.map((bucket) => {
    const count = distribution.counts[bucket];
    return {
      bucket,
      count,
      pct: Math.round((count / distribution.total) * 100),
    };
  });
}

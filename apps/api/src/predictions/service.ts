import type { PoolClient } from 'pg';
import {
  classifyOverBucket,
  type Innings,
  type MatchScorecard,
  type PredictionBucket,
} from '@krikbuzz/shared';

export interface PredictionTarget {
  innings: Innings;
  over: number;
}

export interface OverSettlement {
  matchId: string;
  cycle: number;
  innings: Innings;
  over: number;
  totalRuns: number;
  actualBucket: PredictionBucket | null;
  scoredCount: number;
  voidedCount: number;
}

/**
 * Returns the single next unstarted over allowed for predictions in the current cycle.
 * - During over 1..totalOvers-1 of innings 1 -> (innings 1, next unstarted over).
 * - During the final over of innings 1 (e.g., over 20) -> (innings 2, over 1).
 * - During innings 2 before final over starts -> (innings 2, next unstarted over).
 * - Returns null when the final over of innings 2 has already started.
 */
export function resolveNextPredictableOver(
  scorecard: MatchScorecard,
  totalOvers: number,
  innings1HasBallInOver: (over: number) => boolean,
  innings2HasBallInOver: (over: number) => boolean,
): PredictionTarget | null {
  const innings1 = scorecard.innings[0];
  if (!innings1) {
    return { innings: 1, over: 1 };
  }

  if (!innings1.isComplete) {
    const activeOver = Math.floor(innings1.legalBalls / 6) + 1;
    const isFreshOver = innings1.legalBalls % 6 === 0 && !innings1HasBallInOver(activeOver);
    if (isFreshOver && activeOver <= totalOvers) {
      return { innings: 1, over: activeOver };
    }
    if (activeOver < totalOvers) {
      return { innings: 1, over: activeOver + 1 };
    }
    return { innings: 2, over: 1 };
  }

  const innings2 = scorecard.innings[1];
  if (!innings2) {
    return { innings: 2, over: 1 };
  }

  if (innings2.isComplete) {
    return null;
  }

  const activeOver = Math.floor(innings2.legalBalls / 6) + 1;
  const isFreshOver = innings2.legalBalls % 6 === 0 && !innings2HasBallInOver(activeOver);
  if (isFreshOver && activeOver <= totalOvers) {
    return { innings: 2, over: activeOver };
  }
  if (activeOver < totalOvers) {
    return { innings: 2, over: activeOver + 1 };
  }
  return null;
}

/**
 * Scores all `status = 'open'` predictions for a completed over inside the caller's DB transaction.
 * Total runs = sum of `runs_bat + extras` across ALL balls of that over (legal and illegal).
 * Safe to rerun: only rows currently in status `'open'` are updated.
 */
export async function settleOverPredictions(
  client: PoolClient,
  matchId: string,
  cycle: number,
  innings: Innings,
  over: number,
  nowIso: string,
): Promise<{ totalRuns: number; actualBucket: PredictionBucket; scoredCount: number }> {
  const totalResult = await client.query<{ over_runs: number }>(
    `
    SELECT COALESCE(SUM(runs_bat + extras), 0)::int AS over_runs
    FROM balls
    WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4
    `,
    [matchId, cycle, innings, over],
  );

  const totalRuns = totalResult.rows[0]?.over_runs ?? 0;
  const actualBucket = classifyOverBucket(totalRuns);

  const updateResult = await client.query(
    `
    UPDATE predictions
    SET status = 'scored',
        actual_bucket = $5,
        points = CASE
          WHEN bucket = $5 THEN 10
          WHEN (bucket = '0-5' AND $5 = '6-10')
            OR (bucket = '6-10' AND $5 IN ('0-5', '11+'))
            OR (bucket = '11+' AND $5 = '6-10') THEN 3
          ELSE 0
        END,
        scored_at = $6
    WHERE match_id = $1
      AND cycle = $2
      AND innings = $3
      AND over = $4
      AND status = 'open'
    `,
    [matchId, cycle, innings, over, actualBucket, nowIso],
  );

  return {
    totalRuns,
    actualBucket,
    scoredCount: updateResult.rowCount ?? 0,
  };
}

/**
 * Marks open predictions for an interrupted over and any unplayed later overs as `'void'`.
 * Safe to rerun: only rows currently in status `'open'` are updated.
 */
export async function voidOpenPredictions(
  client: PoolClient,
  matchId: string,
  cycle: number,
  innings: Innings,
  fromOverInclusive: number,
  nowIso: string,
): Promise<number> {
  const result = await client.query(
    `
    UPDATE predictions
    SET status = 'void',
        points = NULL,
        actual_bucket = NULL,
        scored_at = $5
    WHERE match_id = $1
      AND cycle = $2
      AND innings = $3
      AND over >= $4
      AND status = 'open'
    `,
    [matchId, cycle, innings, fromOverInclusive, nowIso],
  );

  return result.rowCount ?? 0;
}

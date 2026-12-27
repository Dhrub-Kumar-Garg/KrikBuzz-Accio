import {
  PREDICTION_BUCKET_ORDER,
  type ExtraType,
  type Innings,
  type PredictionBucket,
  type Scoreboard,
} from './contracts.js';

export interface ScoringDelivery {
  innings: Innings;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType;
  isWicket: boolean;
}

/** Wides and no-balls do not increment the legal delivery count. */
export function isLegalExtra(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

/** Formats legal balls as standard cricket overs notation (e.g. 7 legal balls -> "1.1"). */
export function computeOvers(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new RangeError('legalBalls must be a non-negative integer');
  }
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInCurrentOver = legalBalls % 6;
  return `${String(completedOvers)}.${String(ballsInCurrentOver)}`;
}

/** Computes run rate rounded to 2 decimal places; returns 0 before the first legal ball. */
export function computeRunRate(runs: number, legalBalls: number): number {
  if (runs < 0 || !Number.isFinite(runs)) {
    throw new RangeError('runs must be a non-negative finite number');
  }
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new RangeError('legalBalls must be a non-negative integer');
  }
  if (legalBalls === 0) {
    return 0;
  }
  const rate = runs / (legalBalls / 6);
  return Math.round(rate * 100) / 100;
}

/** Maps total runs conceded in an over to its BRIEF.md prediction bucket. */
export function classifyOverBucket(overRuns: number): PredictionBucket {
  if (!Number.isInteger(overRuns) || overRuns < 0) {
    throw new RangeError('overRuns must be a non-negative integer');
  }
  if (overRuns <= 5) {
    return '0-5';
  }
  if (overRuns <= 10) {
    return '6-10';
  }
  return '11+';
}

/**
 * BRIEF.md M4 scoring:
 * - 10 points for the exact bucket
 * - 3 points for the adjacent bucket
 * - 0 points otherwise
 */
export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): 0 | 3 | 10 {
  const predictedIndex = PREDICTION_BUCKET_ORDER.indexOf(predicted);
  const actualIndex = PREDICTION_BUCKET_ORDER.indexOf(actual);
  const distance = Math.abs(predictedIndex - actualIndex);
  if (distance === 0) {
    return 10;
  }
  if (distance === 1) {
    return 3;
  }
  return 0;
}

/** Computes an authoritative scoreboard snapshot for the given innings deliveries. */
export function computeScoreboard(
  deliveries: readonly ScoringDelivery[],
  innings: Innings,
  target: number | null = null,
): Scoreboard {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const delivery of deliveries) {
    if (delivery.innings !== innings) {
      continue;
    }
    runs += delivery.runsOffBat + delivery.extras;
    if (delivery.isWicket) {
      wickets += 1;
    }
    if (isLegalExtra(delivery.extraType)) {
      legalBalls += 1;
    }
  }

  return {
    innings,
    runs,
    wickets: Math.min(wickets, 10),
    legalBalls,
    overs: computeOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    target,
  };
}

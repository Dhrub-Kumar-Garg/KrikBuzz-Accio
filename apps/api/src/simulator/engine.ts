import type { Pool, PoolClient } from 'pg';
import {
  computeMatchScorecard,
  matchRosterSchema,
  type Innings,
  type MatchRoster,
  type MatchScorecard,
  type ScorecardBall,
  type ScorecardWicketType,
  type Scoreboard,
  type TeamRoster,
} from '@krikbuzz/shared';
import {
  settleOverPredictions,
  voidOpenPredictions,
  type OverSettlement,
} from '../predictions/service.js';

export type RandomFn = () => number;

export interface WeightedOutcome {
  runsBat: number;
  wicketType: ScorecardWicketType | null;
}

interface OutcomeWeight {
  weight: number;
  runsBat: number;
  wicketType: ScorecardWicketType | null;
}

const LEGAL_OUTCOME_WEIGHTS: readonly OutcomeWeight[] = [
  { weight: 30, runsBat: 0, wicketType: null },
  { weight: 35, runsBat: 1, wicketType: null },
  { weight: 10, runsBat: 2, wicketType: null },
  { weight: 2, runsBat: 3, wicketType: null },
  { weight: 11, runsBat: 4, wicketType: null },
  { weight: 6, runsBat: 6, wicketType: null },
  { weight: 3, runsBat: 0, wicketType: 'caught' },
  { weight: 1.5, runsBat: 0, wicketType: 'bowled' },
  { weight: 0.7, runsBat: 0, wicketType: 'lbw' },
  { weight: 0.5, runsBat: 0, wicketType: 'run_out' },
  { weight: 0.3, runsBat: 0, wicketType: 'stumped' },
];

const TOTAL_OUTCOME_WEIGHT = LEGAL_OUTCOME_WEIGHTS.reduce((sum, entry) => sum + entry.weight, 0);

export function generateWeightedLegalOutcome(rng: RandomFn = Math.random): WeightedOutcome {
  const sample = Math.min(Math.max(rng(), 0), 0.999999999) * TOTAL_OUTCOME_WEIGHT;
  let cumulative = 0;
  for (const entry of LEGAL_OUTCOME_WEIGHTS) {
    cumulative += entry.weight;
    if (sample < cumulative) {
      return { runsBat: entry.runsBat, wicketType: entry.wicketType };
    }
  }
  return { runsBat: 0, wicketType: null };
}

export class MatchNotFoundError extends Error {
  constructor(matchId: string) {
    super(`Match "${matchId}" not found`);
    this.name = 'MatchNotFoundError';
  }
}

export interface PersistedBall extends ScorecardBall {
  matchId: string;
  cycle: number;
  isWicket: boolean;
  totalRuns: number;
  commentary: string | null;
  commentarySource: 'ai' | 'template' | null;
  serverTs: string;
  scoreboard: Scoreboard;
}

export type AdvanceBallResult =
  | { skipped: true; reason: 'too_recent' }
  | {
      skipped: false;
      ball: PersistedBall;
      inningsCompleted: boolean;
      matchCompleted: boolean;
      nextCycle: number;
      overSettlement: OverSettlement | null;
      roster: MatchRoster;
      scorecard: MatchScorecard;
    };

export interface AdvanceOneBallOptions {
  minGapMs?: number;
  now?: () => Date;
  rng?: RandomFn;
}

interface MatchLockRow {
  id: string;
  team_a: string;
  team_b: string;
  total_overs: number;
  current_cycle: number;
  last_seq: number;
  roster_json: unknown;
}

interface BallHistoryRow {
  seq: number;
  innings: Innings;
  over: number;
  ball: number;
  is_legal: boolean;
  batting_team: string;
  bowling_team: string;
  batter: string;
  non_striker: string;
  bowler: string;
  runs_bat: number;
  extras: number;
  extra_type: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  wicket_type: ScorecardWicketType | null;
  player_out: string | null;
}

interface LastBallTimestampRow {
  server_ts: Date;
}

function selectNextBatter(
  battingRoster: TeamRoster,
  existingBatterNames: ReadonlySet<string>,
  fallback: string,
): string {
  for (const player of battingRoster.players) {
    if (!existingBatterNames.has(player.name)) {
      return player.name;
    }
  }
  return fallback;
}

function selectNextBowler(
  bowlingRoster: TeamRoster,
  overNumber: number,
  previousOverBowler: string | null,
  bowlerLegalBalls: ReadonlyMap<string, number>,
  maxBowlerOvers: number,
): string {
  const maxLegalBalls = maxBowlerOvers * 6;
  const bowlers = bowlingRoster.players.filter((player) => player.isBowler);
  const eligible = bowlers.filter(
    (player) =>
      player.name !== previousOverBowler &&
      (bowlerLegalBalls.get(player.name) ?? 0) < maxLegalBalls,
  );
  const pool = eligible.length > 0 ? eligible : bowlers;
  const chosen = pool[(overNumber - 1) % pool.length];
  if (!chosen) {
    throw new Error(
      `No eligible bowler found for "${bowlingRoster.name}" in over ${String(overNumber)}`,
    );
  }
  return chosen.name;
}

function resolveTeamPair(
  roster: MatchRoster,
  innings: Innings,
): { battingTeam: TeamRoster; bowlingTeam: TeamRoster } {
  return innings === 1
    ? { battingTeam: roster.teamA, bowlingTeam: roster.teamB }
    : { battingTeam: roster.teamB, bowlingTeam: roster.teamA };
}

function computeNextDeliveryState(
  roster: MatchRoster,
  cycleBalls: readonly ScorecardBall[],
  scorecard: MatchScorecard,
  rng: RandomFn,
): {
  innings: Innings;
  over: number;
  ball: number;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
} {
  const innings1 = scorecard.innings[0];
  if (!innings1) {
    throw new Error('Scorecard missing innings 1');
  }

  const innings: Innings = innings1.isComplete ? 2 : 1;
  const activeScorecard = innings === 1 ? innings1 : scorecard.innings[1];
  const { battingTeam: battingRoster, bowlingTeam: bowlingRoster } = resolveTeamPair(
    roster,
    innings,
  );

  if (!activeScorecard || (activeScorecard.legalBalls === 0 && !activeScorecard.currentBowler)) {
    const opener1 = battingRoster.players[0];
    const opener2 = battingRoster.players[1];
    if (!opener1 || !opener2) {
      throw new Error(`Batting roster "${battingRoster.name}" must contain at least 2 players`);
    }
    const bowler = selectNextBowler(bowlingRoster, 1, null, new Map(), 4);
    return {
      innings,
      over: 1,
      ball: 1,
      battingTeam: battingRoster.name,
      bowlingTeam: bowlingRoster.name,
      batter: opener1.name,
      nonStriker: opener2.name,
      bowler,
    };
  }

  const over = Math.floor(activeScorecard.legalBalls / 6) + 1;
  const ball = (activeScorecard.legalBalls % 6) + 1;
  const isNewOver = activeScorecard.legalBalls % 6 === 0;

  let previousOverBowler: string | null = null;
  for (let i = cycleBalls.length - 1; i >= 0; i -= 1) {
    const candidate = cycleBalls[i];
    if (candidate?.innings === innings) {
      previousOverBowler = candidate.bowler;
      break;
    }
  }

  const bowlerLegalBalls = new Map<string, number>(
    activeScorecard.bowlers.map((entry) => [entry.name, entry.legalBalls]),
  );
  const bowler = isNewOver
    ? selectNextBowler(bowlingRoster, over, previousOverBowler, bowlerLegalBalls, 4)
    : (activeScorecard.currentBowler ??
      selectNextBowler(bowlingRoster, over, null, bowlerLegalBalls, 4));

  const seenBatters = new Set(activeScorecard.batters.map((entry) => entry.name));
  const fallbackBatter = battingRoster.players[Math.min(10, Math.floor(rng() * 11))]?.name;
  const fallbackName = fallbackBatter ?? battingRoster.players[0]?.name ?? 'Batter';

  let batter = activeScorecard.currentStriker;
  let nonStriker = activeScorecard.currentNonStriker;

  if (!batter) {
    batter = selectNextBatter(battingRoster, seenBatters, fallbackName);
    seenBatters.add(batter);
  }
  nonStriker ??= selectNextBatter(battingRoster, seenBatters, fallbackName);

  return {
    innings,
    over,
    ball,
    battingTeam: battingRoster.name,
    bowlingTeam: bowlingRoster.name,
    batter,
    nonStriker,
    bowler,
  };
}

/**
 * Advances a match by exactly one legal delivery inside a single database transaction.
 * Locks the match row `FOR UPDATE`, derives state from the current cycle's balls,
 * inserts `seq = last_seq + 1` (never resetting), and rolls `current_cycle` forward
 * immediately after a match completes.
 */
export async function advanceOneBallWithClient(
  client: PoolClient,
  matchId: string,
  options: AdvanceOneBallOptions = {},
): Promise<AdvanceBallResult> {
  const nowFn = options.now ?? (() => new Date());
  const rng = options.rng ?? Math.random;

  await client.query('BEGIN');
  try {
    const matchResult = await client.query<MatchLockRow>(
      `
      SELECT id, team_a, team_b, total_overs, current_cycle, last_seq, roster_json
      FROM matches
      WHERE id = $1
      FOR UPDATE
      `,
      [matchId],
    );

    const match = matchResult.rows[0];
    if (!match) {
      throw new MatchNotFoundError(matchId);
    }

    const now = nowFn();
    if (options.minGapMs !== undefined && options.minGapMs > 0 && match.last_seq > 0) {
      const lastTsResult = await client.query<LastBallTimestampRow>(
        `
        SELECT server_ts
        FROM balls
        WHERE match_id = $1 AND seq = $2
        LIMIT 1
        `,
        [matchId, match.last_seq],
      );
      const lastTs = lastTsResult.rows[0]?.server_ts;
      if (lastTs && now.getTime() - lastTs.getTime() < options.minGapMs) {
        await client.query('COMMIT');
        return { skipped: true, reason: 'too_recent' };
      }
    }

    const roster = matchRosterSchema.parse(match.roster_json);

    let activeCycle = match.current_cycle;
    const historyResult = await client.query<BallHistoryRow>(
      `
      SELECT
        seq, innings, over, ball, is_legal,
        batting_team, bowling_team, batter, non_striker, bowler,
        runs_bat, extras, extra_type, wicket_type, player_out
      FROM balls
      WHERE match_id = $1 AND cycle = $2
      ORDER BY seq ASC
      `,
      [matchId, activeCycle],
    );

    let cycleBalls: ScorecardBall[] = historyResult.rows.map((row) => ({
      seq: row.seq,
      innings: row.innings,
      over: row.over,
      ball: row.ball,
      isLegal: row.is_legal,
      battingTeam: row.batting_team,
      bowlingTeam: row.bowling_team,
      batter: row.batter,
      nonStriker: row.non_striker,
      bowler: row.bowler,
      runsBat: row.runs_bat,
      extras: row.extras,
      extraType: row.extra_type,
      wicketType: row.wicket_type,
      playerOut: row.player_out,
    }));

    let preScorecard = computeMatchScorecard(roster, cycleBalls, { maxOvers: match.total_overs });
    if (preScorecard.result !== null) {
      activeCycle += 1;
      cycleBalls = [];
      preScorecard = computeMatchScorecard(roster, cycleBalls, { maxOvers: match.total_overs });
    }

    const nextState = computeNextDeliveryState(roster, cycleBalls, preScorecard, rng);
    const outcome = generateWeightedLegalOutcome(rng);

    const playerOut =
      outcome.wicketType === null
        ? null
        : outcome.wicketType === 'run_out' && rng() >= 0.5
          ? nextState.nonStriker
          : nextState.batter;

    const seq = match.last_seq + 1;
    const newBall: ScorecardBall = {
      seq,
      innings: nextState.innings,
      over: nextState.over,
      ball: nextState.ball,
      isLegal: true,
      battingTeam: nextState.battingTeam,
      bowlingTeam: nextState.bowlingTeam,
      batter: nextState.batter,
      nonStriker: nextState.nonStriker,
      bowler: nextState.bowler,
      runsBat: outcome.runsBat,
      extras: 0,
      extraType: null,
      wicketType: outcome.wicketType,
      playerOut,
    };

    const postScorecard = computeMatchScorecard(roster, [...cycleBalls, newBall], {
      maxOvers: match.total_overs,
    });

    const postInnings = postScorecard.innings[nextState.innings - 1];
    if (!postInnings) {
      throw new Error(`Post-ball scorecard missing innings ${String(nextState.innings)}`);
    }

    const matchCompleted = postScorecard.result !== null;
    const inningsCompleted = postInnings.isComplete;

    await client.query(
      `
      INSERT INTO balls (
        match_id, seq, cycle, innings, over, ball, is_legal,
        batting_team, bowling_team, batter, non_striker, bowler,
        runs_bat, extras, extra_type, total_runs, is_wicket,
        wicket_type, player_out, commentary, commentary_source,
        scoreboard_runs, scoreboard_wickets, scoreboard_legal_balls,
        scoreboard_overs, scoreboard_run_rate, scoreboard_target,
        server_ts, created_at
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, NULL, NULL,
        $20, $21, $22,
        $23, $24, $25,
        $26, $26
      )
      `,
      [
        matchId,
        newBall.seq,
        activeCycle,
        newBall.innings,
        newBall.over,
        newBall.ball,
        newBall.isLegal,
        newBall.battingTeam,
        newBall.bowlingTeam,
        newBall.batter,
        newBall.nonStriker,
        newBall.bowler,
        newBall.runsBat,
        newBall.extras,
        newBall.extraType,
        newBall.runsBat + newBall.extras,
        newBall.wicketType !== null,
        newBall.wicketType,
        newBall.playerOut,
        postScorecard.scoreboard.runs,
        postScorecard.scoreboard.wickets,
        postScorecard.scoreboard.legalBalls,
        postScorecard.scoreboard.overs,
        postScorecard.scoreboard.runRate,
        postScorecard.scoreboard.target,
        now.toISOString(),
      ],
    );

    const nextCycle = matchCompleted ? activeCycle + 1 : activeCycle;
    const nextInnings: Innings = matchCompleted
      ? 1
      : inningsCompleted && nextState.innings === 1
        ? 2
        : nextState.innings;
    const nextOver =
      matchCompleted || (inningsCompleted && nextState.innings === 1)
        ? 1
        : Math.min(match.total_overs, Math.floor(postInnings.legalBalls / 6) + 1);
    const nextTarget = matchCompleted
      ? null
      : inningsCompleted && nextState.innings === 1
        ? postInnings.runs + 1
        : postScorecard.scoreboard.target;

    await client.query(
      `
      UPDATE matches
      SET last_seq = $1,
          current_cycle = $2,
          current_innings = $3,
          current_over = $4,
          target = $5,
          status = 'live'
      WHERE id = $6
      `,
      [seq, nextCycle, nextInnings, nextOver, nextTarget, matchId],
    );

    const nowIso = now.toISOString();
    const overJustCompleted = newBall.isLegal && postInnings.legalBalls % 6 === 0;
    let overSettlement: OverSettlement | null = null;

    if (overJustCompleted) {
      const scored = await settleOverPredictions(
        client,
        matchId,
        activeCycle,
        newBall.innings,
        newBall.over,
        nowIso,
      );
      let voidedCount = 0;
      if (inningsCompleted) {
        voidedCount += await voidOpenPredictions(
          client,
          matchId,
          activeCycle,
          newBall.innings,
          newBall.over + 1,
          nowIso,
        );
      }
      if (matchCompleted) {
        // Safety sweep: completed cycles must not retain any open prediction rows.
        voidedCount += await voidOpenPredictions(client, matchId, activeCycle, 1, 1, nowIso);
      }
      overSettlement = {
        matchId,
        cycle: activeCycle,
        innings: newBall.innings,
        over: newBall.over,
        totalRuns: scored.totalRuns,
        actualBucket: scored.actualBucket,
        scoredCount: scored.scoredCount,
        voidedCount,
      };
    } else if (inningsCompleted) {
      let voidedCount = await voidOpenPredictions(
        client,
        matchId,
        activeCycle,
        newBall.innings,
        newBall.over,
        nowIso,
      );
      if (matchCompleted) {
        voidedCount += await voidOpenPredictions(client, matchId, activeCycle, 1, 1, nowIso);
      }
      overSettlement = {
        matchId,
        cycle: activeCycle,
        innings: newBall.innings,
        over: newBall.over,
        totalRuns: 0,
        actualBucket: null,
        scoredCount: 0,
        voidedCount,
      };
    }

    await client.query('COMMIT');

    return {
      skipped: false,
      ball: {
        ...newBall,
        matchId,
        cycle: activeCycle,
        isWicket: newBall.wicketType !== null,
        totalRuns: newBall.runsBat + newBall.extras,
        commentary: null,
        commentarySource: null,
        serverTs: nowIso,
        scoreboard: postScorecard.scoreboard,
      },
      inningsCompleted,
      matchCompleted,
      nextCycle,
      overSettlement,
      roster,
      scorecard: postScorecard,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function advanceOneBall(
  pool: Pool,
  matchId: string,
  options: AdvanceOneBallOptions = {},
): Promise<AdvanceBallResult> {
  const client = await pool.connect();
  try {
    return await advanceOneBallWithClient(client, matchId, options);
  } finally {
    client.release();
  }
}

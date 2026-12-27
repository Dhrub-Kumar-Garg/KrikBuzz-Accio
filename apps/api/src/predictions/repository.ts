import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  computeMatchScorecard,
  matchRosterSchema,
  type CreatePredictionRequest,
  type Innings,
  type LeaderboardEntry,
  type Prediction,
  type PredictionBucket,
  type PredictionDistributionResponse,
  type PredictionStatus,
  type ScorecardBall,
  type ScorecardWicketType,
} from '@krikbuzz/shared';
import { MatchNotFoundError } from '../simulator/engine.js';
import { resolveNextPredictableOver } from './service.js';

export class PredictionLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PredictionLockedError';
  }
}

export class DuplicatePredictionError extends Error {
  constructor() {
    super('You have already submitted a prediction for this over');
    this.name = 'DuplicatePredictionError';
  }
}

export class DistributionLockedError extends Error {
  constructor() {
    super('Prediction distribution is available only after the over locks');
    this.name = 'DistributionLockedError';
  }
}

export interface PredictionRepository {
  createPrediction(
    matchId: string,
    userId: string,
    input: CreatePredictionRequest,
  ): Promise<Prediction>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[] | null>;
  getUserPredictions(matchId: string, userId: string): Promise<Prediction[] | null>;
  getDistribution(
    matchId: string,
    innings?: Innings,
    over?: number,
  ): Promise<PredictionDistributionResponse | null>;
}

interface MatchLockRow {
  id: string;
  total_overs: number;
  current_cycle: number;
  current_innings: Innings;
  current_over: number;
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

interface PredictionRow {
  id: string;
  match_id: string;
  user_id: string;
  cycle: number;
  innings: Innings;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points: number | null;
  actual_bucket: PredictionBucket | null;
  created_at: Date;
  scored_at: Date | null;
}

interface LeaderboardRow {
  user_id: string;
  name: string;
  points: number;
  exact_hits: number;
  adjacent_hits: number;
  total_predictions: number;
}

interface PgErrorShape {
  code?: string;
}

function isPgUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as PgErrorShape).code === '23505';
}

function mapPredictionRow(row: PredictionRow): Prediction {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over,
    bucket: row.bucket,
    status: row.status,
    points: row.points,
    actualBucket: row.actual_bucket,
    createdAt: row.created_at.toISOString(),
    scoredAt: row.scored_at ? row.scored_at.toISOString() : null,
  };
}

function mapBallRow(row: BallHistoryRow): ScorecardBall {
  return {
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
  };
}

export class PostgresPredictionRepository implements PredictionRepository {
  constructor(private readonly pool: Pool) {}

  async createPrediction(
    matchId: string,
    userId: string,
    input: CreatePredictionRequest,
  ): Promise<Prediction> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Acquire the exact same match row lock as advanceOneBall to eliminate ball-1 races.
      const matchResult = await client.query<MatchLockRow>(
        `
        SELECT id, total_overs, current_cycle, current_innings, current_over, roster_json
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

      const roster = matchRosterSchema.parse(match.roster_json);
      const ballsResult = await client.query<BallHistoryRow>(
        `
        SELECT
          seq, innings, over, ball, is_legal,
          batting_team, bowling_team, batter, non_striker, bowler,
          runs_bat, extras, extra_type, wicket_type, player_out
        FROM balls
        WHERE match_id = $1 AND cycle = $2
        ORDER BY seq ASC
        `,
        [matchId, match.current_cycle],
      );

      const cycleBalls = ballsResult.rows.map(mapBallRow);
      const scorecard = computeMatchScorecard(roster, cycleBalls, { maxOvers: match.total_overs });

      const hasBallInOver = (innings: Innings, over: number): boolean =>
        cycleBalls.some((b) => b.innings === innings && b.over === over);

      // Explicitly reject if any delivery (including a wide or no-ball) already exists for the target over.
      if (hasBallInOver(input.innings, input.over)) {
        throw new PredictionLockedError('Over has already started and is locked for predictions');
      }

      const allowed = resolveNextPredictableOver(
        scorecard,
        match.total_overs,
        (over) => hasBallInOver(1, over),
        (over) => hasBallInOver(2, over),
      );

      if (allowed?.innings !== input.innings || allowed.over !== input.over) {
        const expected = allowed
          ? `innings ${String(allowed.innings)} over ${String(allowed.over)}`
          : 'no unstarted over remaining';
        throw new PredictionLockedError(`Only the next unstarted over is open (${expected})`);
      }

      const insertResult = await client.query<PredictionRow>(
        `
        INSERT INTO predictions (
          id, user_id, match_id, cycle, innings, over, bucket, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
        RETURNING
          id, match_id, user_id, cycle, innings, over, bucket,
          status, points, actual_bucket, created_at, scored_at
        `,
        [
          crypto.randomUUID(),
          userId,
          matchId,
          match.current_cycle,
          input.innings,
          input.over,
          input.bucket,
        ],
      );

      const row = insertResult.rows[0];
      if (!row) {
        throw new Error('Failed to create prediction');
      }

      await client.query('COMMIT');
      return mapPredictionRow(row);
    } catch (error) {
      await client.query('ROLLBACK');
      if (isPgUniqueViolation(error)) {
        throw new DuplicatePredictionError();
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[] | null> {
    const exists = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    if (exists.rowCount === 0) {
      return null;
    }

    const result = await this.pool.query<LeaderboardRow>(
      `
      SELECT
        u.id AS user_id,
        u.name,
        COALESCE(SUM(p.points), 0)::int AS points,
        COUNT(*) FILTER (WHERE p.points = 10)::int AS exact_hits,
        COUNT(*) FILTER (WHERE p.points = 3)::int AS adjacent_hits,
        COUNT(*)::int AS total_predictions
      FROM predictions p
      JOIN users u ON u.id = p.user_id
      WHERE p.match_id = $1 AND p.status = 'scored'
      GROUP BY u.id, u.name
      ORDER BY
        points DESC,
        exact_hits DESC,
        total_predictions ASC,
        u.name ASC,
        u.id ASC
      `,
      [matchId],
    );

    return result.rows.map((row, index) => ({
      rank: index + 1,
      userId: row.user_id,
      name: row.name,
      points: row.points,
      exactHits: row.exact_hits,
      adjacentHits: row.adjacent_hits,
      totalPredictions: row.total_predictions,
    }));
  }

  async getUserPredictions(matchId: string, userId: string): Promise<Prediction[] | null> {
    const exists = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    if (exists.rowCount === 0) {
      return null;
    }

    const result = await this.pool.query<PredictionRow>(
      `
      SELECT
        id, match_id, user_id, cycle, innings, over, bucket,
        status, points, actual_bucket, created_at, scored_at
      FROM predictions
      WHERE match_id = $1 AND user_id = $2
      ORDER BY cycle DESC, innings DESC, over DESC
      `,
      [matchId, userId],
    );

    return result.rows.map(mapPredictionRow);
  }

  async getDistribution(
    matchId: string,
    innings?: Innings,
    over?: number,
  ): Promise<PredictionDistributionResponse | null> {
    const matchResult = await this.pool.query<{
      current_cycle: number;
      current_innings: Innings;
      current_over: number;
    }>('SELECT current_cycle, current_innings, current_over FROM matches WHERE id = $1 LIMIT 1', [
      matchId,
    ]);
    const match = matchResult.rows[0];
    if (!match) {
      return null;
    }

    const targetInnings: Innings = innings ?? match.current_innings;
    const targetOver = over ?? match.current_over;

    const lockedResult = await this.pool.query(
      `
      SELECT 1
      FROM balls
      WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4
      LIMIT 1
      `,
      [matchId, match.current_cycle, targetInnings, targetOver],
    );

    if (lockedResult.rowCount === 0) {
      throw new DistributionLockedError();
    }

    const countsResult = await this.pool.query<{ bucket: PredictionBucket; cnt: number }>(
      `
      SELECT bucket, COUNT(*)::int AS cnt
      FROM predictions
      WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4
      GROUP BY bucket
      `,
      [matchId, match.current_cycle, targetInnings, targetOver],
    );

    const counts = {
      '0-5': 0,
      '6-10': 0,
      '11+': 0,
    };
    let total = 0;
    for (const row of countsResult.rows) {
      counts[row.bucket] = row.cnt;
      total += row.cnt;
    }

    return {
      cycle: match.current_cycle,
      innings: targetInnings,
      over: targetOver,
      total,
      counts,
    };
  }
}

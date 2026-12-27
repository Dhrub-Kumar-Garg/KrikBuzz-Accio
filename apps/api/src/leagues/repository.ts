import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { LeaderboardEntry } from '@krikbuzz/shared';

export interface LeagueSummary {
  id: string;
  matchId: string;
  name: string;
  code: string;
  memberCount: number;
  createdBy: string;
  createdAt: string;
}

export interface LeagueLeaderboardResult {
  league: LeagueSummary;
  leaderboard: LeaderboardEntry[];
}

export type LeagueLeaderboardOutcome =
  | { status: 'ok'; data: LeagueLeaderboardResult }
  | { status: 'not_found' }
  | { status: 'forbidden' };

export interface LeagueRepository {
  listUserLeagues(matchId: string, userId: string): Promise<LeagueSummary[] | null>;
  createLeague(matchId: string, userId: string, name: string): Promise<LeagueSummary | null>;
  joinLeagueByCode(matchId: string, userId: string, code: string): Promise<LeagueSummary | null>;
  getLeagueLeaderboard(
    matchId: string,
    leagueId: string,
    userId: string,
  ): Promise<LeagueLeaderboardOutcome>;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LEAGUE_CODE_LENGTH = 6;
const MAX_CODE_ATTEMPTS = 6;

export function generateLeagueCode(length: number = LEAGUE_CODE_LENGTH): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (const byte of bytes) {
    out += CODE_ALPHABET[byte % CODE_ALPHABET.length] ?? 'A';
  }
  return out;
}

interface LeagueRow {
  id: string;
  match_id: string;
  name: string;
  code: string;
  member_count: number;
  created_by: string;
  created_at: Date;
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

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as PgErrorShape).code === '23505';
}

function mapLeagueRow(row: LeagueRow): LeagueSummary {
  return {
    id: row.id,
    matchId: row.match_id,
    name: row.name,
    code: row.code,
    memberCount: row.member_count,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresLeagueRepository implements LeagueRepository {
  constructor(private readonly pool: Pool) {}

  async listUserLeagues(matchId: string, userId: string): Promise<LeagueSummary[] | null> {
    const exists = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    if (exists.rowCount === 0) {
      return null;
    }

    const result = await this.pool.query<LeagueRow>(
      `
      SELECT
        l.id,
        l.match_id,
        l.name,
        l.code,
        l.created_by,
        l.created_at,
        (SELECT COUNT(*)::int FROM league_members lm2 WHERE lm2.league_id = l.id) AS member_count
      FROM leagues l
      JOIN league_members lm ON lm.league_id = l.id AND lm.user_id = $2
      WHERE l.match_id = $1
      ORDER BY l.created_at DESC, l.id ASC
      `,
      [matchId, userId],
    );

    return result.rows.map(mapLeagueRow);
  }

  async createLeague(matchId: string, userId: string, name: string): Promise<LeagueSummary | null> {
    const exists = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    if (exists.rowCount === 0) {
      return null;
    }

    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const id = crypto.randomUUID();
      const code = generateLeagueCode();
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const inserted = await client.query<{ created_at: Date }>(
          `
          INSERT INTO leagues (id, match_id, name, code, created_by)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING created_at
          `,
          [id, matchId, name, code, userId],
        );
        await client.query(
          `
          INSERT INTO league_members (league_id, user_id)
          VALUES ($1, $2)
          `,
          [id, userId],
        );
        await client.query('COMMIT');
        const row = inserted.rows[0];
        if (!row) {
          throw new Error('Failed to create league');
        }
        return {
          id,
          matchId,
          name,
          code,
          memberCount: 1,
          createdBy: userId,
          createdAt: row.created_at.toISOString(),
        };
      } catch (error) {
        await client.query('ROLLBACK');
        if (isUniqueViolation(error) && attempt < MAX_CODE_ATTEMPTS - 1) {
          continue;
        }
        throw error;
      } finally {
        client.release();
      }
    }

    throw new Error('Could not generate a unique league code');
  }

  async joinLeagueByCode(
    matchId: string,
    userId: string,
    code: string,
  ): Promise<LeagueSummary | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query<{ id: string }>(
        `
        SELECT id
        FROM leagues
        WHERE match_id = $1 AND code = $2
        LIMIT 1
        `,
        [matchId, code],
      );
      const league = found.rows[0];
      if (!league) {
        await client.query('ROLLBACK');
        return null;
      }

      await client.query(
        `
        INSERT INTO league_members (league_id, user_id)
        VALUES ($1, $2)
        ON CONFLICT (league_id, user_id) DO NOTHING
        `,
        [league.id, userId],
      );

      const summary = await client.query<LeagueRow>(
        `
        SELECT
          l.id,
          l.match_id,
          l.name,
          l.code,
          l.created_by,
          l.created_at,
          (SELECT COUNT(*)::int FROM league_members lm WHERE lm.league_id = l.id) AS member_count
        FROM leagues l
        WHERE l.id = $1
        `,
        [league.id],
      );
      await client.query('COMMIT');
      const row = summary.rows[0];
      return row ? mapLeagueRow(row) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getLeagueLeaderboard(
    matchId: string,
    leagueId: string,
    userId: string,
  ): Promise<LeagueLeaderboardOutcome> {
    const leagueRes = await this.pool.query<LeagueRow>(
      `
      SELECT
        l.id,
        l.match_id,
        l.name,
        l.code,
        l.created_by,
        l.created_at,
        (SELECT COUNT(*)::int FROM league_members lm WHERE lm.league_id = l.id) AS member_count
      FROM leagues l
      WHERE l.id = $1 AND l.match_id = $2
      LIMIT 1
      `,
      [leagueId, matchId],
    );
    const leagueRow = leagueRes.rows[0];
    if (!leagueRow) {
      return { status: 'not_found' };
    }

    const memberCheck = await this.pool.query(
      'SELECT 1 FROM league_members WHERE league_id = $1 AND user_id = $2 LIMIT 1',
      [leagueId, userId],
    );
    if (memberCheck.rowCount === 0) {
      return { status: 'forbidden' };
    }

    const standingsRes = await this.pool.query<LeaderboardRow>(
      `
      SELECT
        u.id AS user_id,
        u.name,
        COALESCE(SUM(p.points), 0)::int AS points,
        COUNT(p.id) FILTER (WHERE p.points = 10)::int AS exact_hits,
        COUNT(p.id) FILTER (WHERE p.points = 3)::int AS adjacent_hits,
        COUNT(p.id)::int AS total_predictions
      FROM league_members lm
      JOIN users u ON u.id = lm.user_id
      LEFT JOIN predictions p
        ON p.user_id = lm.user_id
       AND p.match_id = $2
       AND p.status = 'scored'
      WHERE lm.league_id = $1
      GROUP BY u.id, u.name
      ORDER BY
        points DESC,
        exact_hits DESC,
        total_predictions ASC,
        u.name ASC,
        u.id ASC
      `,
      [leagueId, matchId],
    );

    const leaderboard: LeaderboardEntry[] = standingsRes.rows.map((row, index) => ({
      rank: index + 1,
      userId: row.user_id,
      name: row.name,
      points: row.points,
      exactHits: row.exact_hits,
      adjacentHits: row.adjacent_hits,
      totalPredictions: row.total_predictions,
    }));

    return {
      status: 'ok',
      data: {
        league: mapLeagueRow(leagueRow),
        leaderboard,
      },
    };
  }
}

import type { Pool } from 'pg';
import {
  computeMatchScorecard,
  matchRosterSchema,
  type Ball,
  type Innings,
  type MatchRoster,
  type MatchScorecard,
  type MatchStatus,
  type MatchSummary,
  type ScorecardBall,
  type ScorecardWicketType,
} from '@krikbuzz/shared';

export interface MatchSnapshot {
  match: MatchSummary;
  roster: MatchRoster;
  scorecard: MatchScorecard;
}

export interface MatchRepository {
  listMatches(): Promise<MatchSummary[]>;
  getMatchById(matchId: string): Promise<MatchSummary | null>;
  getMatchSnapshot(matchId: string): Promise<MatchSnapshot | null>;
  getBallsSince(matchId: string, sinceSeq: number, limit?: number): Promise<Ball[]>;
  getLatestSeq(matchId: string): Promise<number | null>;
}

interface MatchWithScoreboardRow {
  id: string;
  name: string;
  team_a: string;
  team_b: string;
  status: MatchStatus;
  total_overs: number;
  current_cycle: number;
  current_innings: Innings;
  current_over: number;
  last_seq: number;
  target: number | null;
  roster_json: unknown;
  created_at: Date;
  sb_innings: Innings | null;
  sb_runs: number | null;
  sb_wickets: number | null;
  sb_legal_balls: number | null;
  sb_overs: string | null;
  sb_run_rate: string | number | null;
  sb_target: number | null;
}

interface BallRow {
  match_id: string;
  seq: number;
  cycle: number;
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
  total_runs: number;
  is_wicket: boolean;
  wicket_type: ScorecardWicketType | null;
  player_out: string | null;
  commentary: string | null;
  scoreboard_runs: number;
  scoreboard_wickets: number;
  scoreboard_legal_balls: number;
  scoreboard_overs: string;
  scoreboard_run_rate: string | number;
  scoreboard_target: number | null;
  server_ts: Date;
}

function mapMatchSummary(row: MatchWithScoreboardRow): MatchSummary {
  const hasCurrentBall = row.sb_innings !== null && row.sb_runs !== null;
  return {
    id: row.id,
    name: row.name,
    teamA: row.team_a,
    teamB: row.team_b,
    status: row.status,
    totalOvers: row.total_overs,
    cycle: row.current_cycle,
    currentInnings: row.current_innings,
    currentOver: row.current_over,
    latestSeq: row.last_seq,
    scoreboard: hasCurrentBall
      ? {
          innings: row.sb_innings ?? row.current_innings,
          runs: row.sb_runs ?? 0,
          wickets: row.sb_wickets ?? 0,
          legalBalls: row.sb_legal_balls ?? 0,
          overs: row.sb_overs ?? '0.0',
          runRate: Number(row.sb_run_rate ?? 0),
          target: row.sb_target,
        }
      : {
          innings: row.current_innings,
          runs: 0,
          wickets: 0,
          legalBalls: 0,
          overs: '0.0',
          runRate: 0,
          target: row.target,
        },
    createdAt: row.created_at.toISOString(),
  };
}

function mapBallRow(row: BallRow): Ball {
  const mappedWicketType = row.wicket_type === 'hit_wicket' ? 'bowled' : row.wicket_type;
  return {
    seq: row.seq,
    matchId: row.match_id,
    cycle: row.cycle,
    innings: row.innings,
    over: row.over,
    ballInOver: row.ball,
    legalBall: row.is_legal,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsOffBat: row.runs_bat,
    extras: row.extras,
    extraType: row.extra_type ?? 'none',
    totalRuns: row.total_runs,
    isWicket: row.is_wicket,
    wicketType: mappedWicketType,
    dismissedBatter: row.player_out,
    commentary: row.commentary,
    timestamp: row.server_ts.toISOString(),
    scoreboard: {
      innings: row.innings,
      runs: row.scoreboard_runs,
      wickets: row.scoreboard_wickets,
      legalBalls: row.scoreboard_legal_balls,
      overs: row.scoreboard_overs,
      runRate: Number(row.scoreboard_run_rate),
      target: row.scoreboard_target,
    },
  };
}

function mapScorecardBall(row: BallRow): ScorecardBall {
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

const MATCH_SELECT_SQL = `
  SELECT
    m.id, m.name, m.team_a, m.team_b, m.status, m.total_overs,
    m.current_cycle, m.current_innings, m.current_over, m.last_seq, m.target,
    m.roster_json, m.created_at,
    b.innings AS sb_innings,
    b.scoreboard_runs AS sb_runs,
    b.scoreboard_wickets AS sb_wickets,
    b.scoreboard_legal_balls AS sb_legal_balls,
    b.scoreboard_overs AS sb_overs,
    b.scoreboard_run_rate AS sb_run_rate,
    b.scoreboard_target AS sb_target
  FROM matches m
  LEFT JOIN LATERAL (
    SELECT
      innings, scoreboard_runs, scoreboard_wickets, scoreboard_legal_balls,
      scoreboard_overs, scoreboard_run_rate, scoreboard_target
    FROM balls
    WHERE match_id = m.id AND cycle = m.current_cycle
    ORDER BY seq DESC
    LIMIT 1
  ) b ON TRUE
`;

export class PostgresMatchRepository implements MatchRepository {
  constructor(private readonly pool: Pool) {}

  async listMatches(): Promise<MatchSummary[]> {
    const result = await this.pool.query<MatchWithScoreboardRow>(
      `${MATCH_SELECT_SQL} ORDER BY m.created_at ASC, m.id ASC`,
    );
    return result.rows.map(mapMatchSummary);
  }

  async getMatchById(matchId: string): Promise<MatchSummary | null> {
    const result = await this.pool.query<MatchWithScoreboardRow>(
      `${MATCH_SELECT_SQL} WHERE m.id = $1 LIMIT 1`,
      [matchId],
    );
    const row = result.rows[0];
    return row ? mapMatchSummary(row) : null;
  }

  async getMatchSnapshot(matchId: string): Promise<MatchSnapshot | null> {
    const matchResult = await this.pool.query<MatchWithScoreboardRow>(
      `${MATCH_SELECT_SQL} WHERE m.id = $1 LIMIT 1`,
      [matchId],
    );
    const matchRow = matchResult.rows[0];
    if (!matchRow) {
      return null;
    }

    const roster = matchRosterSchema.parse(matchRow.roster_json);
    const ballsResult = await this.pool.query<BallRow>(
      `
      SELECT
        match_id, seq, cycle, innings, over, ball, is_legal,
        batting_team, bowling_team, batter, non_striker, bowler,
        runs_bat, extras, extra_type, total_runs, is_wicket,
        wicket_type, player_out, commentary,
        scoreboard_runs, scoreboard_wickets, scoreboard_legal_balls,
        scoreboard_overs, scoreboard_run_rate, scoreboard_target, server_ts
      FROM balls
      WHERE match_id = $1 AND cycle = $2
      ORDER BY seq ASC
      `,
      [matchId, matchRow.current_cycle],
    );

    const scorecard = computeMatchScorecard(roster, ballsResult.rows.map(mapScorecardBall), {
      maxOvers: matchRow.total_overs,
    });

    const match = mapMatchSummary(matchRow);
    return {
      match: {
        ...match,
        scoreboard: scorecard.scoreboard,
      },
      roster,
      scorecard,
    };
  }

  async getBallsSince(matchId: string, sinceSeq: number, limit?: number): Promise<Ball[]> {
    if (limit !== undefined) {
      const result = await this.pool.query<BallRow>(
        `
        SELECT
          match_id, seq, cycle, innings, over, ball, is_legal,
          batting_team, bowling_team, batter, non_striker, bowler,
          runs_bat, extras, extra_type, total_runs, is_wicket,
          wicket_type, player_out, commentary,
          scoreboard_runs, scoreboard_wickets, scoreboard_legal_balls,
          scoreboard_overs, scoreboard_run_rate, scoreboard_target, server_ts
        FROM balls
        WHERE match_id = $1 AND seq > $2
        ORDER BY seq ASC
        LIMIT $3
        `,
        [matchId, sinceSeq, limit],
      );
      return result.rows.map(mapBallRow);
    }

    const result = await this.pool.query<BallRow>(
      `
      SELECT
        match_id, seq, cycle, innings, over, ball, is_legal,
        batting_team, bowling_team, batter, non_striker, bowler,
        runs_bat, extras, extra_type, total_runs, is_wicket,
        wicket_type, player_out, commentary,
        scoreboard_runs, scoreboard_wickets, scoreboard_legal_balls,
        scoreboard_overs, scoreboard_run_rate, scoreboard_target, server_ts
      FROM balls
      WHERE match_id = $1 AND seq > $2
      ORDER BY seq ASC
      `,
      [matchId, sinceSeq],
    );
    return result.rows.map(mapBallRow);
  }

  async getLatestSeq(matchId: string): Promise<number | null> {
    const result = await this.pool.query<{ last_seq: number }>(
      'SELECT last_seq FROM matches WHERE id = $1 LIMIT 1',
      [matchId],
    );
    const row = result.rows[0];
    return row ? row.last_seq : null;
  }
}

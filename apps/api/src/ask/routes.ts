import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  apiErrorResponseSchema,
  askRequestSchema,
  askResponseSchema,
  matchIdParamsSchema,
  matchRosterSchema,
  type Innings,
  type MatchRoster,
  type ScorecardBall,
  type ScorecardWicketType,
} from '@krikbuzz/shared';
import { createRequireAuth, getAuthUser } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import type { LlmAdapter } from '../llm/adapter.js';
import type { RateLimiter } from '../rateLimit/redisRateLimiter.js';
import { buildAskAnswer } from './answer.js';
import { classifyAskIntent } from './intent.js';

export const ASK_RATE_LIMIT_MAX = 10;
export const ASK_RATE_LIMIT_WINDOW_SECONDS = 60;

export interface AskMatchContext {
  roster: MatchRoster;
  totalOvers: number;
  cycleBalls: ScorecardBall[];
}

export interface AskDataProvider {
  getCurrentCycleContext(matchId: string): Promise<AskMatchContext | null>;
}

interface MatchRow {
  total_overs: number;
  current_cycle: number;
  roster_json: unknown;
}

interface BallRow {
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

export class PostgresAskDataProvider implements AskDataProvider {
  constructor(private readonly pool: Pool) {}

  async getCurrentCycleContext(matchId: string): Promise<AskMatchContext | null> {
    const matchResult = await this.pool.query<MatchRow>(
      'SELECT total_overs, current_cycle, roster_json FROM matches WHERE id = $1 LIMIT 1',
      [matchId],
    );
    const match = matchResult.rows[0];
    if (!match) {
      return null;
    }

    const roster = matchRosterSchema.parse(match.roster_json);
    const ballsResult = await this.pool.query<BallRow>(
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

    const cycleBalls: ScorecardBall[] = ballsResult.rows.map((row) => ({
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

    return {
      roster,
      totalOvers: match.total_overs,
      cycleBalls,
    };
  }
}

export interface AskRouterOptions {
  data: AskDataProvider;
  auth: AuthDependencies;
  rateLimiter: RateLimiter;
  llm: LlmAdapter | null;
  rateLimitMax?: number;
  rateLimitWindowSeconds?: number;
}

export function createAskRouter(options: AskRouterOptions): Router {
  const { data, auth, rateLimiter, llm } = options;
  const maxQuestions = options.rateLimitMax ?? ASK_RATE_LIMIT_MAX;
  const windowSeconds = options.rateLimitWindowSeconds ?? ASK_RATE_LIMIT_WINDOW_SECONDS;
  const router = Router();
  const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);

  router.post('/:id/ask', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const body = askRequestSchema.safeParse(req.body);
      if (!body.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid question payload',
            details: body.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      const context = await data.getCurrentCycleContext(params.data.id);
      if (!context) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      const limitKey = `ratelimit:ask:${params.data.id}:${user.id}`;
      const limitResult = await rateLimiter.consume(limitKey, maxQuestions, windowSeconds);
      if (!limitResult.allowed) {
        res.setHeader('Retry-After', String(limitResult.retryAfterSeconds));
        res
          .status(429)
          .json(
            apiErrorResponseSchema.parse({ error: 'Ask rate limit exceeded. Try again soon.' }),
          );
        return;
      }

      const { intent } = await classifyAskIntent(body.data.question, context.roster, llm);
      const response = buildAskAnswer(
        intent,
        context.roster,
        context.cycleBalls,
        context.totalOvers,
      );
      res.status(200).json(askResponseSchema.parse(response));
    })().catch(next);
  });

  return router;
}

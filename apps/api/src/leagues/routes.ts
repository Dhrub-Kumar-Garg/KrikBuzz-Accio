import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { apiErrorResponseSchema, matchIdParamsSchema } from '@krikbuzz/shared';
import { createRequireAuth, getAuthUser } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import type { LeagueRepository } from './repository.js';

const createLeagueRequestSchema = z.object({
  name: z.string().trim().min(1, 'League name is required').max(60),
});

const joinLeagueRequestSchema = z.object({
  code: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase().replace(/\s+/g, ''))
    .pipe(z.string().regex(/^[A-Z0-9]{6,10}$/, 'Enter a valid 6–10 character league code')),
});

const leagueParamsSchema = matchIdParamsSchema.extend({
  leagueId: z.string().uuid('Invalid league id'),
});

export interface LeaguesRouterOptions {
  leagues: LeagueRepository;
  auth: AuthDependencies;
}

/**
 * Additive friends-league routes mounted under `/api/matches`:
 * - GET  /api/matches/:id/leagues
 * - POST /api/matches/:id/leagues
 * - POST /api/matches/:id/leagues/join
 * - GET  /api/matches/:id/leagues/:leagueId/leaderboard (membership strictly enforced)
 */
export function createLeaguesRouter(options: LeaguesRouterOptions): Router {
  const { leagues, auth } = options;
  const router = Router();
  const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);

  router.get('/:id/leagues', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }
      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }
      const list = await leagues.listUserLeagues(params.data.id, user.id);
      if (!list) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }
      res.status(200).json({ leagues: list });
    })().catch(next);
  });

  router.post('/:id/leagues', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }
      const body = createLeagueRequestSchema.safeParse(req.body);
      if (!body.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid league name',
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
      const league = await leagues.createLeague(params.data.id, user.id, body.data.name);
      if (!league) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }
      res.status(201).json({ league });
    })().catch(next);
  });

  router.post(
    '/:id/leagues/join',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const params = matchIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
          return;
        }
        const body = joinLeagueRequestSchema.safeParse(req.body);
        if (!body.success) {
          res.status(400).json(
            apiErrorResponseSchema.parse({
              error: 'Invalid league code',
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
        const league = await leagues.joinLeagueByCode(params.data.id, user.id, body.data.code);
        if (!league) {
          res.status(404).json(apiErrorResponseSchema.parse({ error: 'League code not found' }));
          return;
        }
        res.status(200).json({ league });
      })().catch(next);
    },
  );

  router.get(
    '/:id/leagues/:leagueId/leaderboard',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const params = leagueParamsSchema.safeParse(req.params);
        if (!params.success) {
          res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid league request' }));
          return;
        }
        const user = getAuthUser(req);
        if (!user) {
          res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
          return;
        }
        const outcome = await leagues.getLeagueLeaderboard(
          params.data.id,
          params.data.leagueId,
          user.id,
        );
        if (outcome.status === 'not_found') {
          res.status(404).json(apiErrorResponseSchema.parse({ error: 'League not found' }));
          return;
        }
        if (outcome.status === 'forbidden') {
          res
            .status(403)
            .json(apiErrorResponseSchema.parse({ error: 'Join this league to view standings.' }));
          return;
        }
        res.status(200).json(outcome.data);
      })().catch(next);
    },
  );

  return router;
}

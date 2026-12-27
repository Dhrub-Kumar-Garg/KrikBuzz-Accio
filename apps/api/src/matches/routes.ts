import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  apiErrorResponseSchema,
  ballsQuerySchema,
  ballsResponseSchema,
  matchIdParamsSchema,
  matchesResponseSchema,
  simulateBallRequestSchema,
  simulateBallResponseSchema,
  type Ball,
} from '@krikbuzz/shared';
import { createRequireAuth, requireRole } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import { MatchNotFoundError } from '../simulator/engine.js';
import type { MatchRepository } from './repository.js';

export interface MatchesRouterOptions {
  matches: MatchRepository;
  auth?: AuthDependencies;
  simulateBall?: (matchId: string) => Promise<Ball>;
}

export function createMatchesRouter(options: MatchesRouterOptions): Router {
  const { matches, auth, simulateBall } = options;
  const router = Router();

  router.get('/', (_req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const list = await matches.listMatches();
      res.status(200).json(matchesResponseSchema.parse({ matches: list }));
    })().catch(next);
  });

  router.get('/:id', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const snapshot = await matches.getMatchSnapshot(params.data.id);
      if (!snapshot) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      res.status(200).json(snapshot);
    })().catch(next);
  });

  router.get('/:id/balls', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const query = ballsQuerySchema.safeParse(req.query);
      if (!query.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid since query parameter',
            details: query.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const existing = await matches.getLatestSeq(params.data.id);
      if (existing === null) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      // Never truncate since=0: return every ball strictly after `since` in ascending seq order.
      const balls = await matches.getBallsSince(params.data.id, query.data.since);
      res.status(200).json(ballsResponseSchema.parse({ balls }));
    })().catch(next);
  });

  if (auth && simulateBall) {
    const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);
    router.post(
      '/:id/simulate',
      requireAuth,
      requireRole('admin'),
      (req: Request, res: Response, next: NextFunction) => {
        void (async () => {
          const params = matchIdParamsSchema.safeParse(req.params);
          if (!params.success) {
            res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
            return;
          }

          const bodyResult = simulateBallRequestSchema.safeParse(req.body ?? {});
          if (!bodyResult.success) {
            res.status(400).json(
              apiErrorResponseSchema.parse({
                error: 'Invalid simulate payload',
                details: bodyResult.error.flatten().fieldErrors,
              }),
            );
            return;
          }

          const ball = await simulateBall(params.data.id);
          res.status(200).json(simulateBallResponseSchema.parse({ ball }));
        })().catch((error: unknown) => {
          if (error instanceof MatchNotFoundError) {
            res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
            return;
          }
          next(error);
        });
      },
    );
  }

  return router;
}

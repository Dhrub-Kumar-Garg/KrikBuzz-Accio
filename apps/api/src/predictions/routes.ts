import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  apiErrorResponseSchema,
  createPredictionRequestSchema,
  createPredictionResponseSchema,
  leaderboardResponseSchema,
  matchIdParamsSchema,
  myPredictionsResponseSchema,
  predictionDistributionQuerySchema,
  predictionDistributionResponseSchema,
} from '@krikbuzz/shared';
import { createRequireAuth, getAuthUser } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import { MatchNotFoundError } from '../simulator/engine.js';
import {
  DistributionLockedError,
  DuplicatePredictionError,
  PredictionLockedError,
  type PredictionRepository,
} from './repository.js';

export interface PredictionsRouterOptions {
  predictions: PredictionRepository;
  auth: AuthDependencies;
}

export function createPredictionsRouter(options: PredictionsRouterOptions): Router {
  const { predictions, auth } = options;
  const router = Router();
  const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);

  router.post(
    '/:id/predictions',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const params = matchIdParamsSchema.safeParse(req.params);
        if (!params.success) {
          res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
          return;
        }

        const body = createPredictionRequestSchema.safeParse(req.body);
        if (!body.success) {
          res.status(400).json(
            apiErrorResponseSchema.parse({
              error: 'Invalid prediction payload',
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

        const prediction = await predictions.createPrediction(params.data.id, user.id, body.data);
        res.status(201).json(createPredictionResponseSchema.parse({ prediction }));
      })().catch((error: unknown) => {
        if (error instanceof MatchNotFoundError) {
          res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
          return;
        }
        if (error instanceof DuplicatePredictionError || error instanceof PredictionLockedError) {
          res.status(409).json(apiErrorResponseSchema.parse({ error: error.message }));
          return;
        }
        next(error);
      });
    },
  );

  router.get(
    '/:id/predictions/me',
    requireAuth,
    (req: Request, res: Response, next: NextFunction) => {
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

        const list = await predictions.getUserPredictions(params.data.id, user.id);
        if (list === null) {
          res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
          return;
        }

        res.status(200).json(myPredictionsResponseSchema.parse({ predictions: list }));
      })().catch(next);
    },
  );

  router.get('/:id/predictions/distribution', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const query = predictionDistributionQuerySchema.safeParse(req.query);
      if (!query.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid distribution query parameters',
            details: query.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const distribution = await predictions.getDistribution(
        params.data.id,
        query.data.innings,
        query.data.over,
      );
      if (distribution === null) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      res.status(200).json(predictionDistributionResponseSchema.parse(distribution));
    })().catch((error: unknown) => {
      if (error instanceof DistributionLockedError) {
        res.status(403).json(apiErrorResponseSchema.parse({ error: error.message }));
        return;
      }
      next(error);
    });
  });

  router.get('/:id/leaderboard', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const leaderboard = await predictions.getLeaderboard(params.data.id);
      if (leaderboard === null) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      res.status(200).json(leaderboardResponseSchema.parse({ leaderboard }));
    })().catch(next);
  });

  return router;
}

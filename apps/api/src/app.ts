import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  apiErrorResponseSchema,
  healthResponseSchema,
  healthUnavailableResponseSchema,
  statsResponseSchema,
  type Ball,
  type StatsResponse,
} from '@krikbuzz/shared';
import { createAskRouter, type AskRouterOptions } from './ask/routes.js';
import { createAuthRouter, type AuthDependencies } from './auth/routes.js';
import { createChatRouter, type ChatRouterOptions } from './chat/routes.js';
import type { LeagueRepository } from './leagues/repository.js';
import { createLeaguesRouter } from './leagues/routes.js';
import type { MatchRepository } from './matches/repository.js';
import { createMatchesRouter } from './matches/routes.js';
import type { PredictionRepository } from './predictions/repository.js';
import { createPredictionsRouter } from './predictions/routes.js';
import { createPushRouter, type PushRouterOptions } from './push/routes.js';
import { createSummaryRouter } from './summary/routes.js';
import type { InningsSummaryStore } from './summary/worker.js';

export type DependencyProbe = () => Promise<boolean>;

export interface AppDependencies {
  checkPostgres: DependencyProbe;
  checkRedis: DependencyProbe;
  corsOrigins: readonly string[];
  bodyLimit: string;
  auth?: AuthDependencies;
  matches?: MatchRepository;
  predictions?: PredictionRepository;
  leagues?: LeagueRepository;
  chat?: Omit<ChatRouterOptions, 'auth'>;
  ask?: Omit<AskRouterOptions, 'auth'>;
  summaries?: InningsSummaryStore;
  push?: Omit<PushRouterOptions, 'auth'>;
  simulateBall?: (matchId: string) => Promise<Ball>;
  getStats?: () => Promise<StatsResponse>;
}

interface HttpBodyParserError {
  status?: number;
  type?: string;
}

function isBodyParserError(value: unknown): value is HttpBodyParserError {
  return typeof value === 'object' && value !== null;
}

async function runProbeSafely(probe: DependencyProbe): Promise<boolean> {
  try {
    return await probe();
  } catch {
    return false;
  }
}

/**
 * Builds the Express application without binding a network port.
 * Dependencies are injected so HTTP routes and middleware are testable in isolation.
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();
  const allowedOrigins = new Set(deps.corsOrigins);

  app.disable('x-powered-by');
  // Trust the single NGINX reverse-proxy hop so req.ip reflects the real client IP for rate limiting.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  app.use(express.json({ limit: deps.bodyLimit }));

  app.get('/api/health', (_req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const [postgresOk, redisOk] = await Promise.all([
        runProbeSafely(deps.checkPostgres),
        runProbeSafely(deps.checkRedis),
      ]);

      res.setHeader('X-Server-Time-Ms', String(Date.now()));
      if (postgresOk && redisOk) {
        res.status(200).json(healthResponseSchema.parse({ status: 'ok' }));
        return;
      }

      res.status(503).json(
        healthUnavailableResponseSchema.parse({
          status: 'error',
          checks: {
            postgres: postgresOk ? 'ok' : 'error',
            redis: redisOk ? 'ok' : 'error',
          },
        }),
      );
    })().catch(next);
  });

  if (deps.getStats) {
    const getStats = deps.getStats;
    app.get('/api/stats', (_req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        const stats = await getStats();
        res.status(200).json(statsResponseSchema.parse(stats));
      })().catch(next);
    });
  }

  if (deps.auth) {
    app.use('/api/auth', createAuthRouter(deps.auth));
  }

  if (deps.matches) {
    app.use(
      '/api/matches',
      createMatchesRouter({
        matches: deps.matches,
        ...(deps.auth ? { auth: deps.auth } : {}),
        ...(deps.simulateBall ? { simulateBall: deps.simulateBall } : {}),
      }),
    );
  }

  if (deps.predictions && deps.auth) {
    app.use(
      '/api/matches',
      createPredictionsRouter({
        predictions: deps.predictions,
        auth: deps.auth,
      }),
    );
  }

  if (deps.leagues && deps.auth) {
    app.use(
      '/api/matches',
      createLeaguesRouter({
        leagues: deps.leagues,
        auth: deps.auth,
      }),
    );
  }

  if (deps.chat && deps.auth) {
    app.use(
      '/api/matches',
      createChatRouter({
        ...deps.chat,
        auth: deps.auth,
      }),
    );
  }

  if (deps.ask && deps.auth) {
    app.use(
      '/api/matches',
      createAskRouter({
        ...deps.ask,
        auth: deps.auth,
      }),
    );
  }

  if (deps.summaries) {
    app.use('/api/matches', createSummaryRouter(deps.summaries));
  }

  if (deps.push && deps.auth) {
    app.use(
      '/api/push',
      createPushRouter({
        ...deps.push,
        auth: deps.auth,
      }),
    );
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json(apiErrorResponseSchema.parse({ error: 'Not found' }));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isBodyParserError(err)) {
      if (err.type === 'entity.too.large' || err.status === 413) {
        res.status(413).json(apiErrorResponseSchema.parse({ error: 'Request body too large' }));
        return;
      }
      if (err.type === 'entity.parse.failed' || err.status === 400) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Malformed JSON body' }));
        return;
      }
    }

    console.error('Unhandled API error:', err);
    res.status(500).json(apiErrorResponseSchema.parse({ error: 'Internal server error' }));
  });

  return app;
}

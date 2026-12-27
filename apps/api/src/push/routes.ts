import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { apiErrorResponseSchema } from '@krikbuzz/shared';
import { createRequireAuth, getAuthUser } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import type { RateLimiter } from '../rateLimit/redisRateLimiter.js';
import { pushKeysSchema, type PushRepository } from './repository.js';
import type { WicketPushWorker } from './service.js';

const endpointSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((raw) => {
    try {
      const parsed = new URL(raw);
      return (
        parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
      );
    } catch {
      return false;
    }
  }, 'Push endpoint must use HTTPS');

const subscribeRequestSchema = z.object({
  endpoint: endpointSchema,
  keys: pushKeysSchema,
});

const unsubscribeRequestSchema = z.object({
  endpoint: endpointSchema,
});

export interface PushRouterOptions {
  repository: PushRepository;
  worker: WicketPushWorker;
  vapidPublicKey: string | null;
  auth: AuthDependencies;
  rateLimiter?: RateLimiter;
}

export function createPushRouter(options: PushRouterOptions): Router {
  const { repository, worker, vapidPublicKey, auth, rateLimiter } = options;
  const router = Router();
  const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);
  const enabled = vapidPublicKey !== null && vapidPublicKey.length > 0;

  router.get('/public-key', (_req: Request, res: Response) => {
    res.status(200).json({
      enabled,
      publicKey: enabled ? vapidPublicKey : null,
    });
  });

  router.get('/status', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }
      const list = await repository.listByUser(user.id);
      res.status(200).json({ subscribed: list.length > 0, count: list.length });
    })().catch(next);
  });

  router.post('/subscribe', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      if (!enabled) {
        res
          .status(503)
          .json(
            apiErrorResponseSchema.parse({ error: 'Web Push is not configured on this server' }),
          );
        return;
      }

      const parsed = subscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid push subscription payload',
            details: parsed.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      await repository.upsertSubscription(user.id, parsed.data);
      res.status(201).json({ subscribed: true });
    })().catch(next);
  });

  router.delete('/subscribe', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const parsed = unsubscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid unsubscribe payload',
            details: parsed.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      await repository.deleteSubscription(user.id, parsed.data.endpoint);
      const remaining = await repository.listByUser(user.id);
      res.status(200).json({ subscribed: remaining.length > 0, count: remaining.length });
    })().catch(next);
  });

  router.post('/test', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      if (!enabled) {
        res
          .status(503)
          .json(
            apiErrorResponseSchema.parse({ error: 'Web Push is not configured on this server' }),
          );
        return;
      }

      const user = getAuthUser(req);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      if (rateLimiter) {
        const limitResult = await rateLimiter.consume(`ratelimit:push-test:${user.id}`, 5, 60);
        if (!limitResult.allowed) {
          res.setHeader('Retry-After', String(limitResult.retryAfterSeconds));
          res
            .status(429)
            .json(apiErrorResponseSchema.parse({ error: 'Test push rate limit exceeded.' }));
          return;
        }
      }

      const existing = await repository.listByUser(user.id);
      if (existing.length === 0) {
        res
          .status(400)
          .json(apiErrorResponseSchema.parse({ error: 'No active push subscription for user' }));
        return;
      }

      const summary = await worker.sendTestToUser(user.id);
      res.status(200).json({
        sent: summary.sent,
        removed: summary.removed,
        failed: summary.failed,
      });
    })().catch(next);
  });

  return router;
}

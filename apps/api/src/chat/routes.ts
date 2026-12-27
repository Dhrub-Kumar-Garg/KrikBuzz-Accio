import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  apiErrorResponseSchema,
  chatMessagesQuerySchema,
  chatMessagesResponseSchema,
  createChatMessageRequestSchema,
  createChatMessageResponseSchema,
  matchIdParamsSchema,
} from '@krikbuzz/shared';
import { createRequireAuth, getAuthUser } from '../auth/middleware.js';
import type { AuthDependencies } from '../auth/routes.js';
import type { LlmAdapter } from '../llm/adapter.js';
import type { RateLimiter } from '../rateLimit/redisRateLimiter.js';
import type { MatchEventBus } from '../realtime/eventBus.js';
import { moderateChatMessage } from './moderation.js';
import type { ChatRepository } from './repository.js';

export const CHAT_RATE_LIMIT_MAX = 5;
export const CHAT_RATE_LIMIT_WINDOW_SECONDS = 10;

export interface ChatRouterOptions {
  chat: ChatRepository;
  auth: AuthDependencies;
  eventBus: MatchEventBus;
  rateLimiter: RateLimiter;
  llm: LlmAdapter | null;
  rateLimitMax?: number;
  rateLimitWindowSeconds?: number;
  moderationTimeoutMs?: number;
  logger?: Pick<Console, 'warn'>;
}

export function createChatRouter(options: ChatRouterOptions): Router {
  const { chat, auth, eventBus, rateLimiter, llm } = options;
  const maxMessages = options.rateLimitMax ?? CHAT_RATE_LIMIT_MAX;
  const windowSeconds = options.rateLimitWindowSeconds ?? CHAT_RATE_LIMIT_WINDOW_SECONDS;
  const router = Router();
  const requireAuth = createRequireAuth(auth.users, auth.jwtSecret);

  router.post('/:id/chat', requireAuth, (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const body = createChatMessageRequestSchema.safeParse(req.body);
      if (!body.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid chat message payload',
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

      const exists = await chat.matchExists(params.data.id);
      if (!exists) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      const limitKey = `ratelimit:chat:${params.data.id}:${user.id}`;
      const limitResult = await rateLimiter.consume(limitKey, maxMessages, windowSeconds);
      if (!limitResult.allowed) {
        res.setHeader('Retry-After', String(limitResult.retryAfterSeconds));
        res
          .status(429)
          .json(apiErrorResponseSchema.parse({ error: 'Chat rate limit exceeded. Slow down.' }));
        return;
      }

      const verdict = await moderateChatMessage(body.data.text, llm, {
        ...(options.moderationTimeoutMs !== undefined
          ? { timeoutMs: options.moderationTimeoutMs }
          : {}),
        logger: options.logger ?? console,
      });

      if (verdict.flagged) {
        res.status(422).json(
          apiErrorResponseSchema.parse({
            error: 'Message blocked by moderation',
            details: { reason: verdict.reason },
          }),
        );
        return;
      }

      // Store plain text verbatim; clients must render as text (never HTML).
      const message = await chat.createMessage(params.data.id, user.id, user.name, body.data.text);
      await eventBus.publish(params.data.id, { type: 'chat', message });
      res.status(201).json(createChatMessageResponseSchema.parse({ message }));
    })().catch(next);
  });

  router.get('/:id/chat', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const query = chatMessagesQuerySchema.safeParse(req.query);
      if (!query.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid limit query parameter',
            details: query.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const exists = await chat.matchExists(params.data.id);
      if (!exists) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      const messages = await chat.listRecentMessages(params.data.id, query.data.limit);
      res.status(200).json(chatMessagesResponseSchema.parse({ messages }));
    })().catch(next);
  });

  return router;
}

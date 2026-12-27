import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  apiErrorResponseSchema,
  authResponseSchema,
  loginRequestSchema,
  meResponseSchema,
  signupRequestSchema,
} from '@krikbuzz/shared';
import type { RateLimiter } from '../rateLimit/redisRateLimiter.js';
import { signJwt } from './jwt.js';
import { createRequireAuth, getAuthUser } from './middleware.js';
import { consumeDummyPasswordCheck, hashPassword, verifyPassword } from './password.js';
import { DuplicateEmailError, type UserRepository } from './repository.js';

export const LOGIN_RATE_LIMIT_MAX = 10;
export const LOGIN_RATE_LIMIT_WINDOW_SECONDS = 60;

export interface AuthDependencies {
  users: UserRepository;
  jwtSecret: string;
  jwtExpiresIn: string;
  loginRateLimiter?: RateLimiter;
}

export function createAuthRouter(deps: AuthDependencies): Router {
  const router = Router();
  const requireAuth = createRequireAuth(deps.users, deps.jwtSecret);

  router.post('/signup', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const parsed = signupRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid signup payload',
            details: parsed.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      const passwordHash = await hashPassword(parsed.data.password);
      // M1: self-signup always receives the `fan` role; client-supplied roles are ignored.
      const user = await deps.users.create({
        id: crypto.randomUUID(),
        email: parsed.data.email,
        name: parsed.data.name,
        passwordHash,
        role: 'fan',
      });

      const token = signJwt({
        userId: user.id,
        email: user.email,
        role: user.role,
        secret: deps.jwtSecret,
        expiresIn: deps.jwtExpiresIn,
      });

      res.status(201).json(authResponseSchema.parse({ token, user }));
    })().catch((error: unknown) => {
      if (error instanceof DuplicateEmailError) {
        res.status(409).json(apiErrorResponseSchema.parse({ error: 'Email already registered' }));
        return;
      }
      next(error);
    });
  });

  router.post('/login', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const parsed = loginRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          apiErrorResponseSchema.parse({
            error: 'Invalid login payload',
            details: parsed.error.flatten().fieldErrors,
          }),
        );
        return;
      }

      if (deps.loginRateLimiter) {
        const clientIp = req.ip ?? req.socket.remoteAddress ?? 'unknown';
        const limitKey = `ratelimit:login:${clientIp}:${parsed.data.email}`;
        const limitResult = await deps.loginRateLimiter.consume(
          limitKey,
          LOGIN_RATE_LIMIT_MAX,
          LOGIN_RATE_LIMIT_WINDOW_SECONDS,
        );
        if (!limitResult.allowed) {
          res.setHeader('Retry-After', String(limitResult.retryAfterSeconds));
          res.status(429).json(
            apiErrorResponseSchema.parse({
              error: 'Too many login attempts. Please try again later.',
            }),
          );
          return;
        }
      }

      const storedUser = await deps.users.findByEmail(parsed.data.email);
      if (!storedUser) {
        await consumeDummyPasswordCheck(parsed.data.password);
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Invalid email or password' }));
        return;
      }

      const passwordOk = await verifyPassword(parsed.data.password, storedUser.passwordHash);
      if (!passwordOk) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Invalid email or password' }));
        return;
      }

      const user = {
        id: storedUser.id,
        email: storedUser.email,
        name: storedUser.name,
        role: storedUser.role,
        createdAt: storedUser.createdAt,
      };

      const token = signJwt({
        userId: user.id,
        email: user.email,
        role: user.role,
        secret: deps.jwtSecret,
        expiresIn: deps.jwtExpiresIn,
      });

      res.status(200).json(authResponseSchema.parse({ token, user }));
    })().catch(next);
  });

  router.get('/me', requireAuth, (req: Request, res: Response) => {
    const user = getAuthUser(req);
    if (!user) {
      res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
      return;
    }
    res.status(200).json(meResponseSchema.parse({ user }));
  });

  return router;
}

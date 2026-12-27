import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { apiErrorResponseSchema, type PublicUser, type Role } from '@krikbuzz/shared';
import { verifyJwt } from './jwt.js';
import type { UserRepository } from './repository.js';

const requestUsers = new WeakMap<Request, PublicUser>();

export function getAuthUser(req: Request): PublicUser | undefined {
  return requestUsers.get(req);
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2) {
    return null;
  }
  const [scheme, token] = parts;
  if (!scheme || !token || scheme.toLowerCase() !== 'bearer') {
    return null;
  }
  return token;
}

export function createRequireAuth(users: UserRepository, jwtSecret: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      const claims = verifyJwt(token, jwtSecret);
      if (!claims) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      const user = await users.findById(claims.sub);
      if (!user) {
        res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
        return;
      }

      requestUsers.set(req, user);
      next();
    })().catch(next);
  };
}

export function requireRole(requiredRole: Role): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = getAuthUser(req);
    if (!user) {
      res.status(401).json(apiErrorResponseSchema.parse({ error: 'Unauthorized' }));
      return;
    }
    if (user.role !== requiredRole) {
      res.status(403).json(apiErrorResponseSchema.parse({ error: 'Forbidden' }));
      return;
    }
    next();
  };
}

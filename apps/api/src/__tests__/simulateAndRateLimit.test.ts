import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { Ball, PublicUser } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import { signJwt, verifyJwt } from '../auth/jwt.js';
import { hashPassword } from '../auth/password.js';
import {
  DuplicateEmailError,
  type CreateUserInput,
  type StoredUser,
  type UserRepository,
} from '../auth/repository.js';
import type { MatchRepository } from '../matches/repository.js';
import {
  InMemoryRateLimiter,
  RedisRateLimiter,
  type RedisEvalClient,
} from '../rateLimit/redisRateLimiter.js';
import { MatchNotFoundError } from '../simulator/engine.js';

const TEST_SECRET = 'test-secret-key-with-at-least-32-characters';

class FakeUsers implements UserRepository {
  private readonly rows = new Map<string, StoredUser>();

  create(input: CreateUserInput): Promise<PublicUser> {
    for (const row of this.rows.values()) {
      if (row.email === input.email) {
        return Promise.reject(new DuplicateEmailError());
      }
    }
    const stored: StoredUser = {
      ...input,
      createdAt: '2026-12-27T06:00:00.000Z',
    };
    this.rows.set(stored.id, stored);
    return Promise.resolve({
      id: stored.id,
      email: stored.email,
      name: stored.name,
      role: stored.role,
      createdAt: stored.createdAt,
    });
  }

  findByEmail(email: string): Promise<StoredUser | null> {
    for (const row of this.rows.values()) {
      if (row.email === email) return Promise.resolve(row);
    }
    return Promise.resolve(null);
  }

  findById(id: string): Promise<PublicUser | null> {
    const row = this.rows.get(id);
    if (!row) return Promise.resolve(null);
    return Promise.resolve({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.createdAt,
    });
  }
}

const sampleBall: Ball = {
  seq: 1,
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  over: 1,
  ballInOver: 1,
  legalBall: true,
  batter: 'Aarav Kulkarni',
  bowler: 'Karthik Shetty',
  runsOffBat: 4,
  extras: 0,
  extraType: 'none',
  totalRuns: 4,
  isWicket: false,
  wicketType: null,
  dismissedBatter: null,
  commentary: null,
  timestamp: '2026-12-27T06:00:00.000Z',
  scoreboard: {
    innings: 1,
    runs: 4,
    wickets: 0,
    legalBalls: 1,
    overs: '0.1',
    runRate: 24,
    target: null,
  },
};

const emptyMatches: MatchRepository = {
  listMatches: () => Promise.resolve([]),
  getMatchById: () => Promise.resolve(null),
  getMatchSnapshot: () => Promise.resolve(null),
  getBallsSince: () => Promise.resolve([]),
  getLatestSeq: () => Promise.resolve(0),
};

describe('POST /api/matches/:id/simulate RBAC and login rate limiting', () => {
  it('returns 401 unauthenticated, 403 for fan (even with signup role injection), and 200 for admin', async () => {
    const users = new FakeUsers();
    const admin = await users.create({
      id: crypto.randomUUID(),
      email: 'admin@example.com',
      name: 'Match Admin',
      passwordHash: await hashPassword('admin-password-123'),
      role: 'admin',
    });

    const simulateBall = vi.fn((matchId: string) => {
      if (matchId === 'missing') {
        return Promise.reject(new MatchNotFoundError(matchId));
      }
      return Promise.resolve({ ...sampleBall, matchId });
    });

    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      auth: {
        users,
        jwtSecret: TEST_SECRET,
        jwtExpiresIn: '24h',
        loginRateLimiter: new InMemoryRateLimiter(),
      },
      matches: emptyMatches,
      simulateBall,
    });

    // 1. Unauthenticated -> 401
    const unauth = await request(app).post('/api/matches/demo/simulate').send({});
    expect(unauth.status).toBe(401);

    // 2. Role injection on signup ignored -> user is 'fan' and JWT expires in 24h
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'sneaky@example.com',
      password: 'strong-password-1',
      name: 'Sneaky Fan',
      role: 'admin',
    });
    expect(signup.status).toBe(201);
    const signupBody = signup.body as { token: string; user: PublicUser };
    expect(signupBody.user.role).toBe('fan');
    const claims = verifyJwt(signupBody.token, TEST_SECRET);
    expect(claims ? claims.exp - claims.iat : 0).toBe(86_400);

    // 3. Fan calling /simulate -> 403
    const forbidden = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${signupBody.token}`)
      .send({});
    expect(forbidden.status).toBe(403);
    expect(simulateBall).not.toHaveBeenCalled();

    // 4. Admin calling /simulate -> 200
    const adminToken = signJwt({
      userId: admin.id,
      email: admin.email,
      role: 'admin',
      secret: TEST_SECRET,
      expiresIn: '24h',
    });
    const ok = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ball: sampleBall });
    expect(simulateBall).toHaveBeenCalledWith('demo');

    // 5. Unknown match -> 404
    const notFound = await request(app)
      .post('/api/matches/missing/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(notFound.status).toBe(404);
  });

  it('rate limits login to 10/min per IP + email with 429 and Retry-After (respecting trust proxy)', async () => {
    const users = new FakeUsers();
    let nowMs = 1_700_000_000_000;
    const limiter = new InMemoryRateLimiter(() => nowMs);

    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      auth: {
        users,
        jwtSecret: TEST_SECRET,
        jwtExpiresIn: '24h',
        loginRateLimiter: limiter,
      },
    });

    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ email: 'victim@example.com', password: 'wrong' });
      expect(res.status).toBe(401);
    }

    const blocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email: 'victim@example.com', password: 'wrong' });
    expect(blocked.status).toBe(429);
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);

    // Different IP still allowed
    const otherIp = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({ email: 'victim@example.com', password: 'wrong' });
    expect(otherIp.status).toBe(401);

    // Different email from same IP still allowed
    const otherEmail = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email: 'other@example.com', password: 'wrong' });
    expect(otherEmail.status).toBe(401);

    // After 60 seconds, window resets
    nowMs += 60_000;
    const afterWindow = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email: 'victim@example.com', password: 'wrong' });
    expect(afterWindow.status).toBe(401);
  });

  it('executes atomic Lua script in RedisRateLimiter and returns Retry-After seconds', async () => {
    const evalMock = vi
      .fn<RedisEvalClient['eval']>()
      .mockResolvedValueOnce([1, 0])
      .mockResolvedValueOnce([0, 42]);

    const limiter = new RedisRateLimiter({ eval: evalMock }, () => 1_700_000_000_000);

    expect(await limiter.consume('ratelimit:login:1.2.3.4:a@b.com', 10, 60)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(await limiter.consume('ratelimit:login:1.2.3.4:a@b.com', 10, 60)).toEqual({
      allowed: false,
      retryAfterSeconds: 42,
    });
    expect(evalMock).toHaveBeenCalledTimes(2);
    expect(evalMock.mock.calls[0]?.[2]).toBe('ratelimit:login:1.2.3.4:a@b.com');
  });
});

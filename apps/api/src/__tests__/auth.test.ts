import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { PublicUser } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import { signJwt, verifyJwt } from '../auth/jwt.js';
import { createRequireAuth, requireRole } from '../auth/middleware.js';
import { hashPassword } from '../auth/password.js';
import {
  DuplicateEmailError,
  type CreateUserInput,
  type StoredUser,
  type UserRepository,
} from '../auth/repository.js';

const TEST_JWT_SECRET = 'test-secret-key-with-at-least-32-characters';

class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, StoredUser>();

  create(input: CreateUserInput): Promise<PublicUser> {
    for (const existing of this.users.values()) {
      if (existing.email === input.email) {
        return Promise.reject(new DuplicateEmailError());
      }
    }
    const stored: StoredUser = {
      id: input.id,
      email: input.email,
      name: input.name,
      role: input.role,
      passwordHash: input.passwordHash,
      createdAt: '2026-12-27T05:00:00.000Z',
    };
    this.users.set(stored.id, stored);
    return Promise.resolve({
      id: stored.id,
      email: stored.email,
      name: stored.name,
      role: stored.role,
      createdAt: stored.createdAt,
    });
  }

  findByEmail(email: string): Promise<StoredUser | null> {
    for (const existing of this.users.values()) {
      if (existing.email === email) {
        return Promise.resolve(existing);
      }
    }
    return Promise.resolve(null);
  }

  findById(id: string): Promise<PublicUser | null> {
    const existing = this.users.get(id);
    if (!existing) {
      return Promise.resolve(null);
    }
    return Promise.resolve({
      id: existing.id,
      email: existing.email,
      name: existing.name,
      role: existing.role,
      createdAt: existing.createdAt,
    });
  }
}

function buildTestApp(users: UserRepository) {
  return createApp({
    checkPostgres: () => Promise.resolve(true),
    checkRedis: () => Promise.resolve(true),
    corsOrigins: ['http://localhost:3000'],
    bodyLimit: '10kb',
    auth: {
      users,
      jwtSecret: TEST_JWT_SECRET,
      jwtExpiresIn: '1h',
    },
  });
}

describe('M1 auth and roles', () => {
  it('signs up a fan user, ignores client-supplied role, and omits password hash', async () => {
    const users = new InMemoryUserRepository();
    const app = buildTestApp(users);

    const response = await request(app).post('/api/auth/signup').send({
      email: '  NewFan@Example.COM ',
      password: 'strong-password-1',
      name: 'Cricket Fan',
      role: 'admin',
    });

    expect(response.status).toBe(201);
    const body = response.body as { token: string; user: Record<string, unknown> };
    expect(typeof body.token).toBe('string');
    expect(body.user['email']).toBe('newfan@example.com');
    expect(body.user['name']).toBe('Cricket Fan');
    expect(body.user['role']).toBe('fan');
    expect(body.user['passwordHash']).toBeUndefined();
    expect(body.user['password_hash']).toBeUndefined();

    const claims = verifyJwt(body.token, TEST_JWT_SECRET);
    expect(claims?.role).toBe('fan');
  });

  it('rejects duplicate signup email with 409 and invalid payload with 400', async () => {
    const users = new InMemoryUserRepository();
    const app = buildTestApp(users);

    const first = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'strong-password-1',
      name: 'Fan One',
    });
    expect(first.status).toBe(201);

    const duplicate = await request(app).post('/api/auth/signup').send({
      email: 'FAN@example.com',
      password: 'another-password-1',
      name: 'Fan Two',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual({ error: 'Email already registered' });

    const invalid = await request(app).post('/api/auth/signup').send({
      email: 'not-an-email',
      password: 'short',
      name: '',
    });
    expect(invalid.status).toBe(400);
  });

  it('logs in valid users and rejects unknown email or wrong password with 401', async () => {
    const users = new InMemoryUserRepository();
    const app = buildTestApp(users);

    await request(app).post('/api/auth/signup').send({
      email: 'login@example.com',
      password: 'correct-horse-battery',
      name: 'Login Fan',
    });

    const ok = await request(app).post('/api/auth/login').send({
      email: 'LOGIN@example.com',
      password: 'correct-horse-battery',
    });
    expect(ok.status).toBe(200);
    const okBody = ok.body as { token: string; user: { role: string } };
    expect(okBody.user.role).toBe('fan');
    expect(verifyJwt(okBody.token, TEST_JWT_SECRET)?.email).toBe('login@example.com');

    const wrongPass = await request(app).post('/api/auth/login').send({
      email: 'login@example.com',
      password: 'wrong-password',
    });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body).toEqual({ error: 'Invalid email or password' });

    const missingUser = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'some-password',
    });
    expect(missingUser.status).toBe(401);
    expect(missingUser.body).toEqual({ error: 'Invalid email or password' });
  });

  it('enforces Bearer auth on /api/auth/me using current DB user state', async () => {
    const users = new InMemoryUserRepository();
    const app = buildTestApp(users);

    const signup = await request(app).post('/api/auth/signup').send({
      email: 'me@example.com',
      password: 'strong-password-1',
      name: 'Me Fan',
    });
    const { token, user } = signup.body as { token: string; user: PublicUser };

    const missing = await request(app).get('/api/auth/me');
    expect(missing.status).toBe(401);

    const badScheme = await request(app).get('/api/auth/me').set('Authorization', `Basic ${token}`);
    expect(badScheme.status).toBe(401);

    const valid = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(valid.status).toBe(200);
    expect(valid.body).toEqual({ user });

    // Token for a non-existent DB user must be rejected even if cryptographically valid.
    const orphanToken = signJwt({
      userId: crypto.randomUUID(),
      email: 'ghost@example.com',
      role: 'fan',
      secret: TEST_JWT_SECRET,
      expiresIn: '1h',
    });
    const orphan = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${orphanToken}`);
    expect(orphan.status).toBe(401);
  });

  it('enforces admin role on server and denies fans with 403', async () => {
    const users = new InMemoryUserRepository();
    const fan = await users.create({
      id: crypto.randomUUID(),
      email: 'fan-role@example.com',
      name: 'Regular Fan',
      passwordHash: await hashPassword('fan-password-123'),
      role: 'fan',
    });
    const admin = await users.create({
      id: crypto.randomUUID(),
      email: 'admin-role@example.com',
      name: 'Match Admin',
      passwordHash: await hashPassword('admin-password-123'),
      role: 'admin',
    });

    const app = express();
    app.post(
      '/admin-only',
      createRequireAuth(users, TEST_JWT_SECRET),
      requireRole('admin'),
      (_req, res) => {
        res.status(200).json({ allowed: true });
      },
    );

    const fanToken = signJwt({
      userId: fan.id,
      email: fan.email,
      role: 'fan',
      secret: TEST_JWT_SECRET,
      expiresIn: '1h',
    });
    const adminToken = signJwt({
      userId: admin.id,
      email: admin.email,
      role: 'admin',
      secret: TEST_JWT_SECRET,
      expiresIn: '1h',
    });

    const unauth = await request(app).post('/admin-only');
    expect(unauth.status).toBe(401);

    const forbidden = await request(app)
      .post('/admin-only')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ error: 'Forbidden' });

    const allowed = await request(app)
      .post('/admin-only')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ allowed: true });
  });

  it('rejects expired, tampered, wrong-secret, and alg=none JWTs', () => {
    const userId = crypto.randomUUID();
    const valid = signJwt({
      userId,
      email: 'fan@example.com',
      role: 'fan',
      secret: TEST_JWT_SECRET,
      expiresIn: '60s',
      nowSeconds: 1_000,
    });

    expect(verifyJwt(valid, TEST_JWT_SECRET, 1_059)?.sub).toBe(userId);
    expect(verifyJwt(valid, TEST_JWT_SECRET, 1_060)).toBeNull();
    expect(verifyJwt(valid, 'different-secret-with-at-least-32-chars', 1_010)).toBeNull();

    const parts = valid.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({
        sub: userId,
        email: 'fan@example.com',
        role: 'admin',
        iat: 1000,
        exp: 9999,
      }),
    ).toString('base64url');
    expect(
      verifyJwt(`${parts[0] ?? ''}.${forgedPayload}.${parts[2] ?? ''}`, TEST_JWT_SECRET, 1_010),
    ).toBeNull();

    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    );
    expect(
      verifyJwt(`${noneHeader}.${forgedPayload}.signature`, TEST_JWT_SECRET, 1_010),
    ).toBeNull();
  });
});

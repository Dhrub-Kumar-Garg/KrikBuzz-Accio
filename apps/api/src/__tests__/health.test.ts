import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadEnv } from '../env.js';

describe('createApp() and GET /api/health', () => {
  const defaultDeps = {
    corsOrigins: ['http://localhost:3000'],
    bodyLimit: '1kb',
  };

  it('returns 200 { status: "ok" } when Postgres and Redis probes succeed', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
    });

    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('returns 503 with dependency status when Postgres fails', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(false),
      checkRedis: () => Promise.resolve(true),
    });

    const response = await request(app).get('/api/health');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: 'error',
      checks: { postgres: 'error', redis: 'ok' },
    });
  });

  it('returns 503 when Redis probe throws', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.reject(new Error('redis down')),
    });

    const response = await request(app).get('/api/health');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: 'error',
      checks: { postgres: 'ok', redis: 'error' },
    });
  });

  it('applies configurable CORS allowlist', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
    });

    const allowed = await request(app).get('/api/health').set('Origin', 'http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const blocked = await request(app).get('/api/health').set('Origin', 'https://evil.example.com');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('enforces JSON body size limit and handles malformed JSON', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
    });

    const oversized = await request(app)
      .post('/api/does-not-matter')
      .send({ payload: 'x'.repeat(2048) });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ error: 'Request body too large' });

    const malformed = await request(app)
      .post('/api/does-not-matter')
      .set('Content-Type', 'application/json')
      .send('{broken');
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({ error: 'Malformed JSON body' });
  });

  it('returns 404 JSON envelope for unknown routes', async () => {
    const app = createApp({
      ...defaultDeps,
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
    });

    const response = await request(app).get('/api/unknown');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Not found' });
  });
});

describe('loadEnv()', () => {
  it('fails fast in production when required variables are missing', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(
      /Missing required production environment variables/,
    );
  });

  it('rejects wildcard CORS and short JWT secret in production', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'short-secret',
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'strong-admin-password',
        LLM_PROVIDER: 'gemini',
        LLM_API_KEY: 'test-key',
        LLM_MODEL: 'gemini-2.0-flash',
        CORS_ORIGIN: 'https://app.example.com',
      }),
    ).toThrow(/JWT_SECRET must be at least 32 characters/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        JWT_SECRET: 'a'.repeat(32),
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'strong-admin-password',
        LLM_PROVIDER: 'gemini',
        LLM_API_KEY: 'test-key',
        LLM_MODEL: 'gemini-2.0-flash',
        CORS_ORIGIN: '*',
      }),
    ).toThrow(/CORS_ORIGIN must not contain "\*"/);
  });
});

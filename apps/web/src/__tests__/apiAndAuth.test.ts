import { describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@krikbuzz/shared';
import { ApiError, KrikbuzzApiClient } from '../lib/api';
import {
  AUTH_TOKEN_STORAGE_KEY,
  validateSessionWithMe,
  type TokenStorage,
} from '../lib/authSession';

function createMemoryStorage(initial: Record<string, string> = {}): TokenStorage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

const SAMPLE_USER: PublicUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'fan@example.com',
  name: 'Riya',
  role: 'fan',
  createdAt: '2026-12-27T06:00:00.000Z',
};

describe('KrikbuzzApiClient', () => {
  it('validates typed responses and forwards Authorization bearer headers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/health')) {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      }
      if (url.endsWith('/api/auth/me')) {
        const authHeader = (init?.headers as Record<string, string>)['Authorization'];
        expect(authHeader).toBe('Bearer jwt-token-1');
        return Promise.resolve(
          new Response(JSON.stringify({ user: SAMPLE_USER }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'Not found' }), { status: 404 }));
    });

    const api = new KrikbuzzApiClient({
      baseUrl: 'https://api.example.com/',
      fetchImpl: fetchMock,
      getToken: () => 'jwt-token-1',
    });

    const health = await api.getHealth();
    expect(health).toEqual({ status: 'ok' });

    const me = await api.getMe();
    expect(me.user.email).toBe('fan@example.com');
  });

  it('throws ApiError with Retry-After on 429 and rejects invalid JSON shapes', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Slow down' }), {
          status: 429,
          headers: { 'Retry-After': '7' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'unexpected' }), { status: 200 }),
      );

    const api = new KrikbuzzApiClient({
      baseUrl: 'http://localhost:4000',
      fetchImpl: fetchMock,
    });

    await expect(api.getHealth()).rejects.toMatchObject({
      name: 'ApiError',
      status: 429,
      message: 'Slow down',
      retryAfterSeconds: 7,
    });

    await expect(api.getHealth()).rejects.toBeInstanceOf(ApiError);
  });
});

describe('validateSessionWithMe', () => {
  it('returns unauthenticated without calling /me when no token is stored', async () => {
    const getMe = vi.fn<KrikbuzzApiClient['getMe']>();
    const result = await validateSessionWithMe({ getMe }, createMemoryStorage());

    expect(result).toEqual({ status: 'unauthenticated', token: null, user: null });
    expect(getMe).not.toHaveBeenCalled();
  });

  it('hydrates user when /me succeeds and clears token on 401', async () => {
    const storage = createMemoryStorage({ [AUTH_TOKEN_STORAGE_KEY]: 'valid-jwt' });
    const okGetMe = vi
      .fn<KrikbuzzApiClient['getMe']>()
      .mockResolvedValueOnce({ user: SAMPLE_USER });

    const okResult = await validateSessionWithMe({ getMe: okGetMe }, storage);
    expect(okResult).toEqual({
      status: 'authenticated',
      token: 'valid-jwt',
      user: SAMPLE_USER,
    });
    expect(storage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('valid-jwt');

    const badGetMe = vi
      .fn<KrikbuzzApiClient['getMe']>()
      .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
    const badResult = await validateSessionWithMe({ getMe: badGetMe }, storage);
    expect(badResult).toEqual({ status: 'unauthenticated', token: null, user: null });
    expect(storage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('keeps stored token across transient network/5xx errors', async () => {
    const storage = createMemoryStorage({ [AUTH_TOKEN_STORAGE_KEY]: 'still-saved' });
    const failingGetMe = vi
      .fn<KrikbuzzApiClient['getMe']>()
      .mockRejectedValueOnce(new ApiError(503, 'Service unavailable'));

    const result = await validateSessionWithMe({ getMe: failingGetMe }, storage);
    expect(result.status).toBe('error');
    expect(storage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('still-saved');
  });
});

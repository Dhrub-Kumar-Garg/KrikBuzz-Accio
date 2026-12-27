import type { PublicUser } from '@krikbuzz/shared';
import { ApiError, type KrikbuzzApiClient } from './api';

export const AUTH_TOKEN_STORAGE_KEY = 'krikbuzz.auth.token';

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function getBrowserTokenStorage(): TokenStorage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredToken(
  storage: TokenStorage | null = getBrowserTokenStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredToken(
  token: string,
  storage: TokenStorage | null = getBrowserTokenStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function clearStoredToken(storage: TokenStorage | null = getBrowserTokenStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

export type SessionValidationResult =
  | { status: 'authenticated'; token: string; user: PublicUser }
  | { status: 'unauthenticated'; token: null; user: null }
  | { status: 'error'; token: string; user: null; error: string };

/**
 * Validates a stored bearer token against `GET /api/auth/me`.
 * Clears the token strictly on 401/403; retains it across transient network/5xx errors.
 */
export async function validateSessionWithMe(
  api: Pick<KrikbuzzApiClient, 'getMe'>,
  storage: TokenStorage | null,
  signal?: AbortSignal,
): Promise<SessionValidationResult> {
  const token = readStoredToken(storage);
  if (!token) {
    return { status: 'unauthenticated', token: null, user: null };
  }

  try {
    const me = await api.getMe(signal ? { token, signal } : { token });
    return { status: 'authenticated', token, user: me.user };
  } catch (error: unknown) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      clearStoredToken(storage);
      return { status: 'unauthenticated', token: null, user: null };
    }
    const message = error instanceof Error ? error.message : 'Unable to verify session';
    return { status: 'error', token, user: null, error: message };
  }
}

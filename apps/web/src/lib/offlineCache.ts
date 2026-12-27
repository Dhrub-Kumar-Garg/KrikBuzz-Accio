import { z } from 'zod';
import { matchSnapshotSchema, type MatchSnapshot } from './api';

export const OFFLINE_SCORECARD_PREFIX = 'krikbuzz.scorecard.cache.';

export interface ScorecardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CachedScorecardRecord {
  savedAtIso: string;
  snapshot: MatchSnapshot;
}

const cachedScorecardRecordSchema: z.ZodType<CachedScorecardRecord> = z.object({
  savedAtIso: z.string().datetime(),
  snapshot: matchSnapshotSchema,
});

export type CacheBucket = 'shell' | 'scorecard' | 'none';

const PUBLIC_MATCH_SNAPSHOT_RE = /^\/api\/matches\/[a-zA-Z0-9_-]+$/;

/**
 * Pure cache-policy helper mirroring `public/sw.js`.
 * Strictly refuses all non-GET requests, auth endpoints, and Authorization-bearing requests.
 */
export function classifyCacheRequest(
  method: string,
  urlOrPath: string,
  hasAuthorizationHeader: boolean,
): CacheBucket {
  if (method.toUpperCase() !== 'GET') {
    return 'none';
  }
  if (hasAuthorizationHeader) {
    return 'none';
  }

  let pathname: string;
  try {
    const parsed = new URL(urlOrPath, 'http://localhost');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'none';
    }
    pathname = parsed.pathname;
  } catch {
    return 'none';
  }

  if (pathname.startsWith('/api/auth')) {
    return 'none';
  }
  if (pathname === '/ws' || pathname.startsWith('/ws/')) {
    return 'none';
  }
  if (pathname === '/api/health' || pathname === '/api/stats') {
    return 'none';
  }
  if (PUBLIC_MATCH_SNAPSHOT_RE.test(pathname)) {
    return 'scorecard';
  }
  if (
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/offline.html'
  ) {
    return 'shell';
  }
  return 'none';
}

export function getBrowserScorecardStorage(): ScorecardStorage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function writeCachedScorecard(
  matchId: string,
  snapshot: MatchSnapshot,
  savedAtIso: string = new Date().toISOString(),
  storage: ScorecardStorage | null = getBrowserScorecardStorage(),
): void {
  if (!storage) return;
  try {
    const record: CachedScorecardRecord = { savedAtIso, snapshot };
    storage.setItem(`${OFFLINE_SCORECARD_PREFIX}${matchId}`, JSON.stringify(record));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

export function readCachedScorecard(
  matchId: string,
  storage: ScorecardStorage | null = getBrowserScorecardStorage(),
): CachedScorecardRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${OFFLINE_SCORECARD_PREFIX}${matchId}`);
    if (!raw) return null;
    const json = JSON.parse(raw) as unknown;
    const parsed = cachedScorecardRecordSchema.safeParse(json);
    if (!parsed.success) {
      storage.removeItem(`${OFFLINE_SCORECARD_PREFIX}${matchId}`);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * Formats cached timestamp strictly as `Offline, last updated HH:MM` (24-hour local time).
 */
export function formatOfflineUpdatedLabel(savedAtIso: string | null): string {
  if (!savedAtIso) {
    return 'Offline';
  }
  const date = new Date(savedAtIso);
  if (Number.isNaN(date.getTime())) {
    return 'Offline';
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `Offline, last updated ${hh}:${mm}`;
}

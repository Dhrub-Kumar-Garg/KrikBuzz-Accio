import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MatchRoster } from '@krikbuzz/shared';
import { ApiError, type MatchSnapshot } from '../lib/api';
import {
  MatchConnection,
  type NetworkMonitor,
  type TimerScheduler,
  type WebSocketLike,
} from '../lib/matchConnection';
import {
  classifyCacheRequest,
  formatOfflineUpdatedLabel,
  OFFLINE_SCORECARD_PREFIX,
  readCachedScorecard,
  writeCachedScorecard,
  type ScorecardStorage,
} from '../lib/offlineCache';

function makeMemoryStorage(): ScorecardStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeTeam(name: string, shortName: string) {
  return {
    name,
    shortName,
    players: Array.from({ length: 11 }, (_v, idx) => ({
      name: `${shortName} Player ${String(idx + 1)}`,
      role: idx < 5 ? ('batter' as const) : ('bowler' as const),
      isBowler: idx >= 5,
    })),
  };
}

const ROSTER: MatchRoster = {
  teamA: makeTeam('Mumbai Mariners', 'MUM'),
  teamB: makeTeam('Bengaluru Bolts', 'BLR'),
};

function makeSnapshot(latestSeq: number, runs: number): MatchSnapshot {
  return {
    match: {
      id: 'demo',
      name: 'Demo Match',
      teamA: 'Mumbai Mariners',
      teamB: 'Bengaluru Bolts',
      status: 'live',
      totalOvers: 5,
      cycle: 1,
      currentInnings: 1,
      currentOver: 1,
      latestSeq,
      scoreboard: {
        innings: 1,
        runs,
        wickets: 1,
        legalBalls: 4,
        overs: '0.4',
        runRate: 12,
        target: null,
      },
      createdAt: '2026-12-27T06:00:00.000Z',
    },
    roster: ROSTER,
    scorecard: {
      scoreboard: {
        innings: 1,
        runs,
        wickets: 1,
        legalBalls: 4,
        overs: '0.4',
        runRate: 12,
        target: null,
      },
      innings: [],
      result: null,
    },
  };
}

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {}

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  close(): void {
    this.readyState = 3;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('PWA cache rules & offline scorecard', () => {
  it('never caches auth endpoints, Authorization headers, mutations, or live endpoints', () => {
    expect(classifyCacheRequest('GET', '/api/matches/demo', false)).toBe('scorecard');
    expect(classifyCacheRequest('GET', 'https://api.example.com/api/matches/demo', false)).toBe(
      'scorecard',
    );
    expect(classifyCacheRequest('GET', '/_next/static/chunks/app.js', false)).toBe('shell');
    expect(classifyCacheRequest('GET', '/icons/icon-192.png', false)).toBe('shell');
    expect(classifyCacheRequest('GET', '/manifest.webmanifest', false)).toBe('shell');

    // Strict exclusions:
    expect(classifyCacheRequest('GET', '/api/matches/demo', true)).toBe('none');
    expect(classifyCacheRequest('GET', '/api/auth/me', false)).toBe('none');
    expect(classifyCacheRequest('POST', '/api/auth/login', false)).toBe('none');
    expect(classifyCacheRequest('POST', '/api/auth/signup', false)).toBe('none');
    expect(classifyCacheRequest('POST', '/api/matches/demo/chat', false)).toBe('none');
    expect(classifyCacheRequest('GET', '/api/matches/demo/predictions/me', false)).toBe('none');
    expect(classifyCacheRequest('GET', '/api/matches/demo/chat', false)).toBe('none');
    expect(classifyCacheRequest('POST', '/api/matches/demo/ask', false)).toBe('none');
    expect(classifyCacheRequest('POST', '/api/matches/demo/simulate', false)).toBe('none');
    expect(classifyCacheRequest('GET', '/api/stats', false)).toBe('none');
    expect(classifyCacheRequest('GET', '/api/health', false)).toBe('none');
    expect(classifyCacheRequest('GET', '/ws?matchId=demo', false)).toBe('none');
  });

  it('persists, validates, and rejects corrupt cached scorecards and formats HH:MM', () => {
    const storage = makeMemoryStorage();
    const snap = makeSnapshot(12, 34);
    const savedAt = new Date(2026, 11, 27, 9, 5, 0).toISOString();

    writeCachedScorecard('demo', snap, savedAt, storage);
    const loaded = readCachedScorecard('demo', storage);
    expect(loaded?.snapshot.match.latestSeq).toBe(12);
    expect(formatOfflineUpdatedLabel(loaded?.savedAtIso ?? null)).toBe(
      'Offline, last updated 09:05',
    );

    // Corrupt entry is cleared instead of throwing or returning bad data.
    storage.setItem(`${OFFLINE_SCORECARD_PREFIX}bad`, '{"token":"secret"}');
    expect(readCachedScorecard('bad', storage)).toBeNull();
    expect(storage.getItem(`${OFFLINE_SCORECARD_PREFIX}bad`)).toBeNull();
  });

  it('opens cached scorecard strictly as offline (never live), then switches to live when back online', async () => {
    const storage = makeMemoryStorage();
    const cachedAt = '2026-12-27T08:15:00.000Z';
    writeCachedScorecard('demo', makeSnapshot(8, 22), cachedAt, storage);

    let online = false;
    const handlers: { onOnline?: () => void; onOffline?: () => void } = {};
    const network: NetworkMonitor = {
      isOnline: () => online,
      subscribe: (h) => {
        handlers.onOnline = h.onOnline;
        handlers.onOffline = h.onOffline;
        return () => undefined;
      },
    };

    const sockets: FakeSocket[] = [];
    const getMatchSnapshot = vi.fn().mockResolvedValue(makeSnapshot(10, 30));

    const conn = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot,
        getChatMessages: () => Promise.resolve({ messages: [] }),
        getSummaries: () => Promise.resolve({ summaries: [] }),
        getLeaderboard: () => Promise.resolve({ leaderboard: [] }),
      },
      buildWsUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      network,
      scorecardCache: {
        read: (id) => readCachedScorecard(id, storage),
        write: (id, snap, iso) => {
          writeCachedScorecard(id, snap, iso, storage);
        },
      },
      onStateChange: () => undefined,
    });

    conn.start();
    // Offline on launch: cached scorecard displayed as offline, never live.
    expect(conn.getState().snapshotLoaded).toBe(true);
    expect(conn.getState().isShowingCachedData).toBe(true);
    expect(conn.getState().connectionState).toBe('offline');
    expect(conn.getState().scorecard?.scoreboard.runs).toBe(22);
    expect(conn.getState().cachedAtIso).toBe(cachedAt);
    expect(sockets).toHaveLength(0);

    // Coming back online fetches live snapshot and clears cached flag.
    online = true;
    handlers.onOnline?.();
    await flushMicrotasks();

    expect(getMatchSnapshot).toHaveBeenCalledTimes(1);
    expect(conn.getState().isShowingCachedData).toBe(false);
    expect(conn.getState().scorecard?.scoreboard.runs).toBe(30);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('ws://test/ws?matchId=demo&since=10');

    sockets[0]?.triggerOpen();
    expect(conn.getState().connectionState).toBe('live');

    conn.stop();
  });

  it('stays offline (not reconnecting) in airplane mode when navigator.onLine stays true', async () => {
    const storage = makeMemoryStorage();
    const cachedAt = '2026-12-27T08:15:00.000Z';
    writeCachedScorecard('demo', makeSnapshot(8, 22), cachedAt, storage);

    const scheduled: (() => void)[] = [];
    const timers: TimerScheduler = {
      setTimeout: (fn) => {
        scheduled.push(fn);
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => undefined,
    };

    const getMatchSnapshot = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(503, 'Offline: showing cached scorecard'))
      .mockResolvedValueOnce(makeSnapshot(10, 30));

    const sockets: FakeSocket[] = [];
    const observed: string[] = [];

    const conn = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot,
        getChatMessages: () => Promise.resolve({ messages: [] }),
        getSummaries: () => Promise.resolve({ summaries: [] }),
        getLeaderboard: () => Promise.resolve({ leaderboard: [] }),
      },
      buildWsUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      network: {
        isOnline: () => true,
        subscribe: () => () => undefined,
      },
      timers,
      scorecardCache: {
        read: (id) => readCachedScorecard(id, storage),
        write: (id, snap, iso) => {
          writeCachedScorecard(id, snap, iso, storage);
        },
      },
      onStateChange: (next) => {
        observed.push(next.connectionState);
      },
    });

    conn.start();
    await flushMicrotasks();

    // Must show offline with cached scorecard, never flip back to reconnecting.
    expect(conn.getState().connectionState).toBe('offline');
    expect(conn.getState().isShowingCachedData).toBe(true);
    expect(observed).not.toContain('reconnecting');
    expect(scheduled).toHaveLength(1);

    // Quiet background retry automatically recovers once airplane mode turns off.
    scheduled.shift()?.();
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);
    sockets[0]?.triggerOpen();
    expect(conn.getState().connectionState).toBe('live');
    expect(conn.getState().isShowingCachedData).toBe(false);

    conn.stop();
  });

  it('transitions to offline after repeated WS drops even if navigator.onLine stays true', async () => {
    const scheduled: (() => void)[] = [];
    const timers: TimerScheduler = {
      setTimeout: (fn) => {
        scheduled.push(fn);
        return scheduled.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => undefined,
    };

    const sockets: FakeSocket[] = [];
    const conn = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot: vi.fn().mockResolvedValue(makeSnapshot(10, 30)),
        getChatMessages: () => Promise.resolve({ messages: [] }),
        getSummaries: () => Promise.resolve({ summaries: [] }),
        getLeaderboard: () => Promise.resolve({ leaderboard: [] }),
      },
      buildWsUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      network: {
        isOnline: () => true,
        subscribe: () => () => undefined,
      },
      timers,
      onStateChange: () => undefined,
    });

    conn.start();
    await flushMicrotasks();
    sockets[0]?.triggerOpen();
    expect(conn.getState().connectionState).toBe('live');

    // First two drops show brief reconnecting; third drop reports offline cleanly.
    sockets[0]?.onclose?.();
    expect(conn.getState().connectionState).toBe('reconnecting');
    scheduled.shift()?.();
    sockets[1]?.onclose?.();
    expect(conn.getState().connectionState).toBe('reconnecting');
    scheduled.shift()?.();
    sockets[2]?.onclose?.();
    expect(conn.getState().connectionState).toBe('offline');
    expect(scheduled).toHaveLength(1);

    // Recover automatically when connectivity returns.
    scheduled.shift()?.();
    sockets[3]?.triggerOpen();
    expect(conn.getState().connectionState).toBe('live');

    conn.stop();
  });

  it('ships valid PNG icons with exact manifest dimensions and service worker file', () => {
    const publicDir = path.resolve(import.meta.dirname, '../../public');
    expect(fs.existsSync(path.join(publicDir, 'sw.js'))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, 'offline.html'))).toBe(true);

    const expected: [string, number][] = [
      ['icons/icon-192.png', 192],
      ['icons/icon-512.png', 512],
      ['icons/icon-512-maskable.png', 512],
      ['icons/apple-touch-icon.png', 180],
    ];
    for (const [rel, size] of expected) {
      const buf = fs.readFileSync(path.join(publicDir, rel));
      // PNG signature bytes.
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(buf.readUInt32BE(20)).toBe(size);
    }
  });
});

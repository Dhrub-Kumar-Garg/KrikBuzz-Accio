import { describe, expect, it, vi } from 'vitest';
import type { MatchRoster } from '@krikbuzz/shared';
import type { MatchSnapshot } from '../lib/api';
import { MatchConnection, type WebSocketLike } from '../lib/matchConnection';
import {
  LOW_DATA_STORAGE_KEY,
  readLowDataPreference,
  writeLowDataPreference,
  type KeyValueStorage,
} from '../lib/preferences';

function makeMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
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

function makeSnapshot(): MatchSnapshot {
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
      latestSeq: 5,
      scoreboard: {
        innings: 1,
        runs: 10,
        wickets: 0,
        legalBalls: 5,
        overs: '0.5',
        runRate: 12,
        target: null,
      },
      createdAt: '2026-12-27T06:00:00.000Z',
    },
    roster: ROSTER,
    scorecard: {
      scoreboard: {
        innings: 1,
        runs: 10,
        wickets: 0,
        legalBalls: 5,
        overs: '0.5',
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

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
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

describe('low-data mode', () => {
  it('persists and reads low-data mode preference safely', () => {
    const storage = makeMemoryStorage();
    expect(readLowDataPreference(storage)).toBe(false);
    writeLowDataPreference(true, storage);
    expect(storage.getItem(LOW_DATA_STORAGE_KEY)).toBe('true');
    expect(readLowDataPreference(storage)).toBe(true);
    writeLowDataPreference(false, storage);
    expect(readLowDataPreference(storage)).toBe(false);
  });

  it('skips loading chat on initial connect and ignores WS chat frames while low-data is active, then loads chat when disabled', async () => {
    let lowData = true;
    const sockets: FakeSocket[] = [];
    const getChatMessages = vi.fn().mockResolvedValue({
      messages: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          matchId: 'demo',
          userId: '11111111-1111-4111-8111-111111111111',
          userName: 'Fan',
          text: 'Hello',
          createdAt: '2026-12-27T06:00:00.000Z',
        },
      ],
    });

    const conn = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
        getChatMessages,
        getSummaries: vi.fn().mockResolvedValue({ summaries: [] }),
        getLeaderboard: vi.fn().mockResolvedValue({ leaderboard: [] }),
      },
      buildWsUrl: (id, since) => `ws://test/ws?matchId=${id}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      network: { isOnline: () => true, subscribe: () => () => undefined },
      shouldLoadChat: () => !lowData,
      onStateChange: () => undefined,
    });

    conn.start();
    await flushMicrotasks();
    sockets[0]?.triggerOpen();

    expect(getChatMessages).not.toHaveBeenCalled();

    sockets[0]?.triggerMessage({
      type: 'chat',
      message: {
        id: '33333333-3333-4222-8222-222222222222',
        matchId: 'demo',
        userId: '11111111-1111-4111-8111-111111111111',
        userName: 'Fan 2',
        text: 'Ignored during low-data',
        createdAt: '2026-12-27T06:01:00.000Z',
      },
    });
    expect(conn.getState().chatMessages).toHaveLength(0);

    lowData = false;
    conn.refreshChat();
    await flushMicrotasks();
    expect(getChatMessages).toHaveBeenCalledTimes(1);
    expect(conn.getState().chatMessages).toHaveLength(1);

    conn.stop();
  });
});

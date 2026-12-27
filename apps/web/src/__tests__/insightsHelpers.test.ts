import { describe, expect, it, vi } from 'vitest';
import type { Ball, MatchRoster, WsBallMessage } from '@krikbuzz/shared';
import type { MatchSnapshot } from '../lib/api';
import {
  buildAwaySummary,
  computeFanCallSplit,
  computePairedInningsMomentum,
  selectDelayedSnapshot,
} from '../lib/insightsHelpers';
import {
  MatchConnection,
  type NetworkMonitor,
  type TimerScheduler,
  type WebSocketLike,
} from '../lib/matchConnection';

function makeBall(overrides: Partial<Ball> & { seq: number }): Ball {
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Karthik Shetty',
    runsOffBat: 1,
    extras: 0,
    extraType: 'none',
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: null,
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: 1,
      runs: 1,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 6,
      target: null,
    },
    ...overrides,
  };
}

function makeWsBall(seq: number, overrides: Partial<Ball> = {}): WsBallMessage {
  return {
    type: 'ball',
    ...makeBall({ seq, ...overrides }),
    server_ts: '2026-12-27T06:00:00.000Z',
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

function makeSnapshot(latestSeq: number): MatchSnapshot {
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
        runs: 10,
        wickets: 0,
        legalBalls: 3,
        overs: '0.3',
        runRate: 20,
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
        legalBalls: 3,
        overs: '0.3',
        runRate: 20,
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

class FakeTimers implements TimerScheduler {
  private nextId = 1;
  readonly scheduled: { id: number; delayMs: number; fn: () => void }[] = [];

  setTimeout = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId;
    this.nextId += 1;
    this.scheduled.push({ id, delayMs: ms, fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimeout = (handle: ReturnType<typeof setTimeout>): void => {
    const targetId = handle as unknown as number;
    const idx = this.scheduled.findIndex((item) => item.id === targetId);
    if (idx !== -1) this.scheduled.splice(idx, 1);
  };

  runNext(): number | null {
    const next = this.scheduled.shift();
    if (!next) return null;
    next.fn();
    return next.delayMs;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('insightsHelpers', () => {
  it('summarises missed runs, wickets, and boundaries for while-you-were-away', () => {
    const summary = buildAwaySummary(10, [
      makeBall({ seq: 11, runsOffBat: 4, totalRuns: 4 }),
      makeBall({ seq: 12, runsOffBat: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled' }),
      makeBall({ seq: 13, runsOffBat: 6, totalRuns: 6 }),
      makeBall({ seq: 14, runsOffBat: 1, extras: 1, extraType: 'noball', totalRuns: 2 }),
    ]);

    expect(summary).toEqual({
      fromSeq: 10,
      toSeq: 14,
      firstMissedSeq: 11,
      ballCount: 4,
      runs: 12,
      wickets: 1,
      fours: 1,
      sixes: 1,
      boundaries: 2,
    });
  });

  it('selects TV-delayed snapshots consistently and reports buffering when history is younger than delay', () => {
    const history = [
      { atMs: 1000, value: 'v1' },
      { atMs: 12_000, value: 'v2' },
      { atMs: 25_000, value: 'v3' },
    ];
    expect(selectDelayedSnapshot(history, 0, 26_000, 'live')).toEqual({
      value: 'live',
      isBuffering: false,
    });
    expect(selectDelayedSnapshot(history, 10, 26_000, 'live')).toEqual({
      value: 'v2',
      isBuffering: false,
    });
    expect(selectDelayedSnapshot(history, 30, 26_000, 'live')).toEqual({
      value: 'v1',
      isBuffering: true,
    });
  });

  it('pairs runs and wickets per over across both innings and computes fan call percentages', () => {
    const paired = computePairedInningsMomentum([
      makeBall({ seq: 1, innings: 1, over: 1, runsOffBat: 4, totalRuns: 4 }),
      makeBall({ seq: 2, innings: 1, over: 1, runsOffBat: 0, totalRuns: 0, isWicket: true }),
      makeBall({ seq: 3, innings: 2, over: 1, runsOffBat: 6, totalRuns: 6 }),
      makeBall({ seq: 4, innings: 2, over: 2, runsOffBat: 2, totalRuns: 2 }),
    ]);
    expect(paired).toEqual([
      { over: 1, inn1Runs: 4, inn1Wickets: 1, inn2Runs: 6, inn2Wickets: 0 },
      { over: 2, inn1Runs: null, inn1Wickets: 0, inn2Runs: 2, inn2Wickets: 0 },
    ]);

    expect(
      computeFanCallSplit({
        cycle: 1,
        innings: 1,
        over: 1,
        total: 4,
        counts: { '0-5': 1, '6-10': 2, '11+': 1 },
      }),
    ).toEqual([
      { bucket: '0-5', count: 1, pct: 25 },
      { bucket: '6-10', count: 2, pct: 50 },
      { bucket: '11+', count: 1, pct: 25 },
    ]);
  });

  it('simulates 10s lost network, reconnects with since=lastSeq, and populates awaySummary from replay', async () => {
    const sockets: FakeSocket[] = [];
    const timers = new FakeTimers();
    const network: NetworkMonitor = {
      isOnline: () => true,
      subscribe: () => () => undefined,
    };
    const getMatchSnapshot = vi.fn().mockResolvedValue(makeSnapshot(10));

    const conn = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot,
        getChatMessages: () => Promise.resolve({ messages: [] }),
        getSummaries: () => Promise.resolve({ summaries: [] }),
        getLeaderboard: () => Promise.resolve({ leaderboard: [] }),
      },
      buildWsUrl: (matchId, since) => `ws://test/ws?matchId=${matchId}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const sock = new FakeSocket(url);
        sockets.push(sock);
        return sock;
      },
      network,
      timers,
      onStateChange: () => undefined,
    });

    conn.start();
    await flushMicrotasks();
    sockets[0]?.triggerOpen();
    expect(conn.getState().connectionState).toBe('live');

    conn.simulateLostNetwork(10_000);
    expect(conn.getState().connectionState).toBe('offline');
    expect(conn.getState().awayFromSeq).toBe(10);

    // 10s elapses -> reconnects with since=10.
    expect(timers.runNext()).toBe(10_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.url).toBe('ws://test/ws?matchId=demo&since=10');

    sockets[1]?.triggerOpen();
    sockets[1]?.triggerMessage(makeWsBall(11, { runsOffBat: 4, totalRuns: 4 }));
    sockets[1]?.triggerMessage(makeWsBall(12, { runsOffBat: 0, totalRuns: 0, isWicket: true }));
    sockets[1]?.triggerMessage(makeWsBall(13, { runsOffBat: 6, totalRuns: 6 }));

    expect(conn.getState().awaySummary).toEqual({
      fromSeq: 10,
      toSeq: 13,
      firstMissedSeq: 11,
      ballCount: 3,
      runs: 10,
      wickets: 1,
      fours: 1,
      sixes: 1,
      boundaries: 2,
    });

    // End replay capture window -> summary remains visible, awayFromSeq clears.
    expect(timers.runNext()).toBe(2500);
    expect(conn.getState().awayFromSeq).toBeNull();
    expect(conn.getState().awaySummary?.ballCount).toBe(3);

    conn.stop();
  });
});

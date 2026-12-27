import { describe, expect, it, vi } from 'vitest';
import type {
  Ball,
  ChatMessage,
  InningsSummary,
  MatchRoster,
  WsBallMessage,
  WsOverScoredMessage,
} from '@krikbuzz/shared';
import type { MatchSnapshot } from '../lib/api';
import {
  computeReconnectDelayMs,
  MatchConnection,
  RECONNECT_MAX_DELAY_MS,
  type NetworkMonitor,
  type TimerScheduler,
  type WebSocketLike,
} from '../lib/matchConnection';
import { createInitialMatchState, matchReducer, type MatchState } from '../lib/matchState';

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

const SAMPLE_ROSTER: MatchRoster = {
  teamA: makeTeam('Mumbai Mariners', 'MM'),
  teamB: makeTeam('Bengaluru Bolts', 'BB'),
};

function makeSnapshot(cycle: number, latestSeq: number, runs = 10): MatchSnapshot {
  return {
    match: {
      id: 'demo',
      name: 'Demo Match',
      teamA: 'Mumbai Mariners',
      teamB: 'Bengaluru Bolts',
      status: 'live',
      totalOvers: 5,
      cycle,
      currentInnings: 1,
      currentOver: 1,
      latestSeq,
      scoreboard: {
        innings: 1,
        runs,
        wickets: 0,
        legalBalls: Math.min(latestSeq, 6),
        overs: `0.${String(Math.min(latestSeq, 5))}`,
        runRate: 6,
        target: null,
      },
      createdAt: '2026-12-27T06:00:00.000Z',
    },
    roster: SAMPLE_ROSTER,
    scorecard: {
      scoreboard: {
        innings: 1,
        runs,
        wickets: 0,
        legalBalls: Math.min(latestSeq, 6),
        overs: `0.${String(Math.min(latestSeq, 5))}`,
        runRate: 6,
        target: null,
      },
      innings: [],
      result: null,
    },
  };
}

function makeBall(
  cycle: number,
  seq: number,
  runsOffBat = 1,
  commentary: string | null = null,
): Ball {
  return {
    seq,
    matchId: 'demo',
    cycle,
    innings: 1,
    over: 1,
    ballInOver: ((seq - 1) % 6) + 1,
    legalBall: true,
    batter: 'MM Player 1',
    bowler: 'BB Player 6',
    runsOffBat,
    extras: 0,
    extraType: 'none',
    totalRuns: runsOffBat,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary,
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: 1,
      runs: runsOffBat,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 6,
      target: null,
    },
  };
}

function makeWsBall(
  cycle: number,
  seq: number,
  runsOffBat = 1,
  commentary: string | null = null,
): WsBallMessage {
  return {
    type: 'ball',
    ...makeBall(cycle, seq, runsOffBat, commentary),
    server_ts: '2026-12-27T06:00:00.000Z',
  };
}

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {}

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  triggerClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  close(): void {
    this.closed = true;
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
    if (idx !== -1) {
      this.scheduled.splice(idx, 1);
    }
  };

  runNext(): number | null {
    const entry = this.scheduled.shift();
    if (!entry) return null;
    entry.fn();
    return entry.delayMs;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('computeReconnectDelayMs', () => {
  it('applies exponential backoff with jitter and caps strictly at 15s', () => {
    expect(computeReconnectDelayMs(0, () => 0)).toBe(500);
    expect(computeReconnectDelayMs(0, () => 1)).toBe(1000);
    expect(computeReconnectDelayMs(1, () => 1)).toBe(2000);
    expect(computeReconnectDelayMs(2, () => 1)).toBe(4000);
    expect(computeReconnectDelayMs(3, () => 1)).toBe(8000);
    expect(computeReconnectDelayMs(4, () => 1)).toBe(RECONNECT_MAX_DELAY_MS);
    expect(computeReconnectDelayMs(20, () => 0)).toBe(7500);
    expect(computeReconnectDelayMs(20, () => 1)).toBe(RECONNECT_MAX_DELAY_MS);
  });
});

describe('matchReducer', () => {
  it('dedupes balls by seq, patches commentary (including buffered commentary), and handles over_scored, chat, and summaries', () => {
    let state = matchReducer(createInitialMatchState('demo'), {
      type: 'SNAPSHOT_LOADED',
      snapshot: makeSnapshot(1, 10, 12),
    });

    // Commentary arriving slightly before the ball is buffered and applied when the ball arrives.
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: {
        type: 'commentary',
        matchId: 'demo',
        seq: 11,
        commentary: 'Driven through cover for four.',
      },
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: makeWsBall(1, 11, 4, null),
    });
    // Duplicate seq 11 is ignored.
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: makeWsBall(1, 11, 6, null),
    });
    expect(state.balls).toHaveLength(1);
    expect(state.balls[0]?.runsOffBat).toBe(4);
    expect(state.balls[0]?.commentary).toBe('Driven through cover for four.');

    // Direct commentary patch on an existing ball.
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: makeWsBall(1, 12, 1, null),
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: {
        type: 'commentary',
        matchId: 'demo',
        seq: 12,
        commentary: 'Tapped to mid-on for a single.',
      },
    });
    expect(state.balls[1]?.commentary).toBe('Tapped to mid-on for a single.');

    const overScored: WsOverScoredMessage = {
      type: 'over_scored',
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      totalRuns: 9,
      actualBucket: '6-10',
      scoredCount: 3,
      voidedCount: 0,
    };
    state = matchReducer(state, { type: 'WS_MESSAGE', message: overScored });
    expect(state.lastOverScored).toEqual(overScored);
    expect(state.overScoredEvents).toHaveLength(1);

    const chatMsg: ChatMessage = {
      id: '22222222-2222-4222-8222-222222222222',
      matchId: 'demo',
      userId: '11111111-1111-4111-8111-111111111111',
      userName: 'Riya',
      text: 'Strong start',
      createdAt: '2026-12-27T06:01:00.000Z',
    };
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: { type: 'chat', message: chatMsg },
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: { type: 'chat', message: chatMsg },
    });
    expect(state.chatMessages).toHaveLength(1);

    const summary: InningsSummary = {
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      summary: 'Mariners posted a competitive total.',
      highlights: ['Top scorer 40', 'Best bowler 2/18', 'Biggest over 14'],
      source: 'template',
      createdAt: '2026-12-27T06:05:00.000Z',
    };
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: { type: 'summary', data: summary },
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: { type: 'innings_summary', data: summary },
    });
    expect(state.summaries).toHaveLength(1);
    expect(state.lastSeq).toBe(12);
  });

  it('resets old-cycle balls, summaries, and over events on cycle rollover while preserving monotonic seq', () => {
    let state = matchReducer(createInitialMatchState('demo'), {
      type: 'SNAPSHOT_LOADED',
      snapshot: makeSnapshot(1, 30, 88),
    });
    state = matchReducer(state, { type: 'WS_MESSAGE', message: makeWsBall(1, 31, 4) });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: {
        type: 'innings_summary',
        data: {
          matchId: 'demo',
          cycle: 1,
          innings: 1,
          summary: 'Innings 1 complete',
          highlights: ['Highlight 1', 'Highlight 2', 'Highlight 3'],
          createdAt: '2026-12-27T06:05:00.000Z',
        },
      },
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: {
        type: 'over_scored',
        matchId: 'demo',
        cycle: 1,
        innings: 2,
        over: 5,
        totalRuns: 7,
        actualBucket: '6-10',
        scoredCount: 2,
        voidedCount: 0,
      },
    });

    // Cycle 2 begins on monotonic seq 32.
    state = matchReducer(state, { type: 'WS_MESSAGE', message: makeWsBall(2, 32, 2) });
    expect(state.cycle).toBe(2);
    expect(state.cycleChangeVersion).toBe(1);
    expect(state.lastSeq).toBe(32);
    expect(state.balls.map((b) => b.seq)).toEqual([32]);
    expect(state.summaries).toEqual([]);
    expect(state.overScoredEvents).toEqual([]);
    expect(state.lastOverScored).toBeNull();

    // Stale cycle 1 ball is ignored.
    state = matchReducer(state, { type: 'WS_MESSAGE', message: makeWsBall(1, 30, 6) });
    expect(state.balls.map((b) => b.seq)).toEqual([32]);
  });
});

describe('MatchConnection lifecycle', () => {
  it('loads snapshot first, connects with since=lastSeq, refreshes snapshot on new cycle, and handles reconnect backoff + offline state', async () => {
    const sockets: FakeSocket[] = [];
    const timers = new FakeTimers();
    const observedStates: MatchState['connectionState'][] = [];
    let online = true;
    const netHandlers: { onOnline?: () => void; onOffline?: () => void } = {};

    const network: NetworkMonitor = {
      isOnline: () => online,
      subscribe: (handlers) => {
        netHandlers.onOnline = handlers.onOnline;
        netHandlers.onOffline = handlers.onOffline;
        return () => {
          delete netHandlers.onOnline;
          delete netHandlers.onOffline;
        };
      },
    };

    const getMatchSnapshot = vi
      .fn()
      .mockResolvedValueOnce(makeSnapshot(1, 10, 45))
      .mockResolvedValueOnce(makeSnapshot(1, 11, 49))
      .mockResolvedValueOnce(makeSnapshot(2, 12, 2));
    const getBallsSince = vi.fn().mockResolvedValue({ balls: [makeBall(1, 10, 4)] });
    const getLeaderboard = vi.fn().mockResolvedValue({ leaderboard: [] });

    const connection = new MatchConnection({
      matchId: 'demo',
      api: {
        getMatchSnapshot,
        getBallsSince,
        getChatMessages: () => Promise.resolve({ messages: [] }),
        getSummaries: () => Promise.resolve({ summaries: [] }),
        getLeaderboard,
      },
      buildWsUrl: (matchId, since) => `ws://test/ws?matchId=${matchId}&since=${String(since ?? 0)}`,
      createSocket: (url) => {
        const sock = new FakeSocket(url);
        sockets.push(sock);
        return sock;
      },
      network,
      timers,
      random: () => 1,
      onStateChange: (next) => {
        observedStates.push(next.connectionState);
      },
    });

    connection.start();
    expect(connection.getState().connectionState).toBe('connecting');
    expect(sockets).toHaveLength(0);

    await flushMicrotasks();

    // Snapshot loaded before WS opened with since=10.
    expect(getMatchSnapshot).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('ws://test/ws?matchId=demo&since=10');

    sockets[0]?.triggerOpen();
    expect(connection.getState().connectionState).toBe('live');

    // Receive ball 11 (cycle 1), then over_scored (triggers leaderboard refresh).
    sockets[0]?.triggerMessage(makeWsBall(1, 11, 4));
    sockets[0]?.triggerMessage({
      type: 'over_scored',
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      totalRuns: 8,
      actualBucket: '6-10',
      scoredCount: 1,
      voidedCount: 0,
    });
    await flushMicrotasks();
    expect(connection.getState().lastSeq).toBe(11);
    expect(getLeaderboard.mock.calls.length).toBeGreaterThanOrEqual(2);

    // Cycle rollover on ball 12 triggers snapshot refresh.
    sockets[0]?.triggerMessage(makeWsBall(2, 12, 2));
    await flushMicrotasks();
    expect(getMatchSnapshot).toHaveBeenCalledTimes(3);
    expect(connection.getState().cycle).toBe(2);
    expect(connection.getState().balls.map((b) => b.seq)).toEqual([12]);

    // Disconnect -> exponential backoff starting at 1000ms (random=1), then 2000ms, capped at 15000ms.
    sockets[0]?.triggerClose();
    expect(connection.getState().connectionState).toBe('reconnecting');
    expect(timers.runNext()).toBe(1000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.url).toBe('ws://test/ws?matchId=demo&since=12');

    sockets[1]?.triggerClose();
    expect(timers.runNext()).toBe(2000);
    expect(sockets).toHaveLength(3);

    // Going offline cancels retries and transitions to offline.
    sockets[2]?.triggerClose();
    expect(timers.scheduled).toHaveLength(1);
    online = false;
    netHandlers.onOffline?.();
    expect(connection.getState().connectionState).toBe('offline');
    expect(timers.scheduled).toHaveLength(0);

    // Coming back online reconnects immediately with latest since=12.
    online = true;
    netHandlers.onOnline?.();
    await flushMicrotasks();
    expect(sockets).toHaveLength(4);
    expect(sockets[3]?.url).toBe('ws://test/ws?matchId=demo&since=12');
    sockets[3]?.triggerOpen();
    expect(connection.getState().connectionState).toBe('live');

    connection.stop();
    sockets[3]?.triggerClose();
    expect(timers.scheduled).toHaveLength(0);

    expect(observedStates).toContain('connecting');
    expect(observedStates).toContain('live');
    expect(observedStates).toContain('reconnecting');
    expect(observedStates).toContain('offline');
  });
});

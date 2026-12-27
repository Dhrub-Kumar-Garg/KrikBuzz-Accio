import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  computeMatchScorecard,
  type Ball,
  type MatchSummary,
  type WsBallMessage,
  type WsServerMessage,
} from '@krikbuzz/shared';
import { createApp } from '../app.js';
import type { MatchRepository, MatchSnapshot } from '../matches/repository.js';
import {
  InMemoryMatchEventBus,
  RedisMatchEventBus,
  type MatchEventBus,
} from '../realtime/eventBus.js';
import {
  attachMatchWsHub,
  ballToWsMessage,
  type ClientState,
  type WsHubHandle,
} from '../realtime/wsHub.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';

function makeBall(matchId: string, seq: number): Ball {
  const innings: 1 | 2 = 1;
  const over = Math.floor((seq - 1) / 6) + 1;
  const ballInOver = ((seq - 1) % 6) + 1;
  return {
    seq,
    matchId,
    cycle: 1,
    innings,
    over,
    ballInOver,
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
      runs: seq,
      wickets: 0,
      legalBalls: seq,
      overs: `${String(Math.floor(seq / 6))}.${String(seq % 6)}`,
      runRate: 6,
      target: null,
    },
  };
}

class InMemoryMatchRepository implements MatchRepository {
  readonly balls: Ball[] = [];
  onGetBallsSince?: (matchId: string, sinceSeq: number, limit?: number) => Promise<void>;

  constructor(private readonly matchId = 'demo') {}

  addBalls(seqs: number[]): void {
    for (const seq of seqs) {
      if (!this.balls.some((b) => b.seq === seq)) {
        this.balls.push(makeBall(this.matchId, seq));
      }
    }
    this.balls.sort((a, b) => a.seq - b.seq);
  }

  private buildSummary(): MatchSummary {
    const latest = this.balls[this.balls.length - 1];
    return {
      id: this.matchId,
      name: 'Krikbuzz Live Demo Match',
      teamA: DEMO_ROSTER.teamA.name,
      teamB: DEMO_ROSTER.teamB.name,
      status: 'live',
      totalOvers: 5,
      cycle: 1,
      currentInnings: latest?.innings ?? 1,
      currentOver: latest?.over ?? 1,
      latestSeq: latest?.seq ?? 0,
      scoreboard: latest?.scoreboard ?? {
        innings: 1,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        overs: '0.0',
        runRate: 0,
        target: null,
      },
      createdAt: '2026-12-27T05:00:00.000Z',
    };
  }

  listMatches(): Promise<MatchSummary[]> {
    return Promise.resolve([this.buildSummary()]);
  }

  getMatchById(matchId: string): Promise<MatchSummary | null> {
    return Promise.resolve(matchId === this.matchId ? this.buildSummary() : null);
  }

  getMatchSnapshot(matchId: string): Promise<MatchSnapshot | null> {
    if (matchId !== this.matchId) {
      return Promise.resolve(null);
    }
    const scorecard = computeMatchScorecard(DEMO_ROSTER, [], { maxOvers: 5 });
    return Promise.resolve({
      match: this.buildSummary(),
      roster: DEMO_ROSTER,
      scorecard,
    });
  }

  async getBallsSince(matchId: string, sinceSeq: number, limit?: number): Promise<Ball[]> {
    if (matchId !== this.matchId) {
      return [];
    }
    if (this.onGetBallsSince) {
      await this.onGetBallsSince(matchId, sinceSeq, limit);
    }
    const filtered = this.balls.filter((b) => b.seq > sinceSeq);
    return limit === undefined ? filtered : filtered.slice(0, limit);
  }

  getLatestSeq(matchId: string): Promise<number | null> {
    if (matchId !== this.matchId) {
      return Promise.resolve(null);
    }
    return Promise.resolve(this.balls[this.balls.length - 1]?.seq ?? 0);
  }
}

interface RunningHub {
  server: http.Server;
  wsHub: WsHubHandle;
  bus: MatchEventBus;
  port: number;
}

const activeHubs: RunningHub[] = [];

async function startHub(
  matches: MatchRepository,
  options: {
    maxLiveBufferBytes?: number;
    replayBatchSize?: number;
    onState?: (s: ClientState) => void;
  } = {},
): Promise<RunningHub> {
  const bus = new InMemoryMatchEventBus();
  const app = createApp({
    checkPostgres: () => Promise.resolve(true),
    checkRedis: () => Promise.resolve(true),
    corsOrigins: ['http://localhost:3000'],
    bodyLimit: '10kb',
    matches,
  });
  const server = http.createServer(app);
  const wsHub = attachMatchWsHub(server, {
    matches,
    eventBus: bus,
    ...(options.maxLiveBufferBytes !== undefined
      ? { maxLiveBufferBytes: options.maxLiveBufferBytes }
      : {}),
    ...(options.replayBatchSize !== undefined ? { replayBatchSize: options.replayBatchSize } : {}),
    ...(options.onState ? { onClientStateChange: (_id, state) => options.onState?.(state) } : {}),
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  const running: RunningHub = { server, wsHub, bus, port: addr.port };
  activeHubs.push(running);
  return running;
}

function collectBalls(
  socket: WebSocket,
  expectedCount: number,
  timeoutMs = 5000,
): Promise<WsBallMessage[]> {
  return new Promise((resolve, reject) => {
    const received: WsBallMessage[] = [];
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for ${String(expectedCount)} balls (received ${String(received.length)})`,
        ),
      );
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData): void => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8');
      const parsed = JSON.parse(text) as WsServerMessage;
      if (parsed.type === 'ball') {
        received.push(parsed);
        if (received.length >= expectedCount) {
          clearTimeout(timer);
          socket.off('message', onMessage);
          resolve(received);
        }
      }
    };

    socket.on('message', onMessage);
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once('open', () => {
      resolve();
    });
    socket.once('error', reject);
  });
}

function waitForState(states: ClientState[], target: ClientState): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (states.includes(target)) {
        resolve();
        return;
      }
      setTimeout(check, 5);
    };
    check();
  });
}

afterEach(async () => {
  while (activeHubs.length > 0) {
    const hub = activeHubs.pop();
    if (!hub) continue;
    await hub.wsHub.close();
    await hub.bus.close();
    await new Promise<void>((resolve) => {
      hub.server.close(() => {
        resolve();
      });
    });
  }
});

describe('matches REST routes', () => {
  it('serves GET /api/matches, GET /api/matches/:id snapshot + roster, and validates since on /balls', async () => {
    const repo = new InMemoryMatchRepository('demo');
    repo.addBalls([1, 2, 3, 4]);
    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      matches: repo,
    });

    const list = await request(app).get('/api/matches');
    expect(list.status).toBe(200);
    expect((list.body as { matches: MatchSummary[] }).matches[0]?.id).toBe('demo');

    const snapshot = await request(app).get('/api/matches/demo');
    expect(snapshot.status).toBe(200);
    const snapBody = snapshot.body as MatchSnapshot;
    expect(snapBody.match.id).toBe('demo');
    expect(snapBody.roster.teamA.players).toHaveLength(11);
    expect(snapBody.scorecard.innings).toHaveLength(1);

    const missingSnap = await request(app).get('/api/matches/does-not-exist');
    expect(missingSnap.status).toBe(404);

    const allBalls = await request(app).get('/api/matches/demo/balls?since=0');
    expect(allBalls.status).toBe(200);
    expect((allBalls.body as { balls: Ball[] }).balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);

    const afterTwo = await request(app).get('/api/matches/demo/balls?since=2');
    expect(afterTwo.status).toBe(200);
    expect((afterTwo.body as { balls: Ball[] }).balls.map((b) => b.seq)).toEqual([3, 4]);

    for (const bad of ['-1', 'abc', '1.5', '1e3']) {
      const res = await request(app).get(`/api/matches/demo/balls?since=${bad}`);
      expect(res.status).toBe(400);
    }

    const missingMatch = await request(app).get('/api/matches/nope/balls?since=0');
    expect(missingMatch.status).toBe(404);
  });
});

describe('WebSocket REPLAYING -> LIVE hub', () => {
  it('replays missed balls during concurrent live traffic with zero gaps or duplicates', async () => {
    const repo = new InMemoryMatchRepository('demo');
    repo.addBalls([1, 2, 3, 4, 5]);

    const states: ClientState[] = [];
    let liveInjected = false;
    let busRef: MatchEventBus | null = null;

    repo.onGetBallsSince = async (_id, sinceSeq) => {
      if (!liveInjected && sinceSeq === 3 && busRef) {
        liveInjected = true;
        // Simulate live traffic arriving while REPLAYING Postgres batch is in flight (including dup seq 5).
        repo.addBalls([6, 7, 8]);
        await busRef.publish('demo', ballToWsMessage(makeBall('demo', 5)));
        await busRef.publish('demo', ballToWsMessage(makeBall('demo', 6)));
        await busRef.publish('demo', ballToWsMessage(makeBall('demo', 7)));
        await busRef.publish('demo', ballToWsMessage(makeBall('demo', 8)));
      }
    };

    const hub = await startHub(repo, { onState: (s) => states.push(s) });
    busRef = hub.bus;

    const socket = new WebSocket(`ws://127.0.0.1:${String(hub.port)}/ws?matchId=demo&since=3`);
    const collector = collectBalls(socket, 7);
    await waitForOpen(socket);
    await waitForState(states, 'LIVE');

    repo.addBalls([9, 10]);
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 9)));
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 10)));

    const received = await collector;
    expect(received.map((b) => b.seq)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(states[0]).toBe('REPLAYING');
    expect(states).toContain('LIVE');
    expect(received[received.length - 1]?.server_ts).toBeDefined();
    socket.close();
  });

  it('handles out-of-order publish via gap guard backfill and drops late duplicates', async () => {
    const repo = new InMemoryMatchRepository('demo');
    repo.addBalls([1, 2]);
    const states: ClientState[] = [];
    const hub = await startHub(repo, { onState: (s) => states.push(s) });

    const socket = new WebSocket(`ws://127.0.0.1:${String(hub.port)}/ws?matchId=demo&since=0`);
    const collector = collectBalls(socket, 5);
    await waitForOpen(socket);
    await waitForState(states, 'LIVE');

    // Both balls persisted in DB, but published out of order: 4 first, then 3.
    repo.addBalls([3, 4, 5]);
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 4)));
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 3)));
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 5)));

    const received = await collector;
    expect(received.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
    socket.close();
  });

  it('recovers from a dropped pub/sub message using Postgres backfill', async () => {
    const repo = new InMemoryMatchRepository('demo');
    repo.addBalls([1, 2]);
    const states: ClientState[] = [];
    const hub = await startHub(repo, { onState: (s) => states.push(s) });

    const socket = new WebSocket(`ws://127.0.0.1:${String(hub.port)}/ws?matchId=demo&since=0`);
    const collector = collectBalls(socket, 4);
    await waitForOpen(socket);
    await waitForState(states, 'LIVE');

    // Seq 3 saved in Postgres, pub/sub event dropped; seq 4 published normally.
    repo.addBalls([3, 4]);
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 4)));

    const received = await collector;
    expect(received.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    socket.close();
  });

  it('never truncates since=0 on a large replay across multiple batches and never drops during replay', async () => {
    const repo = new InMemoryMatchRepository('demo');
    const allSeqs = Array.from({ length: 500 }, (_v, idx) => idx + 1);
    repo.addBalls(allSeqs);
    const states: ClientState[] = [];

    // Tiny maxLiveBufferBytes verifies slow-LIVE-client limits never kill a large REPLAYING transfer.
    const hub = await startHub(repo, {
      replayBatchSize: 200,
      maxLiveBufferBytes: 1,
      onState: (s) => states.push(s),
    });

    const socket = new WebSocket(`ws://127.0.0.1:${String(hub.port)}/ws?matchId=demo&since=0`);
    const collector = collectBalls(socket, 501, 10000);
    await waitForOpen(socket);
    await waitForState(states, 'LIVE');

    repo.addBalls([501]);
    await hub.bus.publish('demo', ballToWsMessage(makeBall('demo', 501)));

    const received = await collector;
    expect(received).toHaveLength(501);
    expect(received[0]?.seq).toBe(1);
    expect(received[499]?.seq).toBe(500);
    expect(received[500]?.seq).toBe(501);
    expect(received.every((b, idx) => b.seq === idx + 1)).toBe(true);
    socket.close();
  });
});

describe('RedisMatchEventBus', () => {
  it('uses channel match:{id}, a dedicated subscriber connection, ref-counted subscribe/unsubscribe, and stamps server_ts', async () => {
    const subEmitter = new EventEmitter();
    const subscribedChannels: string[] = [];
    const unsubscribedChannels: string[] = [];
    const published: { channel: string; payload: string }[] = [];

    const fakePublisher = {
      status: 'ready',
      connect: () => Promise.resolve(),
      publish: (channel: string, payload: string) => {
        published.push({ channel, payload });
        subEmitter.emit('message', channel, payload);
        return Promise.resolve(1);
      },
    } as unknown as Redis;

    const fakeSubscriber = Object.assign(subEmitter, {
      status: 'ready',
      connect: () => Promise.resolve(),
      subscribe: (channel: string) => {
        subscribedChannels.push(channel);
        return Promise.resolve(1);
      },
      unsubscribe: (channel: string) => {
        unsubscribedChannels.push(channel);
        return Promise.resolve(1);
      },
      quit: () => Promise.resolve('OK'),
    }) as unknown as Redis;

    const fixedNow = new Date('2026-12-27T06:30:00.000Z');
    const bus = new RedisMatchEventBus(fakePublisher, fakeSubscriber, () => fixedNow);

    const receivedA: WsServerMessage[] = [];
    const receivedB: WsServerMessage[] = [];
    const unsubA = await bus.subscribe('demo', (ev) => receivedA.push(ev));
    const unsubB = await bus.subscribe('demo', (ev) => receivedB.push(ev));

    expect(subscribedChannels).toEqual(['match:demo']);

    await bus.publish('demo', ballToWsMessage(makeBall('demo', 1)));
    // Malformed payload is ignored safely.
    subEmitter.emit('message', 'match:demo', '{bad-json');

    expect(published[0]?.channel).toBe('match:demo');
    expect((receivedA[0] as WsBallMessage).server_ts).toBe('2026-12-27T06:30:00.000Z');
    expect(receivedB).toHaveLength(1);

    await unsubA();
    expect(unsubscribedChannels).toEqual([]);
    await unsubB();
    expect(unsubscribedChannels).toEqual(['match:demo']);

    await bus.close();
  });

  it('waits for a cold subscriber to reach ready across 50 concurrent subscribe calls', async () => {
    const subEmitter = new EventEmitter();
    let connectCalls = 0;
    const subscribedChannels: string[] = [];

    const fakePublisher = {
      status: 'ready',
      connect: () => Promise.resolve(),
      publish: (channel: string, payload: string) => {
        subEmitter.emit('message', channel, payload);
        return Promise.resolve(1);
      },
    } as unknown as Redis;

    let subStatus: 'wait' | 'connecting' | 'ready' = 'wait';
    const fakeSubscriber = Object.assign(subEmitter, {
      get status() {
        return subStatus;
      },
      connect() {
        connectCalls += 1;
        subStatus = 'connecting';
        setTimeout(() => {
          subStatus = 'ready';
          subEmitter.emit('ready');
        }, 20);
        // Simulate ioredis resolving connect() before the stream is ready.
        return Promise.resolve();
      },
      subscribe(channel: string) {
        if (subStatus !== 'ready') {
          return Promise.reject(
            new Error("Stream isn't writeable and enableOfflineQueue options is false"),
          );
        }
        subscribedChannels.push(channel);
        return Promise.resolve(1);
      },
      unsubscribe: () => Promise.resolve(1),
      quit: () => Promise.resolve('OK'),
    }) as unknown as Redis;

    const bus = new RedisMatchEventBus(fakePublisher, fakeSubscriber);
    let receivedCount = 0;
    const unsubs = await Promise.all(
      Array.from({ length: 50 }, () =>
        bus.subscribe('demo', () => {
          receivedCount += 1;
        }),
      ),
    );

    expect(connectCalls).toBe(1);
    expect(subscribedChannels).toEqual(['match:demo']);

    await bus.publish('demo', ballToWsMessage(makeBall('demo', 1)));
    expect(receivedCount).toBe(50);

    await Promise.all(unsubs.map((fn) => fn()));
    await bus.close();
  });
});

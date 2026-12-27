import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  wsErrorMessageSchema,
  wsQuerySchema,
  type Ball,
  type WsBallMessage,
  type WsServerMessage,
} from '@krikbuzz/shared';
import type { MatchRepository } from '../matches/repository.js';
import type { PersistedBall } from '../simulator/engine.js';
import type { MatchEventBus } from './eventBus.js';

export const DEFAULT_WS_PING_INTERVAL_MS = 25_000;
export const DEFAULT_REPLAY_BATCH_SIZE = 200;
export const DEFAULT_REPLAY_HIGH_WATER_BYTES = 128 * 1024;
export const DEFAULT_MAX_LIVE_BUFFER_BYTES = 256 * 1024;
const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const DEFAULT_GAP_RETRY_ATTEMPTS = 3;
const DEFAULT_GAP_RETRY_DELAY_MS = 25;

export type ClientState = 'REPLAYING' | 'LIVE' | 'CLOSED';

export interface WsHubOptions {
  matches: MatchRepository;
  eventBus: MatchEventBus;
  pingIntervalMs?: number;
  replayBatchSize?: number;
  replayHighWaterBytes?: number;
  maxLiveBufferBytes?: number;
  gapRetryAttempts?: number;
  gapRetryDelayMs?: number;
  /** Optional hook for observing state transitions in tests. */
  onClientStateChange?: (matchId: string, state: ClientState) => void;
}

export interface WsHubHandle {
  wss: WebSocketServer;
  getConnectedClients: () => number;
  close: () => Promise<void>;
}

interface TrackedWebSocket extends WebSocket {
  isAlive?: boolean;
}

export function ballToWsMessage(ball: Ball): WsBallMessage {
  return {
    type: 'ball',
    ...ball,
  };
}

export function persistedBallToBall(ball: PersistedBall): Ball {
  const mappedWicketType = ball.wicketType === 'hit_wicket' ? 'bowled' : ball.wicketType;
  return {
    seq: ball.seq,
    matchId: ball.matchId,
    cycle: ball.cycle,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ball,
    legalBall: ball.isLegal,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    extraType: ball.extraType ?? 'none',
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: mappedWicketType,
    dismissedBatter: ball.playerOut,
    commentary: ball.commentary,
    timestamp: ball.serverTs,
    scoreboard: ball.scoreboard,
  };
}

export function persistedBallToWsMessage(ball: PersistedBall): WsBallMessage {
  return {
    type: 'ball',
    ...persistedBallToBall(ball),
    server_ts: ball.serverTs,
  };
}

function sendJson(socket: WebSocket, payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) {
      resolve();
      return;
    }
    socket.send(payload, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function waitForSocketDrain(socket: WebSocket, highWaterBytes: number): Promise<void> {
  if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount < highWaterBytes) {
    return Promise.resolve();
  }
  const internal = (
    socket as unknown as { _socket?: { once: (ev: string, fn: () => void) => void } }
  )._socket;
  if (!internal) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    internal.once('drain', done);
    socket.once('close', done);
    // Avoid hanging forever if socket flushed before listener attached.
    setImmediate(() => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount < highWaterBytes) {
        done();
      }
    });
  });
}

async function sendWithBackpressure(
  socket: WebSocket,
  payload: string,
  highWaterBytes: number,
): Promise<void> {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  await sendJson(socket, payload);
  await waitForSocketDrain(socket, highWaterBytes);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Production WebSocket hub at `/ws?matchId=<id>&since=<seq>`.
 *
 * Per-client state machine:
 * 1. `REPLAYING`: subscribe to `match:{id}` first and buffer all arriving pub/sub events.
 * 2. Read balls with `seq > since` in batches from Postgres, respecting socket drain (never truncated).
 * 3. Drain buffer in ascending `seq` order, skipping `seq <= lastSentSeq`, backfilling any gap.
 * 4. `LIVE`: direct serialized sends with gap guard on `seq > lastSentSeq + 1` and slow-client drop.
 */
export function attachMatchWsHub(server: http.Server, options: WsHubOptions): WsHubHandle {
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS;
  const replayBatchSize = options.replayBatchSize ?? DEFAULT_REPLAY_BATCH_SIZE;
  const replayHighWaterBytes = options.replayHighWaterBytes ?? DEFAULT_REPLAY_HIGH_WATER_BYTES;
  const maxLiveBufferBytes = options.maxLiveBufferBytes ?? DEFAULT_MAX_LIVE_BUFFER_BYTES;
  const gapRetryAttempts = options.gapRetryAttempts ?? DEFAULT_GAP_RETRY_ATTEMPTS;
  const gapRetryDelayMs = options.gapRetryDelayMs ?? DEFAULT_GAP_RETRY_DELAY_MS;

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const cleanups = new Set<() => Promise<void>>();

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as TrackedWebSocket;
      if (tracked.isAlive === false) {
        tracked.terminate();
        continue;
      }
      tracked.isAlive = false;
      tracked.ping();
    }
  }, pingIntervalMs);
  heartbeat.unref();

  wss.on('connection', (socket: WebSocket, req: http.IncomingMessage) => {
    const tracked = socket as TrackedWebSocket;
    tracked.isAlive = true;

    tracked.on('pong', () => {
      tracked.isAlive = true;
    });

    const parsedUrl = new URL(req.url ?? '/ws', 'http://localhost');
    const queryResult = wsQuerySchema.safeParse({
      matchId: parsedUrl.searchParams.get('matchId') ?? undefined,
      since: parsedUrl.searchParams.get('since') ?? undefined,
    });

    if (!queryResult.success) {
      const errFrame = wsErrorMessageSchema.parse({
        type: 'error',
        error: 'Invalid WebSocket query parameters',
      });
      tracked.send(JSON.stringify(errFrame));
      tracked.close(1008, 'Invalid query parameters');
      return;
    }

    const { matchId, since } = queryResult.data;

    let state: ClientState = 'REPLAYING';
    let isBackfilling = false;
    let lastSentSeq = since ?? 0;
    let buffer: WsServerMessage[] = [];
    let unsubscribe: (() => Promise<void>) | null = null;
    let sendChain: Promise<void> = Promise.resolve();

    const setState = (next: ClientState): void => {
      if (state === 'CLOSED' || state === next) {
        return;
      }
      state = next;
      options.onClientStateChange?.(matchId, next);
    };

    options.onClientStateChange?.(matchId, 'REPLAYING');

    const cleanup = async (): Promise<void> => {
      setState('CLOSED');
      buffer = [];
      if (unsubscribe) {
        const unsub = unsubscribe;
        unsubscribe = null;
        await unsub().catch(() => undefined);
      }
      cleanups.delete(cleanup);
    };
    cleanups.add(cleanup);

    tracked.on('close', () => {
      void cleanup();
    });

    tracked.on('error', (error) => {
      console.warn('WebSocket client error:', error.message);
      void cleanup();
    });

    const enqueue = (task: () => Promise<void>): void => {
      sendChain = sendChain
        .then(async () => {
          if (state === 'CLOSED' || tracked.readyState !== WebSocket.OPEN) {
            return;
          }
          await task();
        })
        .catch((error: unknown) => {
          console.warn('WebSocket send loop error:', error);
          tracked.terminate();
          void cleanup();
        });
    };

    const dropSlowLiveClient = (): void => {
      if (state !== 'LIVE' || isBackfilling) {
        return;
      }
      tracked.close(1008, 'Slow client buffer exceeded');
      void cleanup();
    };

    const isClosed = (): boolean => state === 'CLOSED' || tracked.readyState !== WebSocket.OPEN;

    const replayMissingFromDb = async (): Promise<void> => {
      while (!isClosed()) {
        const batch = await options.matches.getBallsSince(matchId, lastSentSeq, replayBatchSize);
        if (batch.length === 0) {
          break;
        }
        for (const ball of batch) {
          if (isClosed()) {
            return;
          }
          if (ball.seq <= lastSentSeq) {
            continue;
          }
          await sendWithBackpressure(
            tracked,
            JSON.stringify(ballToWsMessage(ball)),
            replayHighWaterBytes,
          );
          lastSentSeq = ball.seq;
        }
        if (batch.length < replayBatchSize) {
          break;
        }
      }
    };

    const drainBufferAndBackfill = async (): Promise<void> => {
      isBackfilling = true;
      try {
        let gapRetries = 0;

        while (state !== 'CLOSED' && tracked.readyState === WebSocket.OPEN) {
          if (buffer.length === 0) {
            break;
          }

          const batch = buffer.splice(0);
          const ballEvents: WsBallMessage[] = [];
          const otherEvents: WsServerMessage[] = [];

          for (const item of batch) {
            if (item.type === 'ball') {
              ballEvents.push(item);
            } else {
              otherEvents.push(item);
            }
          }

          ballEvents.sort((a, b) => a.seq - b.seq);

          let waitingOnGap = false;
          for (let i = 0; i < ballEvents.length; i += 1) {
            const ballEvent = ballEvents[i];
            if (!ballEvent) {
              continue;
            }
            if (ballEvent.seq <= lastSentSeq) {
              continue;
            }

            if (ballEvent.seq > lastSentSeq + 1) {
              await replayMissingFromDb();
              if (ballEvent.seq <= lastSentSeq) {
                continue;
              }
              if (ballEvent.seq > lastSentSeq + 1) {
                // Hold this and any later balls while waiting briefly for an uncommitted predecessor.
                buffer.unshift(...ballEvents.slice(i));
                waitingOnGap = true;
                break;
              }
            }

            await sendWithBackpressure(tracked, JSON.stringify(ballEvent), replayHighWaterBytes);
            lastSentSeq = ballEvent.seq;
            gapRetries = 0;
          }

          for (const other of otherEvents) {
            await sendWithBackpressure(tracked, JSON.stringify(other), replayHighWaterBytes);
          }

          if (waitingOnGap) {
            gapRetries += 1;
            if (gapRetries > gapRetryAttempts) {
              // Give up waiting on an unrecoverable hole so the client can proceed with the next ball.
              const nextBallIdx = buffer.findIndex((item) => item.type === 'ball');
              if (nextBallIdx !== -1) {
                const nextBall = buffer[nextBallIdx] as WsBallMessage;
                buffer.splice(nextBallIdx, 1);
                if (nextBall.seq > lastSentSeq) {
                  await sendWithBackpressure(
                    tracked,
                    JSON.stringify(nextBall),
                    replayHighWaterBytes,
                  );
                  lastSentSeq = nextBall.seq;
                }
              }
              gapRetries = 0;
              continue;
            }
            await delay(gapRetryDelayMs);
          }
        }

        if (state !== 'CLOSED' && tracked.readyState === WebSocket.OPEN) {
          setState('LIVE');
        }
      } finally {
        isBackfilling = false;
      }
    };

    const handlePubSubEvent = (event: WsServerMessage): void => {
      if (state === 'CLOSED' || tracked.readyState !== WebSocket.OPEN) {
        return;
      }

      if (state === 'REPLAYING' || isBackfilling) {
        buffer.push(event);
        return;
      }

      if (tracked.bufferedAmount > maxLiveBufferBytes) {
        dropSlowLiveClient();
        return;
      }

      enqueue(async () => {
        if (state === 'CLOSED' || tracked.readyState !== WebSocket.OPEN) {
          return;
        }
        if (state === 'REPLAYING' || isBackfilling) {
          buffer.push(event);
          return;
        }

        if (event.type === 'ball') {
          if (event.seq <= lastSentSeq) {
            return;
          }
          if (event.seq > lastSentSeq + 1) {
            buffer.push(event);
            await drainBufferAndBackfill();
            return;
          }
          if (tracked.bufferedAmount > maxLiveBufferBytes) {
            dropSlowLiveClient();
            return;
          }
          await sendJson(tracked, JSON.stringify(event));
          lastSentSeq = event.seq;
          return;
        }

        if (tracked.bufferedAmount > maxLiveBufferBytes) {
          dropSlowLiveClient();
          return;
        }
        await sendJson(tracked, JSON.stringify(event));
      });
    };

    // Step 1: subscribe first so zero events are missed while Postgres replays.
    enqueue(async () => {
      unsubscribe = await options.eventBus.subscribe(matchId, handlePubSubEvent);

      const latestSeq = await options.matches.getLatestSeq(matchId);
      if (latestSeq === null) {
        const errFrame = wsErrorMessageSchema.parse({
          type: 'error',
          error: 'Match not found',
        });
        await sendJson(tracked, JSON.stringify(errFrame));
        tracked.close(1008, 'Match not found');
        await cleanup();
        return;
      }

      if (since === undefined) {
        lastSentSeq = latestSeq;
      } else {
        lastSentSeq = since;
        await replayMissingFromDb();
      }

      await drainBufferAndBackfill();
    });
  });

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return {
    wss,
    getConnectedClients: () => wss.clients.size,
    close: async () => {
      clearInterval(heartbeat);
      for (const client of wss.clients) {
        client.terminate();
      }
      await Promise.allSettled([...cleanups].map((fn) => fn()));
      await new Promise<void>((resolve, reject) => {
        wss.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    },
  };
}

import type { Redis } from 'ioredis';
import { wsServerMessageSchema, type WsServerMessage } from '@krikbuzz/shared';

export type MatchEventHandler = (event: WsServerMessage) => void;

export interface MatchEventBus {
  publish(matchId: string, event: WsServerMessage): Promise<void>;
  subscribe(matchId: string, handler: MatchEventHandler): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

export function matchChannelName(matchId: string): string {
  return `match:${matchId}`;
}

/** Stamps `server_ts` on ball frames immediately before publish for accurate fan-out timing. */
export function stampEventBeforePublish(
  event: WsServerMessage,
  now: () => Date = () => new Date(),
): WsServerMessage {
  if (event.type !== 'ball') {
    return event;
  }
  return {
    ...event,
    server_ts: now().toISOString(),
  };
}

/** In-memory event bus for deterministic unit tests and single-process test harnesses. */
export class InMemoryMatchEventBus implements MatchEventBus {
  private readonly listeners = new Map<string, Set<MatchEventHandler>>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  publish(matchId: string, event: WsServerMessage): Promise<void> {
    const channel = matchChannelName(matchId);
    const stamped = stampEventBeforePublish(event, this.now);
    const handlers = this.listeners.get(channel);
    if (!handlers) {
      return Promise.resolve();
    }
    for (const handler of [...handlers]) {
      handler(stamped);
    }
    return Promise.resolve();
  }

  subscribe(matchId: string, handler: MatchEventHandler): Promise<() => Promise<void>> {
    const channel = matchChannelName(matchId);
    let handlers = this.listeners.get(channel);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(channel, handlers);
    }
    handlers.add(handler);

    let unsubscribed = false;
    return Promise.resolve(() => {
      if (unsubscribed) {
        return Promise.resolve();
      }
      unsubscribed = true;
      const set = this.listeners.get(channel);
      if (set) {
        set.delete(handler);
        if (set.size === 0) {
          this.listeners.delete(channel);
        }
      }
      return Promise.resolve();
    });
  }

  close(): Promise<void> {
    this.listeners.clear();
    return Promise.resolve();
  }
}

/**
 * Redis pub/sub event bus using channel `match:{id}` and a dedicated subscriber connection.
 * A single Redis subscriber handles all matches on the process with reference-counted channels.
 */
export class RedisMatchEventBus implements MatchEventBus {
  private readonly listeners = new Map<string, Set<MatchEventHandler>>();
  private readonly pendingSubscribes = new Map<string, Promise<void>>();
  private readonly readyPromises = new WeakMap<Redis, Promise<void>>();
  private readonly onMessage: (channel: string, payload: string) => void;
  private closed = false;

  constructor(
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.onMessage = (channel: string, payload: string) => {
      const handlers = this.listeners.get(channel);
      if (!handlers || handlers.size === 0) {
        return;
      }

      let raw: unknown;
      try {
        raw = JSON.parse(payload) as unknown;
      } catch {
        console.warn(`Ignoring malformed pub/sub JSON on channel "${channel}"`);
        return;
      }

      const parsed = wsServerMessageSchema.safeParse(raw);
      if (!parsed.success) {
        console.warn(`Ignoring invalid pub/sub message on channel "${channel}"`);
        return;
      }

      for (const handler of [...handlers]) {
        handler(parsed.data);
      }
    };

    this.subscriber.on('message', this.onMessage);
  }

  /**
   * Shares a single readiness wait per client so concurrent cold-start callers
   * never issue Redis commands before the TLS stream reaches `ready`.
   */
  private ensureReady(client: Redis, timeoutMs = 10_000): Promise<void> {
    if (client.status === 'ready') {
      return Promise.resolve();
    }
    if (client.status === 'end') {
      return Promise.reject(new Error('Redis client is closed'));
    }

    const existing = this.readyPromises.get(client);
    if (existing) {
      return existing;
    }

    const promise = new Promise<void>((resolve, reject) => {
      let settled = false;

      const cleanup = (): void => {
        clearTimeout(timer);
        client.off('ready', onReady);
        client.off('end', onEnd);
      };

      const finishResolve = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const finishReject = (error: unknown): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      const onReady = (): void => {
        finishResolve();
      };

      const onEnd = (): void => {
        finishReject(new Error('Redis connection ended before becoming ready'));
      };

      const timer = setTimeout(() => {
        finishReject(new Error(`Timed out waiting for Redis client to become ready`));
      }, timeoutMs);

      client.once('ready', onReady);
      client.once('end', onEnd);

      if (client.status === 'wait') {
        void client.connect().catch((error: unknown) => {
          finishReject(error);
        });
      }
    }).finally(() => {
      this.readyPromises.delete(client);
    });

    this.readyPromises.set(client, promise);
    return promise;
  }

  async publish(matchId: string, event: WsServerMessage): Promise<void> {
    await this.ensureReady(this.publisher);
    const channel = matchChannelName(matchId);
    const stamped = stampEventBeforePublish(event, this.now);
    await this.publisher.publish(channel, JSON.stringify(stamped));
  }

  private isClosed(): boolean {
    return this.closed;
  }

  async subscribe(matchId: string, handler: MatchEventHandler): Promise<() => Promise<void>> {
    if (this.isClosed()) {
      throw new Error('Event bus is closed');
    }
    await this.ensureReady(this.subscriber);
    if (this.isClosed()) {
      throw new Error('Event bus is closed');
    }

    const channel = matchChannelName(matchId);
    let handlers = this.listeners.get(channel);
    const isFirstSubscriber = !handlers || handlers.size === 0;
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(channel, handlers);
    }
    handlers.add(handler);

    if (isFirstSubscriber) {
      const subPromise = this.subscriber.subscribe(channel).then(() => undefined);
      this.pendingSubscribes.set(channel, subPromise);
      try {
        await subPromise;
      } catch (error) {
        handlers.delete(handler);
        if (handlers.size === 0) {
          this.listeners.delete(channel);
        }
        throw error;
      } finally {
        this.pendingSubscribes.delete(channel);
      }
    } else {
      const inFlight = this.pendingSubscribes.get(channel);
      if (inFlight) {
        try {
          await inFlight;
        } catch (error) {
          handlers.delete(handler);
          if (handlers.size === 0) {
            this.listeners.delete(channel);
          }
          throw error;
        }
      }
    }

    let unsubscribed = false;
    return async () => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;
      const set = this.listeners.get(channel);
      if (!set) {
        return;
      }
      set.delete(handler);
      if (set.size === 0) {
        this.listeners.delete(channel);
        if (!this.closed && this.subscriber.status === 'ready') {
          await this.subscriber.unsubscribe(channel);
        }
      }
    };
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.subscriber.off('message', this.onMessage);
    const channels = [...this.listeners.keys()];
    this.listeners.clear();
    if (channels.length > 0 && this.subscriber.status === 'ready') {
      await this.subscriber.unsubscribe(...channels).catch(() => undefined);
    }
    if (this.subscriber.status !== 'end') {
      await this.subscriber.quit().catch(() => undefined);
    }
  }
}

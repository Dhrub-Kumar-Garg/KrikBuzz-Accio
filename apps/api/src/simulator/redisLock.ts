import crypto from 'node:crypto';
import type { Redis } from 'ioredis';

const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export interface RedisLockClient {
  set(
    key: string,
    value: string,
    pxToken: 'PX',
    ttlMs: number,
    nxToken: 'NX',
  ): Promise<'OK' | null>;
  eval(
    script: string,
    numKeys: number,
    key: string,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

export interface LeaderLock {
  readonly token: string;
  acquire(): Promise<boolean>;
  renew(): Promise<boolean>;
  release(): Promise<boolean>;
}

/**
 * Distributed leader lock backed by Redis `SET NX PX` with a unique owner token.
 * Renew and release execute Lua scripts so a lock owner never mutates another holder's lock.
 */
export class RedisLeaderLock implements LeaderLock {
  readonly token: string;

  constructor(
    private readonly redis: RedisLockClient,
    private readonly key: string,
    private readonly ttlMs: number,
    token: string = crypto.randomUUID(),
  ) {
    if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
      throw new RangeError('ttlMs must be a positive integer');
    }
    this.token = token;
  }

  async acquire(): Promise<boolean> {
    const result = await this.redis.set(this.key, this.token, 'PX', this.ttlMs, 'NX');
    return result === 'OK';
  }

  async renew(): Promise<boolean> {
    const result = await this.redis.eval(RENEW_SCRIPT, 1, this.key, this.token, this.ttlMs);
    return result === 1;
  }

  async release(): Promise<boolean> {
    const result = await this.redis.eval(RELEASE_SCRIPT, 1, this.key, this.token);
    return result === 1;
  }
}

export function createRedisLockClient(redis: Redis): RedisLockClient {
  return {
    async set(key, value, pxToken, ttlMs, nxToken) {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      return redis.set(key, value, pxToken, ttlMs, nxToken);
    },
    async eval(script, numKeys, key, ...args) {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      return redis.eval(script, numKeys, key, ...args);
    },
  };
}

import crypto from 'node:crypto';
import type { Redis } from 'ioredis';

const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call("ZREMRANGEBYSCORE", key, 0, now - window_ms)
local count = redis.call("ZCARD", key)
if count >= limit then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local retry_ms = window_ms
  if oldest[2] then
    retry_ms = math.max(1000, math.ceil((tonumber(oldest[2]) + window_ms) - now))
  end
  return { 0, math.ceil(retry_ms / 1000) }
end

redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, window_ms)
return { 1, 0 }
`;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

export interface RedisEvalClient {
  eval(
    script: string,
    numKeys: number,
    key: string,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

/**
 * Atomic Redis sliding-window rate limiter implemented with a Lua script.
 * Returns exact `retryAfterSeconds` for HTTP `Retry-After` headers when blocked.
 */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: RedisEvalClient,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const nowMs = this.now();
    const windowMs = windowSeconds * 1000;
    const member = `${String(nowMs)}:${crypto.randomUUID()}`;
    const raw = await this.redis.eval(
      SLIDING_WINDOW_SCRIPT,
      1,
      key,
      nowMs,
      windowMs,
      limit,
      member,
    );

    if (!Array.isArray(raw) || raw.length < 2) {
      throw new Error('Unexpected Redis rate limiter response');
    }

    const allowed = Number(raw[0]) === 1;
    const retryAfterSeconds = Math.max(0, Number(raw[1]));
    return { allowed, retryAfterSeconds };
  }
}

export function createRedisEvalClient(redis: Redis): RedisEvalClient {
  return {
    async eval(script, numKeys, key, ...args) {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      return redis.eval(script, numKeys, key, ...args);
    },
  };
}

/** In-memory sliding-window rate limiter for deterministic unit tests. */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const nowMs = this.now();
    const windowMs = windowSeconds * 1000;
    const cutoff = nowMs - windowMs;

    const existing = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (existing.length >= limit) {
      const oldest = existing[0] ?? nowMs;
      const retryMs = Math.max(1000, Math.ceil(oldest + windowMs - nowMs));
      this.buckets.set(key, existing);
      return Promise.resolve({
        allowed: false,
        retryAfterSeconds: Math.ceil(retryMs / 1000),
      });
    }

    existing.push(nowMs);
    this.buckets.set(key, existing);
    return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
  }
}

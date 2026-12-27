import { Redis } from 'ioredis';
import { withTimeout } from './db.js';

export function createRedisClient(redisUrl: string, timeoutMs: number): Redis {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: timeoutMs,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy(times) {
      return Math.min(times * 250, 2000);
    },
  });

  // Prevent unhandled error events when Redis is temporarily unavailable.
  client.on('error', () => {
    // Health probes surface connection failures as HTTP 503.
  });

  return client;
}

export async function checkRedisConnection(client: Redis, timeoutMs: number): Promise<boolean> {
  try {
    if (client.status === 'wait') {
      await withTimeout(client.connect(), timeoutMs, 'Redis connect');
    }
    const result: string = await withTimeout(client.ping(), timeoutMs, 'Redis ping');
    return result === 'PONG';
  } catch {
    return false;
  }
}

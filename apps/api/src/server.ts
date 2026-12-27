import http from 'node:http';
import { createApp } from './app.js';
import { PostgresUserRepository } from './auth/repository.js';
import { checkPostgresConnection, createPostgresPool } from './db.js';
import { loadDotEnv, loadEnv } from './env.js';
import { PostgresMatchRepository } from './matches/repository.js';
import { RedisMatchEventBus } from './realtime/eventBus.js';
import { attachMatchWsHub, persistedBallToWsMessage } from './realtime/wsHub.js';
import { checkRedisConnection, createRedisClient } from './redis.js';
import { advanceOneBall } from './simulator/engine.js';
import { createRedisLockClient, RedisLeaderLock } from './simulator/redisLock.js';
import { DEFAULT_LOCK_TTL_MS, SimulatorRunner } from './simulator/runner.js';

function startServer(): void {
  loadDotEnv();
  const env = loadEnv();

  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required to start the API server');
  }
  if (!env.REDIS_URL) {
    throw new Error('REDIS_URL is required to start the API server');
  }
  if (!env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required to start the API server');
  }

  const pool = createPostgresPool(env.DATABASE_URL, env.HEALTH_CHECK_TIMEOUT_MS);
  const redis = createRedisClient(env.REDIS_URL, env.HEALTH_CHECK_TIMEOUT_MS);
  const redisSubscriber = createRedisClient(env.REDIS_URL, env.HEALTH_CHECK_TIMEOUT_MS);
  const users = new PostgresUserRepository(pool);
  const matches = new PostgresMatchRepository(pool);
  const eventBus = new RedisMatchEventBus(redis, redisSubscriber);

  const app = createApp({
    checkPostgres: () => checkPostgresConnection(pool, env.HEALTH_CHECK_TIMEOUT_MS),
    checkRedis: () => checkRedisConnection(redis, env.HEALTH_CHECK_TIMEOUT_MS),
    corsOrigins: env.corsOrigins,
    bodyLimit: env.BODY_LIMIT,
    auth: {
      users,
      jwtSecret: env.JWT_SECRET,
      jwtExpiresIn: env.JWT_EXPIRES_IN,
    },
    matches,
  });

  const server = http.createServer(app);
  const wsHub = attachMatchWsHub(server, {
    matches,
    eventBus,
  });

  let simulator: SimulatorRunner | null = null;
  if (env.ENABLE_SIMULATOR) {
    const lockKey = `krikbuzz:sim:lock:${env.DEMO_MATCH_ID}`;
    const lock = new RedisLeaderLock(createRedisLockClient(redis), lockKey, DEFAULT_LOCK_TTL_MS);
    simulator = new SimulatorRunner({
      matchId: env.DEMO_MATCH_ID,
      intervalMs: env.SIMULATOR_INTERVAL_MS,
      lock,
      advance: (matchId, minGapMs) => advanceOneBall(pool, matchId, { minGapMs }),
      onBall: (result) =>
        eventBus.publish(result.ball.matchId, persistedBallToWsMessage(result.ball)),
    });
  }

  server.listen(env.PORT, env.HOST, () => {
    console.info(`Krikbuzz API listening on http://${env.HOST}:${String(env.PORT)}`);
    if (simulator) {
      simulator.start();
      console.info(
        `Ball simulator enabled for match "${env.DEMO_MATCH_ID}" every ${String(env.SIMULATOR_INTERVAL_MS)}ms`,
      );
    }
  });

  const shutdown = (signal: string): void => {
    console.info(`Received ${signal}, shutting down gracefully...`);
    const stopSimulator = simulator ? simulator.stop() : Promise.resolve();
    void stopSimulator
      .then(() => wsHub.close())
      .then(() => eventBus.close())
      .finally(() => {
        server.close(() => {
          void Promise.allSettled([pool.end(), redis.quit()]).finally(() => {
            process.exit(0);
          });
        });
      });
  };

  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
}

startServer();

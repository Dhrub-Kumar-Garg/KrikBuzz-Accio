import http from 'node:http';
import { createApp } from './app.js';
import { PostgresAskDataProvider } from './ask/routes.js';
import { PostgresUserRepository } from './auth/repository.js';
import { PostgresChatRepository } from './chat/repository.js';
import {
  buildValidationContextFromRoster,
  CommentaryWorker,
  PostgresCommentaryStore,
} from './commentary/worker.js';
import { checkPostgresConnection, createPostgresPool } from './db.js';
import { loadDotEnv, loadEnv } from './env.js';
import { createLlmAdapterFromEnv } from './llm/adapter.js';
import { PostgresMatchRepository } from './matches/repository.js';
import { PostgresPredictionRepository } from './predictions/repository.js';
import { createRedisEvalClient, RedisRateLimiter } from './rateLimit/redisRateLimiter.js';
import { RedisMatchEventBus } from './realtime/eventBus.js';
import {
  attachMatchWsHub,
  persistedBallToBall,
  persistedBallToWsMessage,
} from './realtime/wsHub.js';
import { checkRedisConnection, createRedisClient } from './redis.js';
import { advanceOneBall, type AdvanceBallResult } from './simulator/engine.js';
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
  const predictions = new PostgresPredictionRepository(pool);
  const chat = new PostgresChatRepository(pool);
  const askData = new PostgresAskDataProvider(pool);
  const eventBus = new RedisMatchEventBus(redis, redisSubscriber);
  const rateLimiter = new RedisRateLimiter(createRedisEvalClient(redis));
  const llm = createLlmAdapterFromEnv(env);
  const commentaryStore = new PostgresCommentaryStore(pool);

  let simulator: SimulatorRunner | null = null;
  const commentaryWorker = new CommentaryWorker({
    matchId: env.DEMO_MATCH_ID,
    llm,
    store: commentaryStore,
    eventBus,
    isLeader: () => simulator?.isLeader() ?? false,
    timeoutMs: env.LLM_TIMEOUT_MS,
  });

  const advanceAndPublish = async (
    matchId: string,
    minGapMs?: number,
  ): Promise<AdvanceBallResult> => {
    const result = await advanceOneBall(pool, matchId, minGapMs !== undefined ? { minGapMs } : {});
    if (!result.skipped) {
      await eventBus.publish(result.ball.matchId, persistedBallToWsMessage(result.ball));
      if (result.overSettlement) {
        await eventBus.publish(result.ball.matchId, {
          type: 'over_scored',
          ...result.overSettlement,
        });
      }
      // Enqueue commentary after ball broadcast and never await so AI cannot block live cadence.
      commentaryWorker.enqueue({
        matchId: result.ball.matchId,
        ball: result.ball,
        context: buildValidationContextFromRoster(result.ball, result.roster),
      });
    }
    return result;
  };

  const app = createApp({
    checkPostgres: () => checkPostgresConnection(pool, env.HEALTH_CHECK_TIMEOUT_MS),
    checkRedis: () => checkRedisConnection(redis, env.HEALTH_CHECK_TIMEOUT_MS),
    corsOrigins: env.corsOrigins,
    bodyLimit: env.BODY_LIMIT,
    auth: {
      users,
      jwtSecret: env.JWT_SECRET,
      jwtExpiresIn: env.JWT_EXPIRES_IN,
      loginRateLimiter: rateLimiter,
    },
    matches,
    predictions,
    chat: {
      chat,
      eventBus,
      rateLimiter,
      llm,
      rateLimitMax: env.CHAT_RATE_LIMIT_MAX,
      rateLimitWindowSeconds: env.CHAT_RATE_LIMIT_WINDOW_SECONDS,
    },
    ask: {
      data: askData,
      rateLimiter,
      llm,
    },
    simulateBall: async (matchId: string) => {
      const result = await advanceAndPublish(matchId);
      if (result.skipped) {
        throw new Error('Unexpected skip during admin simulate');
      }
      return persistedBallToBall(result.ball);
    },
  });

  const server = http.createServer(app);
  const wsHub = attachMatchWsHub(server, {
    matches,
    eventBus,
  });

  if (env.ENABLE_SIMULATOR) {
    const lockKey = `krikbuzz:sim:lock:${env.DEMO_MATCH_ID}`;
    const lock = new RedisLeaderLock(createRedisLockClient(redis), lockKey, DEFAULT_LOCK_TTL_MS);
    simulator = new SimulatorRunner({
      matchId: env.DEMO_MATCH_ID,
      intervalMs: env.SIMULATOR_INTERVAL_MS,
      lock,
      advance: (matchId, minGapMs) => advanceAndPublish(matchId, minGapMs),
    });
  }

  server.listen(env.PORT, env.HOST, () => {
    console.info(`Krikbuzz API listening on http://${env.HOST}:${String(env.PORT)}`);
    if (simulator) {
      simulator.start();
      commentaryWorker.start();
      console.info(
        `Ball simulator enabled for match "${env.DEMO_MATCH_ID}" every ${String(env.SIMULATOR_INTERVAL_MS)}ms (llm=${llm ? `${llm.provider}/${llm.model}` : 'disabled'})`,
      );
    }
  });

  const shutdown = (signal: string): void => {
    console.info(`Received ${signal}, shutting down gracefully...`);
    const stopSimulator = simulator ? simulator.stop() : Promise.resolve();
    void stopSimulator
      .then(() => commentaryWorker.stop())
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

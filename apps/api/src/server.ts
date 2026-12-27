import http from 'node:http';
import { createApp } from './app.js';
import { PostgresAskDataProvider } from './ask/routes.js';
import { PostgresUserRepository } from './auth/repository.js';
import { PostgresChatRepository } from './chat/repository.js';
import { PostgresLeagueRepository } from './leagues/repository.js';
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
import { PostgresPushRepository } from './push/repository.js';
import { RedisPushGuardStore, WebPushSender, WicketPushWorker } from './push/service.js';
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
import { InningsSummaryWorker, PostgresInningsSummaryStore } from './summary/worker.js';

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
  const leagues = new PostgresLeagueRepository(pool);
  const chat = new PostgresChatRepository(pool);
  const askData = new PostgresAskDataProvider(pool);
  const eventBus = new RedisMatchEventBus(redis, redisSubscriber);
  const rateLimiter = new RedisRateLimiter(createRedisEvalClient(redis));
  const llm = createLlmAdapterFromEnv(env);
  const commentaryStore = new PostgresCommentaryStore(pool);
  const summaryStore = new PostgresInningsSummaryStore(pool);
  const pushRepository = new PostgresPushRepository(pool);
  const pushSender =
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
      ? new WebPushSender({
          subject: env.VAPID_SUBJECT ?? 'mailto:admin@example.com',
          publicKey: env.VAPID_PUBLIC_KEY,
          privateKey: env.VAPID_PRIVATE_KEY,
        })
      : null;

  let simulator: SimulatorRunner | null = null;
  let wsHub: ReturnType<typeof attachMatchWsHub> | null = null;
  const isLeader = (): boolean => simulator?.isLeader() ?? false;

  const pushWorker = new WicketPushWorker({
    repository: pushRepository,
    sender: pushSender,
    guard: new RedisPushGuardStore(redis),
    isLeader,
  });

  const commentaryWorker = new CommentaryWorker({
    matchId: env.DEMO_MATCH_ID,
    llm,
    store: commentaryStore,
    eventBus,
    isLeader,
    timeoutMs: env.LLM_TIMEOUT_MS,
  });

  const summaryWorker = new InningsSummaryWorker({
    matchId: env.DEMO_MATCH_ID,
    llm,
    store: summaryStore,
    eventBus,
    isLeader,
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
      // Enqueue commentary & innings summary after broadcast without blocking live cadence.
      commentaryWorker.enqueue({
        matchId: result.ball.matchId,
        ball: result.ball,
        context: buildValidationContextFromRoster(result.ball, result.roster),
      });
      if (result.inningsCompleted) {
        summaryWorker.enqueue({
          matchId: result.ball.matchId,
          cycle: result.ball.cycle,
          innings: result.ball.innings,
        });
      }
      if (result.ball.isWicket) {
        // Asynchronous lock-holder-only wicket alert; never blocks live broadcast.
        pushWorker.enqueue(result.ball);
      }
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
    leagues,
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
    summaries: summaryStore,
    push: {
      repository: pushRepository,
      worker: pushWorker,
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
      rateLimiter,
    },
    simulateBall: async (matchId: string) => {
      const result = await advanceAndPublish(matchId);
      if (result.skipped) {
        throw new Error('Unexpected skip during admin simulate');
      }
      return persistedBallToBall(result.ball);
    },
    getStats: async () => ({
      instanceId: env.INSTANCE_ID,
      connectedClients: wsHub?.getConnectedClients() ?? 0,
      lastSeq: (await matches.getLatestSeq(env.DEMO_MATCH_ID)) ?? 0,
      isLeader: isLeader(),
    }),
  });

  const server = http.createServer(app);
  wsHub = attachMatchWsHub(server, {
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
    console.info(
      `Krikbuzz API [${env.INSTANCE_ID}] listening on http://${env.HOST}:${String(env.PORT)}`,
    );
    if (simulator) {
      simulator.start();
      commentaryWorker.start();
      summaryWorker.start();
      console.info(
        `Ball simulator enabled for match "${env.DEMO_MATCH_ID}" every ${String(env.SIMULATOR_INTERVAL_MS)}ms (llm=${llm ? `${llm.provider}/${llm.model}` : 'disabled'})`,
      );
    }
  });

  const shutdown = (signal: string): void => {
    console.info(`Received ${signal}, shutting down gracefully...`);
    const stopSimulator = simulator ? simulator.stop() : Promise.resolve();
    const activeWsHub = wsHub;
    void stopSimulator
      .then(() => Promise.allSettled([commentaryWorker.stop(), summaryWorker.stop()]))
      .then(() => activeWsHub.close())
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

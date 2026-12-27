import http from 'node:http';
import { createApp } from './app.js';
import { PostgresUserRepository } from './auth/repository.js';
import { checkPostgresConnection, createPostgresPool } from './db.js';
import { loadDotEnv, loadEnv } from './env.js';
import { checkRedisConnection, createRedisClient } from './redis.js';
import { attachWsEcho } from './ws.js';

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
  const users = new PostgresUserRepository(pool);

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
  });

  const server = http.createServer(app);
  const wsEcho = attachWsEcho(server);

  server.listen(env.PORT, env.HOST, () => {
    console.info(`Krikbuzz API listening on http://${env.HOST}:${String(env.PORT)}`);
  });

  const shutdown = (signal: string): void => {
    console.info(`Received ${signal}, shutting down gracefully...`);
    void wsEcho.close().finally(() => {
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

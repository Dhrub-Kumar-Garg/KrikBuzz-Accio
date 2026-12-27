import { Pool } from 'pg';

export function createPostgresPool(databaseUrl: string, timeoutMs: number): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: timeoutMs,
    idleTimeoutMillis: 30000,
    statement_timeout: timeoutMs,
  });
}

export async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${String(timeoutMs)}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function checkPostgresConnection(pool: Pool, timeoutMs: number): Promise<boolean> {
  try {
    await withTimeout(pool.query('SELECT 1 AS ok'), timeoutMs, 'PostgreSQL health check');
    return true;
  } catch {
    return false;
  }
}

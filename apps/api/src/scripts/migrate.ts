import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostgresPool } from '../db.js';
import { loadDotEnv, loadEnv } from '../env.js';

async function runMigrations(): Promise<void> {
  loadDotEnv();
  const env = loadEnv();
  const migrationUrl = env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL;
  if (!migrationUrl) {
    throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required to run migrations');
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(currentDir, '../../migrations');
  const pool = createPostgresPool(migrationUrl, 10000);

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const entries = await fs.readdir(migrationsDir);
    const sqlFiles = entries.filter((file) => file.endsWith('.sql')).sort();

    const appliedResult = await pool.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(appliedResult.rows.map((row) => row.name));

    for (const file of sqlFiles) {
      if (applied.has(file)) {
        continue;
      }

      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.info(`Applied migration: ${file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    console.info('Migrations up to date.');
  } finally {
    await pool.end();
  }
}

runMigrations().catch((error: unknown) => {
  console.error('Migration failed:', error);
  process.exit(1);
});

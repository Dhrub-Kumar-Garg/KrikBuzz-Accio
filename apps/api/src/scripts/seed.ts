import crypto from 'node:crypto';
import { hashPassword } from '../auth/password.js';
import { createPostgresPool } from '../db.js';
import { loadDotEnv, loadEnv } from '../env.js';
import { DEMO_ROSTER, DEMO_TEAM_A_NAME, DEMO_TEAM_B_NAME } from './demoRoster.js';

async function runSeed(): Promise<void> {
  loadDotEnv();
  const env = loadEnv();
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required to run db:seed');
  }

  const pool = createPostgresPool(env.DATABASE_URL, 10000);
  try {
    await pool.query(
      `
      INSERT INTO matches (
        id, name, team_a, team_b, status, total_overs, current_cycle, current_innings, current_over, last_seq, target, roster_json
      )
      VALUES ($1, $2, $3, $4, 'live', $5, 1, 1, 1, 0, NULL, $6::jsonb)
      ON CONFLICT (id) DO UPDATE
        SET name = EXCLUDED.name,
            team_a = EXCLUDED.team_a,
            team_b = EXCLUDED.team_b,
            roster_json = EXCLUDED.roster_json
      `,
      [
        env.DEMO_MATCH_ID,
        'Krikbuzz Live Demo Match',
        DEMO_TEAM_A_NAME,
        DEMO_TEAM_B_NAME,
        env.DEMO_OVERS_PER_INNINGS,
        JSON.stringify(DEMO_ROSTER),
      ],
    );
    console.info(`Ensured demo match "${env.DEMO_MATCH_ID}" exists with 11-player rosters.`);

    if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
      const email = env.ADMIN_EMAIL.toLowerCase();
      const passwordHash = await hashPassword(env.ADMIN_PASSWORD);
      const adminId = crypto.randomUUID();

      await pool.query(
        `
        INSERT INTO users (id, email, name, password_hash, role)
        VALUES ($1, $2, $3, $4, 'admin')
        ON CONFLICT (email) DO UPDATE
          SET name = EXCLUDED.name,
              password_hash = EXCLUDED.password_hash,
              role = 'admin'
        `,
        [adminId, email, env.ADMIN_NAME, passwordHash],
      );
      console.info(`Ensured admin account "${email}" exists.`);
    } else {
      console.info('Skipping admin seed because ADMIN_EMAIL or ADMIN_PASSWORD is not set.');
    }
  } finally {
    await pool.end();
  }
}

runSeed().catch((error: unknown) => {
  console.error('Seed failed:', error);
  process.exit(1);
});

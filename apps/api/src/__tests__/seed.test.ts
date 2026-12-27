import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchRosterSchema } from '@krikbuzz/shared';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';

describe('database migrations, demo roster, and bcrypt password hashing', () => {
  it('uses numbered SQL migration files in ascending order', async () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const migrationsDir = path.resolve(currentDir, '../../migrations');
    const files = (await fs.readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();

    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const file of files) {
      expect(file).toMatch(/^\d{3}_[a-z0-9_]+\.sql$/);
    }
    expect(files).toContain('001_initial_schema.sql');
    expect(files).toContain('002_align_schema.sql');
  });

  it('defines two fictional teams of 11 players with at least 5 bowlers each', () => {
    const parsed = matchRosterSchema.parse(DEMO_ROSTER);
    expect(parsed.teamA.players).toHaveLength(11);
    expect(parsed.teamB.players).toHaveLength(11);
    expect(parsed.teamA.players.filter((p) => p.isBowler).length).toBeGreaterThanOrEqual(5);
    expect(parsed.teamB.players.filter((p) => p.isBowler).length).toBeGreaterThanOrEqual(5);
  });

  it('hashes and verifies passwords using bcrypt', async () => {
    const hash = await hashPassword('SuperSecretPassword!9');
    expect(hash).toMatch(/^\$2[ab]\$10\$/);
    expect(await verifyPassword('SuperSecretPassword!9', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
    expect(await verifyPassword('SuperSecretPassword!9', 'scrypt$legacy$hash')).toBe(false);
  });
});

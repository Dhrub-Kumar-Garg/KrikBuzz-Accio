import type { PoolClient, QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';
import { advanceOneBallWithClient, generateWeightedLegalOutcome } from '../simulator/engine.js';
import { RedisLeaderLock, type RedisLockClient } from '../simulator/redisLock.js';
import { SimulatorRunner } from '../simulator/runner.js';

interface FakeMatchRow {
  id: string;
  team_a: string;
  team_b: string;
  total_overs: number;
  current_cycle: number;
  current_innings: number;
  current_over: number;
  last_seq: number;
  target: number | null;
  roster_json: unknown;
}

interface FakeBallRow {
  match_id: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  is_legal: boolean;
  batting_team: string;
  bowling_team: string;
  batter: string;
  non_striker: string;
  bowler: string;
  runs_bat: number;
  extras: number;
  extra_type: 'wide' | 'noball' | 'bye' | 'legbye' | null;
  wicket_type: 'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped' | 'hit_wicket' | null;
  player_out: string | null;
  server_ts: Date;
}

function makeQueryResult(rows: unknown[], rowCount: number = rows.length): QueryResult {
  return {
    rows,
    rowCount,
    command: '',
    oid: 0,
    fields: [],
  };
}

/**
 * In-memory Postgres transaction simulator with real per-match row mutex serialization
 * to verify `SELECT ... FOR UPDATE`, atomic seq increment, cycle rollover, and restart resume.
 */
class FakeTransactionalDb {
  readonly matches = new Map<string, FakeMatchRow>();
  readonly balls: FakeBallRow[] = [];
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(match: FakeMatchRow) {
    this.matches.set(match.id, { ...match });
  }

  async runInClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    let releaseLock: () => void = () => {
      // replaced synchronously inside Promise executor
    };
    let inTx = false;
    let snapshotMatches: Map<string, FakeMatchRow> | null = null;
    let snapshotBalls: FakeBallRow[] | null = null;

    const client = {
      query: async (sql: string, params: unknown[] = []): Promise<QueryResult> => {
        const normalized = sql.trim().replace(/\s+/g, ' ');
        if (normalized === 'BEGIN') {
          inTx = true;
          return makeQueryResult([], 0);
        }
        if (normalized === 'COMMIT') {
          inTx = false;
          snapshotMatches = null;
          snapshotBalls = null;
          releaseLock();
          return makeQueryResult([], 0);
        }
        if (normalized === 'ROLLBACK') {
          if (inTx && snapshotMatches && snapshotBalls) {
            this.matches.clear();
            for (const [k, v] of snapshotMatches) {
              this.matches.set(k, v);
            }
            this.balls.length = 0;
            this.balls.push(...snapshotBalls);
          }
          inTx = false;
          snapshotMatches = null;
          snapshotBalls = null;
          releaseLock();
          return makeQueryResult([], 0);
        }
        if (normalized.includes('FROM matches') && normalized.includes('FOR UPDATE')) {
          const prev = this.lockQueue;
          let unlock: () => void = () => {
            // replaced below
          };
          this.lockQueue = new Promise<void>((resolve) => {
            unlock = resolve;
          });
          await prev;
          releaseLock = unlock;
          snapshotMatches = new Map(
            [...this.matches.entries()].map(([key, value]) => [key, { ...value }]),
          );
          snapshotBalls = this.balls.map((row) => ({ ...row }));

          const matchId = params[0] as string;
          const row = this.matches.get(matchId);
          return makeQueryResult(row ? [{ ...row }] : []);
        }
        if (normalized.includes('SELECT server_ts FROM balls')) {
          const matchId = params[0] as string;
          const seq = params[1] as number;
          const found = this.balls.find((b) => b.match_id === matchId && b.seq === seq);
          return makeQueryResult(found ? [{ server_ts: found.server_ts }] : []);
        }
        if (normalized.includes('FROM balls WHERE match_id = $1 AND cycle = $2')) {
          const matchId = params[0] as string;
          const cycle = params[1] as number;
          const rows = this.balls
            .filter((b) => b.match_id === matchId && b.cycle === cycle)
            .sort((a, b) => a.seq - b.seq);
          return makeQueryResult(rows);
        }
        if (normalized.startsWith('INSERT INTO balls')) {
          const matchId = params[0] as string;
          const seq = params[1] as number;
          if (this.balls.some((b) => b.match_id === matchId && b.seq === seq)) {
            throw new Error(`Duplicate seq ${String(seq)}`);
          }
          this.balls.push({
            match_id: matchId,
            seq,
            cycle: params[2] as number,
            innings: params[3] as 1 | 2,
            over: params[4] as number,
            ball: params[5] as number,
            is_legal: params[6] as boolean,
            batting_team: params[7] as string,
            bowling_team: params[8] as string,
            batter: params[9] as string,
            non_striker: params[10] as string,
            bowler: params[11] as string,
            runs_bat: params[12] as number,
            extras: params[13] as number,
            extra_type: params[14] as FakeBallRow['extra_type'],
            wicket_type: params[17] as FakeBallRow['wicket_type'],
            player_out: params[18] as string | null,
            server_ts: new Date(params[25] as string),
          });
          return makeQueryResult([], 1);
        }
        if (normalized.startsWith('UPDATE matches')) {
          const matchId = params[5] as string;
          const existing = this.matches.get(matchId);
          if (existing) {
            existing.last_seq = params[0] as number;
            existing.current_cycle = params[1] as number;
            existing.current_innings = params[2] as number;
            existing.current_over = params[3] as number;
            existing.target = params[4] as number | null;
          }
          return makeQueryResult([], existing ? 1 : 0);
        }
        if (normalized.includes('COALESCE(SUM(runs_bat + extras)')) {
          return makeQueryResult([{ over_runs: 0 }], 1);
        }
        if (normalized.startsWith('UPDATE predictions')) {
          return makeQueryResult([], 0);
        }
        throw new Error(`Unexpected SQL in fake DB: ${normalized}`);
      },
    } as unknown as PoolClient;

    return fn(client);
  }
}

class FakeRedisLockBackend implements RedisLockClient {
  private readonly store = new Map<string, { value: string; expiresAt: number }>();

  set(
    key: string,
    value: string,
    _pxToken: 'PX',
    ttlMs: number,
    _nxToken: 'NX',
  ): Promise<'OK' | null> {
    const existing = this.store.get(key);
    const now = Date.now();
    if (existing && existing.expiresAt > now) {
      return Promise.resolve(null);
    }
    this.store.set(key, { value, expiresAt: now + ttlMs });
    return Promise.resolve('OK');
  }

  eval(
    script: string,
    _numKeys: number,
    key: string,
    ...args: (string | number)[]
  ): Promise<unknown> {
    const existing = this.store.get(key);
    const token = String(args[0]);
    if (existing?.value !== token) {
      return Promise.resolve(0);
    }
    if (script.includes('PEXPIRE')) {
      existing.expiresAt = Date.now() + Number(args[1]);
      return Promise.resolve(1);
    }
    if (script.includes('DEL')) {
      this.store.delete(key);
      return Promise.resolve(1);
    }
    return Promise.resolve(0);
  }
}

describe('ball simulator engine and Redis leader lock', () => {
  it('generates valid legal weighted outcomes', () => {
    const seenRuns = new Set<number>();
    let wickets = 0;
    for (let i = 0; i < 1000; i += 1) {
      const outcome = generateWeightedLegalOutcome(() => (i + 0.5) / 1000);
      expect([0, 1, 2, 3, 4, 6]).toContain(outcome.runsBat);
      seenRuns.add(outcome.runsBat);
      if (outcome.wicketType !== null) {
        wickets += 1;
      }
    }
    expect(seenRuns).toEqual(new Set([0, 1, 2, 3, 4, 6]));
    expect(wickets).toBeGreaterThan(0);
  });

  it('produces unique contiguous seq under concurrent calls, rolls cycle on completion, and resumes on restart', async () => {
    const db = new FakeTransactionalDb({
      id: 'demo',
      team_a: DEMO_ROSTER.teamA.name,
      team_b: DEMO_ROSTER.teamB.name,
      total_overs: 1, // 6 balls per innings, 12 total -> quick cycle rollover check
      current_cycle: 1,
      current_innings: 1,
      current_over: 1,
      last_seq: 0,
      target: null,
      roster_json: DEMO_ROSTER,
    });

    // Always return a single (1 run) -> deterministic 6-ball innings, no wicket
    const deterministicRng = () => 0.4;
    let tickTime = new Date('2026-12-27T06:00:00.000Z').getTime();

    // 1. Fire 8 concurrent calls at once -> must serialize via FOR UPDATE with unique contiguous seq 1..8
    const batch1 = await Promise.all(
      Array.from({ length: 8 }, () =>
        db.runInClient((client) =>
          advanceOneBallWithClient(client, 'demo', {
            rng: deterministicRng,
            now: () => new Date((tickTime += 3000)),
          }),
        ),
      ),
    );

    const seqs1 = batch1
      .filter((r): r is Extract<typeof r, { skipped: false }> => !r.skipped)
      .map((r) => r.ball.seq)
      .sort((a, b) => a - b);
    expect(seqs1).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    // Innings 1 completed at ball 6; ball 7 started innings 2 immediately (no pause!)
    expect(db.balls.find((b) => b.seq === 6)?.innings).toBe(1);
    expect(db.balls.find((b) => b.seq === 7)?.innings).toBe(2);
    expect(db.balls.find((b) => b.seq === 7)?.cycle).toBe(1);

    // 2. Simulate process restart: new runner advances remaining innings 2 + rolls over to cycle 2
    const batch2 = await Promise.all(
      Array.from({ length: 6 }, () =>
        db.runInClient((client) =>
          advanceOneBallWithClient(client, 'demo', {
            rng: deterministicRng,
            now: () => new Date((tickTime += 3000)),
          }),
        ),
      ),
    );

    const seqs2 = batch2
      .filter((r): r is Extract<typeof r, { skipped: false }> => !r.skipped)
      .map((r) => r.ball.seq)
      .sort((a, b) => a - b);
    expect(seqs2).toEqual([9, 10, 11, 12, 13, 14]);

    // Ball 12 finishes cycle 1 (innings 2 tied at 6/0 in 1 over); ball 13 starts cycle 2 with seq=13 (never resets!)
    expect(db.balls.find((b) => b.seq === 12)?.cycle).toBe(1);
    expect(db.balls.find((b) => b.seq === 13)?.cycle).toBe(2);
    expect(db.balls.find((b) => b.seq === 13)?.innings).toBe(1);
    expect(db.matches.get('demo')?.last_seq).toBe(14);
    expect(db.matches.get('demo')?.current_cycle).toBe(2);
  });

  it('skips advancing when the previous ball is under 2 seconds old', async () => {
    const db = new FakeTransactionalDb({
      id: 'demo',
      team_a: DEMO_ROSTER.teamA.name,
      team_b: DEMO_ROSTER.teamB.name,
      total_overs: 5,
      current_cycle: 1,
      current_innings: 1,
      current_over: 1,
      last_seq: 0,
      target: null,
      roster_json: DEMO_ROSTER,
    });

    const t0 = new Date('2026-12-27T06:00:00.000Z');
    const first = await db.runInClient((client) =>
      advanceOneBallWithClient(client, 'demo', { minGapMs: 2000, now: () => t0, rng: () => 0.4 }),
    );
    expect(first.skipped).toBe(false);

    const tooSoon = await db.runInClient((client) =>
      advanceOneBallWithClient(client, 'demo', {
        minGapMs: 2000,
        now: () => new Date(t0.getTime() + 1999),
        rng: () => 0.4,
      }),
    );
    expect(tooSoon).toEqual({ skipped: true, reason: 'too_recent' });

    const allowed = await db.runInClient((client) =>
      advanceOneBallWithClient(client, 'demo', {
        minGapMs: 2000,
        now: () => new Date(t0.getTime() + 2000),
        rng: () => 0.4,
      }),
    );
    expect(allowed.skipped).toBe(false);
    if (!allowed.skipped) {
      expect(allowed.ball.seq).toBe(2);
    }
  });

  it('enforces single-leader execution via Redis SET NX PX token-checked lock', async () => {
    const redis = new FakeRedisLockBackend();
    const lockA = new RedisLeaderLock(redis, 'krikbuzz:sim:lock:demo', 10_000, 'token-A');
    const lockB = new RedisLeaderLock(redis, 'krikbuzz:sim:lock:demo', 10_000, 'token-B');

    let advancesA = 0;
    let advancesB = 0;

    const db = new FakeTransactionalDb({
      id: 'demo',
      team_a: DEMO_ROSTER.teamA.name,
      team_b: DEMO_ROSTER.teamB.name,
      total_overs: 5,
      current_cycle: 1,
      current_innings: 1,
      current_over: 1,
      last_seq: 0,
      target: null,
      roster_json: DEMO_ROSTER,
    });

    const runnerA = new SimulatorRunner({
      matchId: 'demo',
      intervalMs: 2500,
      lock: lockA,
      advance: (matchId, minGapMs) => {
        advancesA += 1;
        return db.runInClient((client) =>
          advanceOneBallWithClient(client, matchId, { minGapMs, rng: () => 0.4 }),
        );
      },
    });
    const runnerB = new SimulatorRunner({
      matchId: 'demo',
      intervalMs: 2500,
      lock: lockB,
      advance: (matchId, minGapMs) => {
        advancesB += 1;
        return db.runInClient((client) =>
          advanceOneBallWithClient(client, matchId, { minGapMs, rng: () => 0.4 }),
        );
      },
    });

    // Runner A acquires lock; Runner B must skip
    await runnerA.runTick();
    await runnerB.runTick();
    expect(advancesA).toBe(1);
    expect(advancesB).toBe(0);

    // Wrong token cannot renew or release Runner A's lock
    expect(await lockB.renew()).toBe(false);
    expect(await lockB.release()).toBe(false);
    expect(await lockA.renew()).toBe(true);

    // Stop A releases lock via token check; now Runner B takes over seamlessly
    await runnerA.stop();
    await runnerB.runTick();
    expect(advancesB).toBe(1);
    await runnerB.stop();
  });
});

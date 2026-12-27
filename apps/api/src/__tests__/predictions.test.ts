import type { PoolClient, QueryResult } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  computeMatchScorecard,
  wsServerMessageSchema,
  type CreatePredictionRequest,
  type Innings,
  type LeaderboardEntry,
  type Prediction,
  type PredictionBucket,
  type PredictionDistributionResponse,
  type PublicUser,
  type ScorecardBall,
} from '@krikbuzz/shared';
import { createApp } from '../app.js';
import { signJwt } from '../auth/jwt.js';
import type { CreateUserInput, StoredUser, UserRepository } from '../auth/repository.js';
import {
  DistributionLockedError,
  DuplicatePredictionError,
  PredictionLockedError,
  type PredictionRepository,
} from '../predictions/repository.js';
import {
  resolveNextPredictableOver,
  settleOverPredictions,
  voidOpenPredictions,
} from '../predictions/service.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';

const TEST_SECRET = 'test-secret-key-with-at-least-32-characters';

function makeLegalBall(
  seq: number,
  innings: Innings,
  over: number,
  ball: number,
  runsBat = 1,
  wicketType: ScorecardBall['wicketType'] = null,
  playerOut: string | null = null,
): ScorecardBall {
  return {
    seq,
    innings,
    over,
    ball,
    isLegal: true,
    battingTeam: innings === 1 ? DEMO_ROSTER.teamA.name : DEMO_ROSTER.teamB.name,
    bowlingTeam: innings === 1 ? DEMO_ROSTER.teamB.name : DEMO_ROSTER.teamA.name,
    batter: 'Aarav Kulkarni',
    nonStriker: 'Rohan Deshmukh',
    bowler: 'Darshan Bhat',
    runsBat,
    extras: 0,
    extraType: null,
    wicketType,
    playerOut,
  };
}

function makeQueryResult(rows: unknown[], rowCount: number = rows.length): QueryResult {
  return { rows, rowCount, command: '', oid: 0, fields: [] };
}

interface FakePredictionRow {
  id: string;
  userId: string;
  matchId: string;
  cycle: number;
  innings: Innings;
  over: number;
  bucket: PredictionBucket;
  status: 'open' | 'scored' | 'void';
  points: number | null;
  actualBucket: PredictionBucket | null;
  scoredAt: string | null;
}

function createFakeSettlementClient(
  overRuns: number,
  predictions: FakePredictionRow[],
): PoolClient {
  return {
    query: (sql: string, params: unknown[] = []): Promise<QueryResult> => {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      if (normalized.includes('COALESCE(SUM(runs_bat + extras)')) {
        return Promise.resolve(makeQueryResult([{ over_runs: overRuns }], 1));
      }
      if (normalized.startsWith("UPDATE predictions SET status = 'scored'")) {
        const matchId = params[0] as string;
        const cycle = params[1] as number;
        const innings = params[2] as Innings;
        const over = params[3] as number;
        const actual = params[4] as PredictionBucket;
        const scoredAt = params[5] as string;
        const order: PredictionBucket[] = ['0-5', '6-10', '11+'];
        let updated = 0;

        for (const row of predictions) {
          if (
            row.matchId === matchId &&
            row.cycle === cycle &&
            row.innings === innings &&
            row.over === over &&
            row.status === 'open'
          ) {
            const dist = Math.abs(order.indexOf(row.bucket) - order.indexOf(actual));
            row.status = 'scored';
            row.actualBucket = actual;
            row.points = dist === 0 ? 10 : dist === 1 ? 3 : 0;
            row.scoredAt = scoredAt;
            updated += 1;
          }
        }
        return Promise.resolve(makeQueryResult([], updated));
      }
      if (normalized.startsWith("UPDATE predictions SET status = 'void'")) {
        const matchId = params[0] as string;
        const cycle = params[1] as number;
        const innings = params[2] as Innings;
        const fromOver = params[3] as number;
        const scoredAt = params[4] as string;
        let updated = 0;

        for (const row of predictions) {
          if (
            row.matchId === matchId &&
            row.cycle === cycle &&
            row.innings === innings &&
            row.over >= fromOver &&
            row.status === 'open'
          ) {
            row.status = 'void';
            row.points = null;
            row.actualBucket = null;
            row.scoredAt = scoredAt;
            updated += 1;
          }
        }
        return Promise.resolve(makeQueryResult([], updated));
      }
      throw new Error(`Unexpected SQL: ${normalized}`);
    },
  } as unknown as PoolClient;
}

describe('prediction locking, over targeting, scoring, voiding, and repeat safety', () => {
  it('allows only the next unstarted over, rejects wide-started overs, and opens innings 2 over 1 during over 20', () => {
    // Before match starts -> (1, 1)
    const empty = computeMatchScorecard(DEMO_ROSTER, [], { maxOvers: 20 });
    expect(
      resolveNextPredictableOver(
        empty,
        20,
        () => false,
        () => false,
      ),
    ).toEqual({
      innings: 1,
      over: 1,
    });

    // Even a single wide ball in over 1 locks (1, 1) and opens (1, 2)
    const wideStarted = resolveNextPredictableOver(
      empty,
      20,
      (over) => over === 1,
      () => false,
    );
    expect(wideStarted).toEqual({ innings: 1, over: 2 });

    // During over 20 of innings 1 -> innings 2 over 1
    const balls19Overs: ScorecardBall[] = [];
    let seq = 1;
    const bowlers = DEMO_ROSTER.teamB.players.filter((p) => p.isBowler).map((p) => p.name);
    for (let over = 1; over <= 19; over += 1) {
      const bowler = bowlers[(over - 1) % bowlers.length] ?? 'Darshan Bhat';
      for (let b = 1; b <= 6; b += 1) {
        balls19Overs.push({
          ...makeLegalBall(seq++, 1, over, b, 1),
          bowler,
        });
      }
    }
    balls19Overs.push({
      ...makeLegalBall(seq, 1, 20, 1, 0),
      bowler: bowlers[1] ?? 'Yashwanth Murthy',
    });

    const over20Card = computeMatchScorecard(DEMO_ROSTER, balls19Overs, { maxOvers: 20 });
    expect(
      resolveNextPredictableOver(
        over20Card,
        20,
        (over) => over <= 20,
        () => false,
      ),
    ).toEqual({ innings: 2, over: 1 });
  });

  it('scores exact=10, adjacent=3, miss=0 using sum of runs_bat + extras and is safe to rerun', async () => {
    const rows: FakePredictionRow[] = [
      {
        id: 'p1',
        userId: 'u1',
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '6-10',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
      {
        id: 'p2',
        userId: 'u2',
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '0-5',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
      {
        id: 'p3',
        userId: 'u3',
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 2,
        bucket: '11+',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
    ];

    // Total = 8 -> bucket '6-10' (exact=10, '0-5'=3, '11+'=3)
    const client = createFakeSettlementClient(8, rows);
    const first = await settleOverPredictions(client, 'demo', 1, 1, 2, '2026-12-27T07:00:00.000Z');
    expect(first).toEqual({ totalRuns: 8, actualBucket: '6-10', scoredCount: 3 });
    expect(rows.map((r) => r.points)).toEqual([10, 3, 3]);

    // Rerun must be a complete no-op (only touches status='open')
    const rerun = await settleOverPredictions(client, 'demo', 1, 1, 2, '2026-12-27T07:05:00.000Z');
    expect(rerun.scoredCount).toBe(0);
    expect(rows.map((r) => r.points)).toEqual([10, 3, 3]);

    // Also verify 0 points for '0-5' vs '11+'
    const missRows: FakePredictionRow[] = [
      {
        id: 'p4',
        userId: 'u1',
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 3,
        bucket: '0-5',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
    ];
    const missClient = createFakeSettlementClient(14, missRows);
    await settleOverPredictions(missClient, 'demo', 1, 1, 3, '2026-12-27T07:06:00.000Z');
    expect(missRows[0]?.points).toBe(0);
    expect(missRows[0]?.actualBucket).toBe('11+');
  });

  it('voids interrupted and unplayed overs when an innings ends mid-over without touching innings 2 over 1', async () => {
    const rows: FakePredictionRow[] = [
      {
        id: 'p-inn1-20',
        userId: 'u1',
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: 20,
        bucket: '6-10',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
      {
        id: 'p-inn2-1',
        userId: 'u1',
        matchId: 'demo',
        cycle: 1,
        innings: 2,
        over: 1,
        bucket: '0-5',
        status: 'open',
        points: null,
        actualBucket: null,
        scoredAt: null,
      },
    ];

    const client = createFakeSettlementClient(0, rows);
    const voided = await voidOpenPredictions(client, 'demo', 1, 1, 20, '2026-12-27T07:10:00.000Z');
    expect(voided).toBe(1);
    expect(rows[0]?.status).toBe('void');
    expect(rows[1]?.status).toBe('open');
  });

  it('validates over_scored WebSocket frame schema', () => {
    const frame = wsServerMessageSchema.parse({
      type: 'over_scored',
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 2,
      totalRuns: 9,
      actualBucket: '6-10',
      scoredCount: 4,
      voidedCount: 0,
    });
    expect(frame.type).toBe('over_scored');
  });
});

describe('predictions HTTP routes and leaderboard', () => {
  it('enforces auth, duplicate/locked 409, distribution lock 403, predictions/me, and stable leaderboard', async () => {
    const fanUser: PublicUser = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'fan@example.com',
      name: 'Fan One',
      role: 'fan',
      createdAt: '2026-12-27T06:00:00.000Z',
    };
    const users: UserRepository = {
      create: (_input: CreateUserInput) => Promise.resolve(fanUser),
      findByEmail: () => Promise.resolve(null as StoredUser | null),
      findById: (id) => Promise.resolve(id === fanUser.id ? fanUser : null),
    };

    const stored: Prediction[] = [];
    let overLocked = false;
    const predictionsRepo: PredictionRepository = {
      createPrediction(matchId: string, userId: string, input: CreatePredictionRequest) {
        if (overLocked) {
          return Promise.reject(new PredictionLockedError('Over has already started'));
        }
        if (
          stored.some(
            (p) =>
              p.matchId === matchId &&
              p.userId === userId &&
              p.innings === input.innings &&
              p.over === input.over,
          )
        ) {
          return Promise.reject(new DuplicatePredictionError());
        }
        const created: Prediction = {
          id: '22222222-2222-4222-8222-222222222222',
          matchId,
          userId,
          cycle: 1,
          innings: input.innings,
          over: input.over,
          bucket: input.bucket,
          status: 'open',
          points: null,
          actualBucket: null,
          createdAt: '2026-12-27T06:00:00.000Z',
          scoredAt: null,
        };
        stored.push(created);
        return Promise.resolve(created);
      },
      getLeaderboard(): Promise<LeaderboardEntry[]> {
        return Promise.resolve([
          {
            rank: 1,
            userId: fanUser.id,
            name: 'Fan One',
            points: 13,
            exactHits: 1,
            adjacentHits: 1,
            totalPredictions: 2,
          },
        ]);
      },
      getUserPredictions(_matchId, userId): Promise<Prediction[]> {
        return Promise.resolve(stored.filter((p) => p.userId === userId));
      },
      getDistribution(_matchId, innings, over): Promise<PredictionDistributionResponse> {
        if (!overLocked) {
          return Promise.reject(new DistributionLockedError());
        }
        return Promise.resolve({
          cycle: 1,
          innings: innings ?? 1,
          over: over ?? 2,
          total: 1,
          counts: { '0-5': 0, '6-10': 1, '11+': 0 },
        });
      },
    };

    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      auth: { users, jwtSecret: TEST_SECRET, jwtExpiresIn: '24h' },
      predictions: predictionsRepo,
    });

    const token = signJwt({
      userId: fanUser.id,
      email: fanUser.email,
      role: 'fan',
      secret: TEST_SECRET,
      expiresIn: '24h',
    });

    // Unauth -> 401
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .send({ innings: 1, over: 2, bucket: '6-10' })
      ).status,
    ).toBe(401);

    // Valid -> 201
    const ok = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(ok.status).toBe(201);

    // Duplicate -> 409
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    expect(dup.status).toBe(409);

    // Distribution before lock -> 403
    const distBefore = await request(app).get(
      '/api/matches/demo/predictions/distribution?innings=1&over=2',
    );
    expect(distBefore.status).toBe(403);

    // Lock over -> late prediction 409, distribution 200
    overLocked = true;
    const late = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 2, bucket: '11+' });
    expect(late.status).toBe(409);

    const distAfter = await request(app).get(
      '/api/matches/demo/predictions/distribution?innings=1&over=2',
    );
    expect(distAfter.status).toBe(200);
    expect((distAfter.body as PredictionDistributionResponse).counts).toEqual({
      '0-5': 0,
      '6-10': 1,
      '11+': 0,
    });

    // GET /predictions/me
    const mine = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${token}`);
    expect(mine.status).toBe(200);
    expect((mine.body as { predictions: Prediction[] }).predictions).toHaveLength(1);

    // GET /leaderboard
    const lb = await request(app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect((lb.body as { leaderboard: LeaderboardEntry[] }).leaderboard[0]?.points).toBe(13);
  });
});

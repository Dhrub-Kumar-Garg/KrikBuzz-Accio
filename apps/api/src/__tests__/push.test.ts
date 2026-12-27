import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { signJwt } from '../auth/jwt.js';
import type { StoredUser, UserRepository } from '../auth/repository.js';
import type { PushKeys, PushRepository, PushSubscriptionRecord } from '../push/repository.js';
import {
  WicketPushWorker,
  type PushGuardStore,
  type PushNotificationPayload,
  type PushSender,
  type PushSendResult,
} from '../push/service.js';
import type { PersistedBall } from '../simulator/engine.js';

const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

function makeUser(id: string, email: string): StoredUser {
  return {
    id,
    email,
    name: 'Test Fan',
    role: 'fan',
    passwordHash: 'hashed',
    createdAt: '2026-12-27T06:00:00.000Z',
  };
}

class InMemoryUserRepo implements UserRepository {
  constructor(private readonly users: StoredUser[]) {}
  findByEmail(email: string) {
    return Promise.resolve(this.users.find((u) => u.email === email) ?? null);
  }
  findById(id: string) {
    return Promise.resolve(this.users.find((u) => u.id === id) ?? null);
  }
  create() {
    return Promise.reject(new Error('unused'));
  }
}

class InMemoryPushRepo implements PushRepository {
  readonly rows: PushSubscriptionRecord[] = [];
  private seq = 1;

  upsertSubscription(userId: string, sub: { endpoint: string; keys: PushKeys }) {
    const existing = this.rows.find((r) => r.endpoint === sub.endpoint);
    if (existing) {
      existing.userId = userId;
      existing.keys = sub.keys;
      return Promise.resolve(existing);
    }
    const created: PushSubscriptionRecord = {
      id: `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`,
      userId,
      endpoint: sub.endpoint,
      keys: sub.keys,
      createdAt: '2026-12-27T06:00:00.000Z',
    };
    this.seq += 1;
    this.rows.push(created);
    return Promise.resolve(created);
  }

  deleteSubscription(userId: string, endpoint: string) {
    const idx = this.rows.findIndex((r) => r.userId === userId && r.endpoint === endpoint);
    if (idx === -1) return Promise.resolve(false);
    this.rows.splice(idx, 1);
    return Promise.resolve(true);
  }

  deleteByEndpoint(endpoint: string) {
    const idx = this.rows.findIndex((r) => r.endpoint === endpoint);
    if (idx === -1) return Promise.resolve(false);
    this.rows.splice(idx, 1);
    return Promise.resolve(true);
  }

  listByUser(userId: string) {
    return Promise.resolve(this.rows.filter((r) => r.userId === userId));
  }

  listAll() {
    return Promise.resolve([...this.rows]);
  }
}

class FakeGuardStore implements PushGuardStore {
  readonly expiries = new Map<string, number>();
  private nowMs = 0;

  advanceSeconds(seconds: number): void {
    this.nowMs += seconds * 1000;
  }

  claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
    const exp = this.expiries.get(key);
    if (exp !== undefined && exp > this.nowMs) {
      return Promise.resolve(false);
    }
    this.expiries.set(key, this.nowMs + ttlSeconds * 1000);
    return Promise.resolve(true);
  }
}

function makeWicketBall(seq: number): PersistedBall {
  return {
    matchId: 'demo',
    seq,
    cycle: 1,
    innings: 1,
    over: 1,
    ball: 3,
    isLegal: true,
    battingTeam: 'Mumbai Mariners',
    bowlingTeam: 'Bengaluru Bolts',
    batter: 'Aarav Kulkarni',
    nonStriker: 'Rohan Deshmukh',
    bowler: 'Karthik Shetty',
    runsBat: 0,
    extras: 0,
    extraType: null,
    totalRuns: 0,
    isWicket: true,
    wicketType: 'bowled',
    playerOut: 'Aarav Kulkarni',
    commentary: null,
    commentarySource: null,
    serverTs: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: 1,
      runs: 22,
      wickets: 1,
      legalBalls: 3,
      overs: '0.3',
      runRate: 44,
      target: null,
    },
  };
}

describe('WicketPushWorker', () => {
  it('sends only from lock holder, once per wicket, respects 2-minute per-user cooldown, and removes 404/410 endpoints', async () => {
    const repo = new InMemoryPushRepo();
    await repo.upsertSubscription('u1', {
      endpoint: 'https://push.example.com/u1-alive',
      keys: { p256dh: 'p1', auth: 'a1' },
    });
    await repo.upsertSubscription('u2', {
      endpoint: 'https://push.example.com/u2-gone',
      keys: { p256dh: 'p2', auth: 'a2' },
    });

    const sentPayloads: { endpoint: string; payload: PushNotificationPayload }[] = [];
    const sender: PushSender = {
      send: (sub, payload): Promise<PushSendResult> => {
        if (sub.endpoint.includes('gone')) {
          return Promise.resolve({ ok: false, statusCode: 410, error: 'Gone' });
        }
        sentPayloads.push({ endpoint: sub.endpoint, payload });
        return Promise.resolve({ ok: true });
      },
    };
    const guard = new FakeGuardStore();
    let leader = false;

    const worker = new WicketPushWorker({
      repository: repo,
      sender,
      guard,
      isLeader: () => leader,
    });

    // Non-leader never sends.
    const nonLeaderSummary = await worker.deliverWicketBall(makeWicketBall(10));
    expect(nonLeaderSummary.sent).toBe(0);
    expect(sentPayloads).toHaveLength(0);

    // Leader sends wicket 10 once; 410 endpoint removed immediately.
    leader = true;
    const first = await worker.deliverWicketBall(makeWicketBall(10));
    expect(first).toEqual({ sent: 1, removed: 1, failed: 0, skippedCooldown: 0 });
    expect(repo.rows.map((r) => r.endpoint)).toEqual(['https://push.example.com/u1-alive']);

    // Duplicate wicket 10 is deduped.
    const dup = await worker.deliverWicketBall(makeWicketBall(10));
    expect(dup.sent).toBe(0);

    // New wicket 11 within 2 minutes is suppressed by per-user cooldown.
    guard.advanceSeconds(60);
    const cooled = await worker.deliverWicketBall(makeWicketBall(11));
    expect(cooled).toEqual({ sent: 0, removed: 0, failed: 0, skippedCooldown: 1 });

    // After 2 minutes total, wicket 12 sends again.
    guard.advanceSeconds(61);
    const afterCooldown = await worker.deliverWicketBall(makeWicketBall(12));
    expect(afterCooldown.sent).toBe(1);
    expect(sentPayloads).toHaveLength(2);
  });
});

describe('push HTTP routes', () => {
  it('supports public-key, subscribe, status, test (cleaning 404), and unsubscribe with auth enforcement', async () => {
    const user = makeUser('11111111-1111-4111-8111-111111111111', 'fan@example.com');
    const token = signJwt({
      userId: user.id,
      email: user.email,
      role: 'fan',
      secret: JWT_SECRET,
      expiresIn: '1h',
    });

    const pushRepo = new InMemoryPushRepo();
    const senderSend = vi
      .fn<PushSender['send']>()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, statusCode: 404, error: 'Not Found' });
    const worker = new WicketPushWorker({
      repository: pushRepo,
      sender: { send: senderSend },
      guard: new FakeGuardStore(),
      isLeader: () => true,
    });

    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      auth: {
        users: new InMemoryUserRepo([user]),
        jwtSecret: JWT_SECRET,
        jwtExpiresIn: '1h',
      },
      push: {
        repository: pushRepo,
        worker,
        vapidPublicKey: 'BFakePublicKeyForTests',
      },
    });

    const keyRes = await request(app).get('/api/push/public-key');
    expect(keyRes.status).toBe(200);
    expect(keyRes.body).toEqual({ enabled: true, publicKey: 'BFakePublicKeyForTests' });

    const unauth = await request(app).post('/api/push/subscribe').send({});
    expect(unauth.status).toBe(401);

    const subPayload = {
      endpoint: 'https://push.example.com/device-1',
      keys: { p256dh: 'key-p256', auth: 'key-auth' },
    };
    const subRes = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send(subPayload);
    expect(subRes.status).toBe(201);

    const statusRes = await request(app)
      .get('/api/push/status')
      .set('Authorization', `Bearer ${token}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toEqual({ subscribed: true, count: 1 });

    // First test succeeds.
    const test1 = await request(app).post('/api/push/test').set('Authorization', `Bearer ${token}`);
    expect(test1.status).toBe(200);
    expect(test1.body).toEqual({ sent: 1, removed: 0, failed: 0 });

    // Second test returns 404 -> endpoint removed.
    const test2 = await request(app).post('/api/push/test').set('Authorization', `Bearer ${token}`);
    expect(test2.status).toBe(200);
    expect(test2.body).toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(pushRepo.rows).toHaveLength(0);

    // Re-subscribe and unsubscribe cleanly.
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send(subPayload);
    const delRes = await request(app)
      .delete('/api/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint: subPayload.endpoint });
    expect(delRes.status).toBe(200);
    expect(delRes.body).toEqual({ subscribed: false, count: 0 });
  });
});

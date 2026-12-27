import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { LeaderboardEntry, PublicUser } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import { signJwt } from '../auth/jwt.js';
import type { StoredUser, UserRepository } from '../auth/repository.js';
import type {
  LeagueLeaderboardOutcome,
  LeagueRepository,
  LeagueSummary,
} from '../leagues/repository.js';

const JWT_SECRET = 'test-secret-key-at-least-32-characters-long';

function makeUser(id: string, email: string, name: string): StoredUser {
  return {
    id,
    email,
    name,
    role: 'fan',
    passwordHash: 'hashed',
    createdAt: '2026-12-27T06:00:00.000Z',
  };
}

class InMemoryUsers implements UserRepository {
  private readonly byId = new Map<string, StoredUser>();

  constructor(users: StoredUser[]) {
    for (const user of users) {
      this.byId.set(user.id, user);
    }
  }

  create(): Promise<PublicUser> {
    throw new Error('not used');
  }

  findByEmail(): Promise<StoredUser | null> {
    return Promise.resolve(null);
  }

  findById(id: string): Promise<PublicUser | null> {
    const found = this.byId.get(id);
    if (!found) return Promise.resolve(null);
    return Promise.resolve({
      id: found.id,
      email: found.email,
      name: found.name,
      role: found.role,
      createdAt: found.createdAt,
    });
  }
}

interface StoredLeague extends LeagueSummary {
  members: Set<string>;
}

class InMemoryLeagues implements LeagueRepository {
  private readonly leagues = new Map<string, StoredLeague>();

  constructor(
    private readonly users: Map<string, StoredUser>,
    private readonly scoresByUser: Map<string, { points: number; exact: number; total: number }>,
  ) {}

  listUserLeagues(matchId: string, userId: string): Promise<LeagueSummary[] | null> {
    if (matchId !== 'demo') return Promise.resolve(null);
    const list = [...this.leagues.values()]
      .filter((l) => l.matchId === matchId && l.members.has(userId))
      .map((l) => this.toSummary(l));
    return Promise.resolve(list);
  }

  createLeague(matchId: string, userId: string, name: string): Promise<LeagueSummary | null> {
    if (matchId !== 'demo') return Promise.resolve(null);
    const id = crypto.randomUUID();
    const code = 'KRIK27';
    const entry: StoredLeague = {
      id,
      matchId,
      name,
      code,
      memberCount: 1,
      createdBy: userId,
      createdAt: '2026-12-27T06:00:00.000Z',
      members: new Set([userId]),
    };
    this.leagues.set(id, entry);
    return Promise.resolve(this.toSummary(entry));
  }

  joinLeagueByCode(matchId: string, userId: string, code: string): Promise<LeagueSummary | null> {
    const found = [...this.leagues.values()].find((l) => l.matchId === matchId && l.code === code);
    if (!found) return Promise.resolve(null);
    found.members.add(userId);
    found.memberCount = found.members.size;
    return Promise.resolve(this.toSummary(found));
  }

  getLeagueLeaderboard(
    matchId: string,
    leagueId: string,
    userId: string,
  ): Promise<LeagueLeaderboardOutcome> {
    const found = this.leagues.get(leagueId);
    if (found?.matchId !== matchId) {
      return Promise.resolve({ status: 'not_found' });
    }
    if (!found.members.has(userId)) {
      return Promise.resolve({ status: 'forbidden' });
    }

    const rows = [...found.members]
      .map((memberId) => {
        const u = this.users.get(memberId);
        const s = this.scoresByUser.get(memberId) ?? { points: 0, exact: 0, total: 0 };
        return {
          userId: memberId,
          name: u?.name ?? 'Fan',
          points: s.points,
          exactHits: s.exact,
          adjacentHits: 0,
          totalPredictions: s.total,
        };
      })
      .sort((a, b) =>
        b.points !== a.points
          ? b.points - a.points
          : b.exactHits !== a.exactHits
            ? b.exactHits - a.exactHits
            : a.totalPredictions - b.totalPredictions,
      );

    const leaderboard: LeaderboardEntry[] = rows.map((row, idx) => ({ rank: idx + 1, ...row }));
    return Promise.resolve({
      status: 'ok',
      data: { league: this.toSummary(found), leaderboard },
    });
  }

  private toSummary(l: StoredLeague): LeagueSummary {
    return {
      id: l.id,
      matchId: l.matchId,
      name: l.name,
      code: l.code,
      memberCount: l.members.size,
      createdBy: l.createdBy,
      createdAt: l.createdAt,
    };
  }
}

describe('friends leagues API', () => {
  const alice = makeUser('11111111-1111-4111-8111-111111111111', 'alice@example.com', 'Alice');
  const bob = makeUser('22222222-2222-4222-8222-222222222222', 'bob@example.com', 'Bob');
  const mallory = makeUser(
    '33333333-3333-4333-8333-333333333333',
    'mallory@example.com',
    'Mallory',
  );

  function buildTestApp() {
    const usersMap = new Map([
      [alice.id, alice],
      [bob.id, bob],
      [mallory.id, mallory],
    ]);
    const scoresMap = new Map([
      [alice.id, { points: 13, exact: 1, total: 2 }],
      [bob.id, { points: 20, exact: 2, total: 2 }],
      [mallory.id, { points: 30, exact: 3, total: 3 }],
    ]);
    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '100kb',
      auth: {
        users: new InMemoryUsers([alice, bob, mallory]),
        jwtSecret: JWT_SECRET,
        jwtExpiresIn: '24h',
      },
      leagues: new InMemoryLeagues(usersMap, scoresMap),
    });
    const token = (user: StoredUser): string =>
      signJwt({
        userId: user.id,
        email: user.email,
        role: user.role,
        secret: JWT_SECRET,
        expiresIn: '24h',
      });
    return { app, token };
  }

  it('requires authentication on all league routes', async () => {
    const { app } = buildTestApp();
    expect((await request(app).get('/api/matches/demo/leagues')).status).toBe(401);
    expect(
      (await request(app).post('/api/matches/demo/leagues').send({ name: 'Squad' })).status,
    ).toBe(401);
    expect(
      (await request(app).post('/api/matches/demo/leagues/join').send({ code: 'KRIK27' })).status,
    ).toBe(401);
    expect(
      (
        await request(app).get(
          '/api/matches/demo/leagues/44444444-4444-4444-8444-444444444444/leaderboard',
        )
      ).status,
    ).toBe(401);
  });

  it('creates a league, joins by code, enforces membership (403), and ranks only members', async () => {
    const { app, token } = buildTestApp();

    // Alice creates league
    const createRes = await request(app)
      .post('/api/matches/demo/leagues')
      .set('Authorization', `Bearer ${token(alice)}`)
      .send({ name: 'Weekend XI' });
    expect(createRes.status).toBe(201);
    const created = (createRes.body as { league: LeagueSummary }).league;
    expect(created.name).toBe('Weekend XI');
    expect(created.code).toBe('KRIK27');
    expect(created.memberCount).toBe(1);

    // Invalid code returns 404
    const badJoin = await request(app)
      .post('/api/matches/demo/leagues/join')
      .set('Authorization', `Bearer ${token(bob)}`)
      .send({ code: 'ZZZZZZ' });
    expect(badJoin.status).toBe(404);

    // Bob joins with lowercase + whitespace code (normalized server-side)
    const joinRes = await request(app)
      .post('/api/matches/demo/leagues/join')
      .set('Authorization', `Bearer ${token(bob)}`)
      .send({ code: ' krik27 ' });
    expect(joinRes.status).toBe(200);
    expect((joinRes.body as { league: LeagueSummary }).league.memberCount).toBe(2);

    // Duplicate join is idempotent
    const joinAgain = await request(app)
      .post('/api/matches/demo/leagues/join')
      .set('Authorization', `Bearer ${token(bob)}`)
      .send({ code: 'KRIK27' });
    expect(joinAgain.status).toBe(200);
    expect((joinAgain.body as { league: LeagueSummary }).league.memberCount).toBe(2);

    // Mallory (not a member) gets 403 on standings and does not see it in her list
    const forbiddenRes = await request(app)
      .get(`/api/matches/demo/leagues/${created.id}/leaderboard`)
      .set('Authorization', `Bearer ${token(mallory)}`);
    expect(forbiddenRes.status).toBe(403);

    const malloryList = await request(app)
      .get('/api/matches/demo/leagues')
      .set('Authorization', `Bearer ${token(mallory)}`);
    expect(malloryList.status).toBe(200);
    expect((malloryList.body as { leagues: LeagueSummary[] }).leagues).toHaveLength(0);

    // Alice reads league leaderboard: Bob (20) ranked #1, Alice (13) #2, Mallory (30) excluded!
    const boardRes = await request(app)
      .get(`/api/matches/demo/leagues/${created.id}/leaderboard`)
      .set('Authorization', `Bearer ${token(alice)}`);
    expect(boardRes.status).toBe(200);
    const board = (boardRes.body as { leaderboard: LeaderboardEntry[] }).leaderboard;
    expect(board.map((row) => [row.rank, row.name, row.points])).toEqual([
      [1, 'Bob', 20],
      [2, 'Alice', 13],
    ]);
  });
});

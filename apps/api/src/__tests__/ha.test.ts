import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { InningsSummary, WsServerMessage } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import type { LlmAdapter } from '../llm/adapter.js';
import { InMemoryMatchEventBus } from '../realtime/eventBus.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';
import {
  InningsSummaryWorker,
  type InningsHighlightFacts,
  type InningsSummaryStore,
} from '../summary/worker.js';

const sampleFacts: InningsHighlightFacts = {
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  battingTeam: DEMO_ROSTER.teamA.name,
  bowlingTeam: DEMO_ROSTER.teamB.name,
  runs: 6,
  wickets: 0,
  legalBalls: 1,
  overs: '0.1',
  runRate: 36,
  topScorer: { name: 'Aarav Kulkarni', runs: 6, balls: 1 },
  bestBowler: { name: 'Darshan Bhat', wickets: 0, runs: 6, overs: '0.1' },
  biggestOver: { over: 1, runs: 6, wickets: 0, bowler: 'Darshan Bhat' },
  allPlayerNames: [
    ...DEMO_ROSTER.teamA.players.map((p) => p.name),
    ...DEMO_ROSTER.teamB.players.map((p) => p.name),
  ],
  allTeamNames: [
    DEMO_ROSTER.teamA.name,
    DEMO_ROSTER.teamA.shortName,
    DEMO_ROSTER.teamB.name,
    DEMO_ROSTER.teamB.shortName,
  ],
};

describe('GET /api/stats and leader-only InningsSummaryWorker', () => {
  it('returns instanceId, connectedClients, lastSeq, and isLeader from GET /api/stats', async () => {
    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      getStats: () =>
        Promise.resolve({
          instanceId: 'api-1',
          connectedClients: 14,
          lastSeq: 42,
          isLeader: true,
        }),
    });

    const response = await request(app).get('/api/stats');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      instanceId: 'api-1',
      connectedClients: 14,
      lastSeq: 42,
      isLeader: true,
    });
  });

  it('runs InningsSummaryWorker only on the leader and falls back to 3 grounded highlights', async () => {
    const saved = new Map<string, { summary: InningsSummary; source: 'ai' | 'template' }>();
    const store: InningsSummaryStore = {
      hasSummary: (matchId, cycle, innings) =>
        Promise.resolve(saved.has(`${matchId}:${String(cycle)}:${String(innings)}`)),
      computeHighlightFacts: () => Promise.resolve(sampleFacts),
      saveSummary: (summary, source) => {
        const key = `${summary.matchId}:${String(summary.cycle)}:${String(summary.innings)}`;
        if (saved.has(key)) return Promise.resolve(false);
        saved.set(key, { summary, source });
        return Promise.resolve(true);
      },
      listSummaries: () => Promise.resolve([...saved.values()].map((entry) => entry.summary)),
      findMissingCompletedInnings: () => Promise.resolve([]),
    };

    const bus = new InMemoryMatchEventBus();
    const published: WsServerMessage[] = [];
    await bus.subscribe('demo', (ev) => published.push(ev));

    const failingLlm: LlmAdapter = {
      provider: 'mock',
      model: 'mock-1',
      generateText: () => Promise.resolve(null),
      generateJson: () => Promise.resolve(null),
    };

    const follower = new InningsSummaryWorker({
      matchId: 'demo',
      llm: failingLlm,
      store,
      eventBus: bus,
      isLeader: () => false,
      logger: { info: () => undefined, warn: () => undefined },
    });
    follower.enqueue({ matchId: 'demo', cycle: 1, innings: 1 });
    await follower.waitForIdle();
    expect(saved.size).toBe(0);
    expect(published).toHaveLength(0);

    const leader = new InningsSummaryWorker({
      matchId: 'demo',
      llm: failingLlm,
      store,
      eventBus: bus,
      isLeader: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    leader.enqueue({ matchId: 'demo', cycle: 1, innings: 1 });
    await leader.waitForIdle();

    expect(saved.size).toBe(1);
    expect(saved.get('demo:1:1')?.source).toBe('template');
    expect(saved.get('demo:1:1')?.summary.highlights).toHaveLength(3);
    expect(published[0]?.type).toBe('innings_summary');
  });
});

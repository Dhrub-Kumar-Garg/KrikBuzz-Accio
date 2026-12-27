import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { computeMatchScorecard, type InningsSummary, type WsServerMessage } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import type { LlmAdapter } from '../llm/adapter.js';
import { InMemoryMatchEventBus } from '../realtime/eventBus.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';
import { InningsSummaryWorker, type InningsSummaryStore } from '../summary/worker.js';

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
    const saved: { summary: InningsSummary; source: 'ai' | 'template' }[] = [];
    const store: InningsSummaryStore = {
      saveSummary: (summary, source) => {
        saved.push({ summary, source });
        return Promise.resolve(true);
      },
    };
    const bus = new InMemoryMatchEventBus();
    const published: WsServerMessage[] = [];
    await bus.subscribe('demo', (ev) => published.push(ev));

    const scorecard = computeMatchScorecard(
      DEMO_ROSTER,
      [
        {
          seq: 1,
          innings: 1,
          over: 1,
          ball: 1,
          isLegal: true,
          battingTeam: DEMO_ROSTER.teamA.name,
          bowlingTeam: DEMO_ROSTER.teamB.name,
          batter: 'Aarav Kulkarni',
          nonStriker: 'Rohan Deshmukh',
          bowler: 'Darshan Bhat',
          runsBat: 6,
          extras: 0,
          extraType: null,
          wicketType: null,
          playerOut: null,
        },
      ],
      { maxOvers: 5 },
    );
    const inn1 = scorecard.innings[0];
    if (!inn1) throw new Error('missing innings 1');

    const failingLlm: LlmAdapter = {
      provider: 'mock',
      model: 'mock-1',
      generateText: () => Promise.resolve(null),
      generateJson: () => Promise.resolve(null),
    };

    const follower = new InningsSummaryWorker({
      llm: failingLlm,
      store,
      eventBus: bus,
      isLeader: () => false,
      logger: { info: () => undefined, warn: () => undefined },
    });
    follower.enqueue({ matchId: 'demo', cycle: 1, innings: 1, scorecard: inn1 });
    await follower.waitForIdle();
    expect(saved).toHaveLength(0);
    expect(published).toHaveLength(0);

    const leader = new InningsSummaryWorker({
      llm: failingLlm,
      store,
      eventBus: bus,
      isLeader: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    leader.enqueue({ matchId: 'demo', cycle: 1, innings: 1, scorecard: inn1 });
    await leader.waitForIdle();

    expect(saved).toHaveLength(1);
    expect(saved[0]?.source).toBe('template');
    expect(saved[0]?.summary.highlights).toHaveLength(3);
    expect(published[0]?.type).toBe('summary');
  });
});

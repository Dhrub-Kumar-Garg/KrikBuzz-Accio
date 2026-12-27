import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Innings, InningsSummary, WsServerMessage } from '@krikbuzz/shared';
import { createApp } from '../app.js';
import type { LlmAdapter } from '../llm/adapter.js';
import { InMemoryMatchEventBus } from '../realtime/eventBus.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';
import {
  InningsSummaryWorker,
  validateInningsSummaryOutput,
  type InningsHighlightFacts,
  type InningsSummaryStore,
  type PendingSummaryTarget,
} from '../summary/worker.js';

function makeFacts(
  cycle: number,
  innings: Innings,
  overrides: Partial<InningsHighlightFacts> = {},
): InningsHighlightFacts {
  return {
    matchId: 'demo',
    cycle,
    innings,
    battingTeam: innings === 1 ? DEMO_ROSTER.teamA.name : DEMO_ROSTER.teamB.name,
    bowlingTeam: innings === 1 ? DEMO_ROSTER.teamB.name : DEMO_ROSTER.teamA.name,
    runs: innings === 1 ? 45 : 46,
    wickets: innings === 1 ? 10 : 2,
    legalBalls: innings === 1 ? 28 : 20,
    overs: innings === 1 ? '4.4' : '3.2',
    runRate: innings === 1 ? 9.64 : 13.8,
    topScorer: {
      name: innings === 1 ? 'Aarav Kulkarni' : 'Karthik Shetty',
      runs: innings === 1 ? 22 : 28,
      balls: innings === 1 ? 10 : 12,
    },
    bestBowler: {
      name: innings === 1 ? 'Darshan Bhat' : 'Vikramaditya Rao',
      wickets: innings === 1 ? 4 : 1,
      runs: innings === 1 ? 12 : 14,
      overs: innings === 1 ? '1.4' : '2.0',
    },
    biggestOver: {
      over: 2,
      runs: 16,
      wickets: 0,
      bowler: innings === 1 ? 'Darshan Bhat' : 'Vikramaditya Rao',
    },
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
    ...overrides,
  };
}

class InMemorySummaryStore implements InningsSummaryStore {
  readonly saved = new Map<string, { summary: InningsSummary; source: 'ai' | 'template' }>();
  readonly facts = new Map<string, InningsHighlightFacts>();
  missing: PendingSummaryTarget[] = [];

  key(matchId: string, cycle: number, innings: Innings): string {
    return `${matchId}:${String(cycle)}:${String(innings)}`;
  }

  hasSummary(matchId: string, cycle: number, innings: Innings): Promise<boolean> {
    return Promise.resolve(this.saved.has(this.key(matchId, cycle, innings)));
  }

  computeHighlightFacts(
    matchId: string,
    cycle: number,
    innings: Innings,
  ): Promise<InningsHighlightFacts | null> {
    return Promise.resolve(this.facts.get(this.key(matchId, cycle, innings)) ?? null);
  }

  saveSummary(summary: InningsSummary, source: 'ai' | 'template'): Promise<boolean> {
    const k = this.key(summary.matchId, summary.cycle, summary.innings);
    if (this.saved.has(k)) {
      return Promise.resolve(false);
    }
    this.saved.set(k, { summary, source });
    this.missing = this.missing.filter((t) => this.key(t.matchId, t.cycle, t.innings) !== k);
    return Promise.resolve(true);
  }

  listSummaries(matchId: string): Promise<InningsSummary[] | null> {
    if (matchId !== 'demo') return Promise.resolve(null);
    return Promise.resolve(
      [...this.saved.values()]
        .filter((e) => e.summary.matchId === matchId)
        .map((e) => e.summary)
        .sort((a, b) => b.cycle - a.cycle || b.innings - a.innings),
    );
  }

  findMissingCompletedInnings(matchId: string): Promise<PendingSummaryTarget[]> {
    return Promise.resolve(
      this.missing.filter(
        (t) => t.matchId === matchId && !this.saved.has(this.key(t.matchId, t.cycle, t.innings)),
      ),
    );
  }
}

describe('innings summary validation, SQL worker, restart recovery, and GET /summaries', () => {
  it('validates LLM phrasing strictly against SQL-computed numbers and names', () => {
    const facts = makeFacts(1, 1);

    expect(
      validateInningsSummaryOutput(
        {
          summary: 'Mumbai Mariners posted 45/10 in 4.4 overs.',
          highlights: [
            'Aarav Kulkarni led with 22 runs off 10 balls.',
            'Darshan Bhat finished with 4/12 in 1.4 overs.',
            'Over 2 from Darshan Bhat went for 16 runs.',
          ],
        },
        facts,
      ),
    ).toBe(true);

    // Invented number (99) rejected
    expect(
      validateInningsSummaryOutput(
        {
          summary: 'Mumbai Mariners posted 99/10 in 4.4 overs.',
          highlights: ['Aarav Kulkarni scored 22.', 'Darshan Bhat took 4/12.', 'Over 2 cost 16.'],
        },
        facts,
      ),
    ).toBe(false);

    // Uninvolved player / hallucinated name rejected
    expect(
      validateInningsSummaryOutput(
        {
          summary: 'Mumbai Mariners posted 45/10 in 4.4 overs.',
          highlights: ['Kohli scored 22.', 'Darshan Bhat took 4/12.', 'Over 2 cost 16.'],
        },
        facts,
      ),
    ).toBe(false);

    expect(
      validateInningsSummaryOutput(
        {
          summary: 'Mumbai Mariners posted 45/10 in 4.4 overs.',
          highlights: ['Kabir Malhotra scored 22.', 'Darshan Bhat took 4/12.', 'Over 2 cost 16.'],
        },
        facts,
      ),
    ).toBe(false);
  });

  it('handles all out, chase won, duplicate triggers (exactly once), and falls back to template on bad LLM output', async () => {
    const store = new InMemorySummaryStore();
    store.facts.set('demo:1:1', makeFacts(1, 1)); // all out (10 wickets)
    store.facts.set('demo:1:2', makeFacts(1, 2)); // chase won

    const bus = new InMemoryMatchEventBus();
    const published: WsServerMessage[] = [];
    await bus.subscribe('demo', (ev) => published.push(ev));

    let llmCalls = 0;
    const mockLlm: LlmAdapter = {
      provider: 'mock',
      model: 'mock-1',
      generateText: () => Promise.resolve(null),
      generateJson: (options, schema) => {
        llmCalls += 1;
        if (options.userPrompt.includes('"innings":2')) {
          // Invented stat -> must reject and use template!
          return Promise.resolve(
            schema.parse({
              summary: 'Bengaluru Bolts won scoring 999 runs.',
              highlights: ['Karthik Shetty scored 999.', 'Big bowling.', 'Over 2 cost 16.'],
            }),
          );
        }
        return Promise.resolve(
          schema.parse({
            summary: 'Mumbai Mariners finished 45/10 in 4.4 overs.',
            highlights: [
              'Aarav Kulkarni led with 22 off 10 balls.',
              'Darshan Bhat took 4/12 in 1.4 overs.',
              'Over 2 from Darshan Bhat went for 16 runs.',
            ],
          }),
        );
      },
    };

    const worker = new InningsSummaryWorker({
      matchId: 'demo',
      llm: mockLlm,
      store,
      eventBus: bus,
      isLeader: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });

    // Duplicate concurrent triggers for innings 1 all out -> exactly 1 save, 1 LLM call, 1 publish
    worker.enqueue({ matchId: 'demo', cycle: 1, innings: 1 });
    worker.enqueue({ matchId: 'demo', cycle: 1, innings: 1 });
    await worker.waitForIdle();
    // Duplicate trigger after completion -> still 1 save, 1 LLM call, 1 publish
    worker.enqueue({ matchId: 'demo', cycle: 1, innings: 1 });
    await worker.waitForIdle();

    // Chase won (innings 2) -> rejected LLM phrasing falls back to template
    worker.enqueue({ matchId: 'demo', cycle: 1, innings: 2 });
    await worker.waitForIdle();

    expect(llmCalls).toBe(2);
    expect(store.saved.size).toBe(2);
    expect(store.saved.get('demo:1:1')?.source).toBe('ai');
    expect(store.saved.get('demo:1:2')?.source).toBe('template');
    expect(published).toHaveLength(2);
    expect(published[0]?.type).toBe('innings_summary');
    expect(published[1]?.type).toBe('innings_summary');

    // GET /api/matches/:id/summaries
    const app = createApp({
      checkPostgres: () => Promise.resolve(true),
      checkRedis: () => Promise.resolve(true),
      corsOrigins: ['http://localhost:3000'],
      bodyLimit: '10kb',
      summaries: store,
    });

    const listRes = await request(app).get('/api/matches/demo/summaries');
    expect(listRes.status).toBe(200);
    expect((listRes.body as { summaries: InningsSummary[] }).summaries).toHaveLength(2);
    expect((await request(app).get('/api/matches/unknown/summaries')).status).toBe(404);
  });

  it('recovers missing completed innings after restart via sweepOnce()', async () => {
    const store = new InMemorySummaryStore();
    store.facts.set('demo:2:1', makeFacts(2, 1));
    store.missing.push({ matchId: 'demo', cycle: 2, innings: 1 });

    const bus = new InMemoryMatchEventBus();
    const published: WsServerMessage[] = [];
    await bus.subscribe('demo', (ev) => published.push(ev));

    // Brand-new worker simulates fresh process taking over after restart
    const restartedWorker = new InningsSummaryWorker({
      matchId: 'demo',
      llm: null,
      store,
      eventBus: bus,
      isLeader: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });

    const recovered = await restartedWorker.sweepOnce();
    expect(recovered).toBe(1);
    await restartedWorker.waitForIdle();

    expect(store.saved.has('demo:2:1')).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0]?.type).toBe('innings_summary');

    // Second sweep finds nothing -> no duplicate
    expect(await restartedWorker.sweepOnce()).toBe(0);
    expect(published).toHaveLength(1);
  });
});

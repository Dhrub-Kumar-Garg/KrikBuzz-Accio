import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { wsServerMessageSchema, type WsServerMessage } from '@krikbuzz/shared';
import { buildTemplateCommentary } from '../commentary/templates.js';
import {
  validateCommentaryLine,
  type CommentaryBallFact,
  type CommentaryValidationContext,
} from '../commentary/validator.js';
import {
  CommentaryWorker,
  type CommentaryJob,
  type CommentaryStore,
} from '../commentary/worker.js';
import { HttpLlmAdapter, parseRetryAfterMs, type LlmAdapter } from '../llm/adapter.js';
import { InMemoryMatchEventBus } from '../realtime/eventBus.js';
import { DEMO_ROSTER } from '../scripts/demoRoster.js';

function makeBallFact(overrides: Partial<CommentaryBallFact> = {}): CommentaryBallFact {
  return {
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
    runsBat: 4,
    extras: 0,
    extraType: null,
    wicketType: null,
    playerOut: null,
    ...overrides,
  };
}

function makeContext(ball: CommentaryBallFact): CommentaryValidationContext {
  return {
    ball,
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
}

class InMemoryCommentaryStore implements CommentaryStore {
  readonly saved = new Map<string, { commentary: string; source: 'ai' | 'template' }>();
  missing: CommentaryJob[] = [];

  saveCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'ai' | 'template',
  ): Promise<boolean> {
    const key = `${matchId}:${String(seq)}`;
    if (this.saved.has(key)) {
      return Promise.resolve(false);
    }
    this.saved.set(key, { commentary, source });
    this.missing = this.missing.filter((job) => !(job.matchId === matchId && job.ball.seq === seq));
    return Promise.resolve(true);
  }

  findRecentMissingCommentary(
    matchId: string,
    _lookbackSeconds: number,
    limit: number,
  ): Promise<CommentaryJob[]> {
    return Promise.resolve(this.missing.filter((job) => job.matchId === matchId).slice(0, limit));
  }
}

describe('HttpLlmAdapter', () => {
  it('aborts hanging requests with hard timeout and returns null', async () => {
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });

    const adapter = new HttpLlmAdapter({
      provider: 'gemini',
      apiKey: 'fake-key',
      model: 'gemini-2.0-flash',
      defaultTimeoutMs: 30,
      fetchImpl: hangingFetch,
    });

    const start = Date.now();
    const result = await adapter.generateText({
      systemPrompt: 'sys',
      userPrompt: 'usr',
    });
    expect(result).toBeNull();
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('parses Groq JSON responses, rejects invalid Zod output, and surfaces 429 Retry-After', async () => {
    let seenRetryAfter: number | null = null;
    const mockFetch: typeof fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '```json\n{"commentary":"Crisp 4!"}\n```' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"wrong":true}' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '15' } }),
      );

    const adapter = new HttpLlmAdapter({
      provider: 'groq',
      apiKey: 'fake-key',
      model: 'test-model',
      defaultTimeoutMs: 2000,
      fetchImpl: mockFetch,
    });

    const schema = z.object({ commentary: z.string() });
    expect(await adapter.generateJson({ systemPrompt: 's', userPrompt: 'u' }, schema)).toEqual({
      commentary: 'Crisp 4!',
    });
    expect(await adapter.generateJson({ systemPrompt: 's', userPrompt: 'u' }, schema)).toBeNull();
    expect(
      await adapter.generateJson(
        {
          systemPrompt: 's',
          userPrompt: 'u',
          onRateLimit: (ms) => {
            seenRetryAfter = ms;
          },
        },
        schema,
      ),
    ).toBeNull();
    expect(seenRetryAfter).toBe(15_000);
    expect(parseRetryAfterMs('7')).toBe(7_000);
  });
});

describe('commentary validator and templates', () => {
  it('accepts valid grounded single-ball commentary and all built-in templates', () => {
    const fourBall = makeBallFact({ runsBat: 4 });
    expect(
      validateCommentaryLine(
        'Aarav Kulkarni drives Darshan Bhat firmly for 4.',
        makeContext(fourBall),
      ).ok,
    ).toBe(true);

    const variants: CommentaryBallFact[] = [
      makeBallFact({ seq: 1, runsBat: 0 }),
      makeBallFact({ seq: 2, runsBat: 1 }),
      makeBallFact({ seq: 3, runsBat: 2 }),
      makeBallFact({ seq: 4, runsBat: 3 }),
      makeBallFact({ seq: 5, runsBat: 4 }),
      makeBallFact({ seq: 6, runsBat: 6 }),
      makeBallFact({ seq: 7, runsBat: 0, extras: 1, extraType: 'wide', isLegal: false }),
      makeBallFact({ seq: 8, runsBat: 0, extras: 1, extraType: 'noball', isLegal: false }),
      makeBallFact({ seq: 9, runsBat: 0, extras: 1, extraType: 'bye' }),
      makeBallFact({ seq: 10, runsBat: 0, extras: 2, extraType: 'legbye' }),
      makeBallFact({ seq: 11, runsBat: 0, wicketType: 'caught', playerOut: 'Aarav Kulkarni' }),
    ];

    for (const ball of variants) {
      const line = buildTemplateCommentary(ball);
      const verdict = validateCommentaryLine(line, makeContext(ball));
      expect(verdict.ok, `Template failed for seq=${String(ball.seq)}: ${line}`).toBe(true);
    }
  });

  it('rejects >160 chars, invented digits/number words, uninvolved players/teams, and total/milestone/form/history claims', () => {
    const ball = makeBallFact({ runsBat: 4 });
    const ctx = makeContext(ball);

    expect(validateCommentaryLine('a'.repeat(161), ctx)).toMatchObject({
      ok: false,
      reason: 'too_long',
    });
    expect(validateCommentaryLine('Aarav Kulkarni hits 2 past Darshan Bhat.', ctx)).toMatchObject({
      ok: false,
      reason: 'unsupported_number',
    });
    expect(validateCommentaryLine('Aarav Kulkarni hits one past Darshan Bhat.', ctx)).toMatchObject(
      {
        ok: false,
        reason: 'unsupported_number',
      },
    );
    expect(
      validateCommentaryLine('Fourth ball driven nicely by Aarav Kulkarni.', ctx),
    ).toMatchObject({
      ok: false,
      reason: 'unsupported_number',
    });
    expect(
      validateCommentaryLine('Aarav Kulkarni reaches fifty off Darshan Bhat.', ctx),
    ).toMatchObject({
      ok: false,
      reason: 'unsupported_number',
    });
    expect(validateCommentaryLine('Darshan Bhat is on a hat-trick!', ctx)).toMatchObject({
      ok: false,
      reason: 'unsupported_number',
    });
    // Uninvolved roster player
    expect(
      validateCommentaryLine('Kabir Malhotra watches Aarav Kulkarni hit 4.', ctx),
    ).toMatchObject({
      ok: false,
      reason: 'forbidden_name',
    });
    // Unknown hallucinated player/team name
    expect(validateCommentaryLine('Aarav Kulkarni channels Kohli to hit 4.', ctx)).toMatchObject({
      ok: false,
      reason: 'forbidden_name',
    });
    // Totals, milestones, form, history
    expect(
      validateCommentaryLine('Aarav Kulkarni pushes the team score higher with 4.', ctx),
    ).toMatchObject({
      ok: false,
      reason: 'forbidden_claim',
    });
    expect(validateCommentaryLine('Great form from Aarav Kulkarni hitting 4.', ctx)).toMatchObject({
      ok: false,
      reason: 'forbidden_claim',
    });
    expect(
      validateCommentaryLine('Aarav Kulkarni hits 4 again off Darshan Bhat.', ctx),
    ).toMatchObject({
      ok: false,
      reason: 'forbidden_claim',
    });
  });
});

describe('CommentaryWorker', () => {
  it('never blocks enqueue when the LLM hangs, enforces concurrency=2, uses templates on timeout/rejection/full queue, and runs sweeper', async () => {
    const store = new InMemoryCommentaryStore();
    const bus = new InMemoryMatchEventBus();
    const published: WsServerMessage[] = [];
    await bus.subscribe('demo', (ev) => published.push(ev));

    let inFlight = 0;
    let maxInFlight = 0;
    const mockLlm: LlmAdapter = {
      provider: 'mock',
      model: 'mock-1',
      generateText: () => Promise.resolve(null),
      generateJson: async (options, schema) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          const parsed = JSON.parse(options.userPrompt) as { runsBat: number };
          await new Promise((resolve) => setTimeout(resolve, 25));
          if (parsed.runsBat === 6) {
            // Invented number -> must be rejected and replaced with template
            return schema.parse({ commentary: 'Aarav Kulkarni brings up fifty!' });
          }
          if (parsed.runsBat === 2) {
            // Simulate timeout / failure
            return null;
          }
          return schema.parse({ commentary: 'Aarav Kulkarni drives Darshan Bhat for 4.' });
        } finally {
          inFlight -= 1;
        }
      },
    };

    const logs: string[] = [];
    const worker = new CommentaryWorker({
      matchId: 'demo',
      llm: mockLlm,
      store,
      eventBus: bus,
      isLeader: () => true,
      maxQueueSize: 3,
      concurrency: 2,
      logger: {
        info: (msg: unknown) => logs.push(String(msg)),
        warn: (msg: unknown) => logs.push(String(msg)),
      },
    });

    const enqueueStart = Date.now();
    // Enqueue 5 balls with maxQueueSize=3 -> enqueue itself is synchronous/non-blocking!
    worker.enqueue({
      matchId: 'demo',
      ball: makeBallFact({ seq: 1, runsBat: 4 }),
      context: makeContext(makeBallFact({ seq: 1, runsBat: 4 })),
    });
    worker.enqueue({
      matchId: 'demo',
      ball: makeBallFact({ seq: 2, runsBat: 6 }),
      context: makeContext(makeBallFact({ seq: 2, runsBat: 6 })),
    });
    worker.enqueue({
      matchId: 'demo',
      ball: makeBallFact({ seq: 3, runsBat: 2 }),
      context: makeContext(makeBallFact({ seq: 3, runsBat: 2 })),
    });
    worker.enqueue({
      matchId: 'demo',
      ball: makeBallFact({ seq: 4, runsBat: 4 }),
      context: makeContext(makeBallFact({ seq: 4, runsBat: 4 })),
    });
    worker.enqueue({
      matchId: 'demo',
      ball: makeBallFact({ seq: 5, runsBat: 4 }),
      context: makeContext(makeBallFact({ seq: 5, runsBat: 4 })),
    });
    expect(Date.now() - enqueueStart).toBeLessThan(20);

    await worker.waitForIdle();

    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(store.saved.get('demo:1')?.source).toBe('ai');
    expect(store.saved.get('demo:2')?.source).toBe('template'); // rejected
    expect(store.saved.get('demo:3')?.source).toBe('template'); // llm returned null
    expect(store.saved.size).toBe(5);
    expect(published).toHaveLength(5);
    for (const msg of published) {
      expect(wsServerMessageSchema.parse(msg).type).toBe('commentary');
    }

    const stats = worker.getStats();
    expect(stats.rejected).toBe(1);
    expect(stats.ai).toBeGreaterThanOrEqual(1);
    expect(stats.template).toBeGreaterThanOrEqual(2);
    expect(
      logs.some(
        (line) => line.includes('ai=') && line.includes('template=') && line.includes('rejected='),
      ),
    ).toBe(true);

    // Sweeper fills a missed ball
    const missedBall = makeBallFact({ seq: 9, runsBat: 4 });
    store.missing.push({ matchId: 'demo', ball: missedBall, context: makeContext(missedBall) });
    const swept = await worker.sweepOnce();
    expect(swept).toBe(1);
    await worker.waitForIdle();
    expect(store.saved.get('demo:9')?.source).toBe('ai');
  });

  it('backs off to templates during HTTP 429 Retry-After window and skips work when not leader', async () => {
    const store = new InMemoryCommentaryStore();
    const bus = new InMemoryMatchEventBus();
    let nowMs = 1_000_000;
    let calls = 0;

    const rateLimitedLlm: LlmAdapter = {
      provider: 'mock',
      model: 'mock-1',
      generateText: () => Promise.resolve(null),
      generateJson: (options) => {
        calls += 1;
        options.onRateLimit?.(10_000);
        return Promise.resolve(null);
      },
    };

    const worker = new CommentaryWorker({
      matchId: 'demo',
      llm: rateLimitedLlm,
      store,
      eventBus: bus,
      isLeader: () => true,
      concurrency: 1,
      now: () => nowMs,
      logger: { info: () => undefined, warn: () => undefined },
    });

    const b1 = makeBallFact({ seq: 1, runsBat: 4 });
    const b2 = makeBallFact({ seq: 2, runsBat: 4 });
    worker.enqueue({ matchId: 'demo', ball: b1, context: makeContext(b1) });
    await worker.waitForIdle();
    worker.enqueue({ matchId: 'demo', ball: b2, context: makeContext(b2) });
    await worker.waitForIdle();

    expect(calls).toBe(1); // 2nd call skipped during 10s Retry-After backoff
    expect(store.saved.get('demo:1')?.source).toBe('template');
    expect(store.saved.get('demo:2')?.source).toBe('template');

    // Non-leader ignores enqueue
    const followerWorker = new CommentaryWorker({
      matchId: 'demo',
      llm: rateLimitedLlm,
      store,
      eventBus: bus,
      isLeader: () => false,
      logger: { info: () => undefined, warn: () => undefined },
    });
    const b3 = makeBallFact({ seq: 3, runsBat: 4 });
    followerWorker.enqueue({ matchId: 'demo', ball: b3, context: makeContext(b3) });
    await followerWorker.waitForIdle();
    expect(store.saved.has('demo:3')).toBe(false);

    nowMs += 10_001;
    const b4 = makeBallFact({ seq: 4, runsBat: 4 });
    worker.enqueue({ matchId: 'demo', ball: b4, context: makeContext(b4) });
    await worker.waitForIdle();
    expect(calls).toBe(2);
  });
});

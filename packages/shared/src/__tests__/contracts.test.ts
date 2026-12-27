import { describe, expect, it } from 'vitest';
import {
  askRequestSchema,
  askResponseSchema,
  authResponseSchema,
  ballsQuerySchema,
  createChatMessageRequestSchema,
  createPredictionRequestSchema,
  healthResponseSchema,
  loginRequestSchema,
  signupRequestSchema,
  wsQuerySchema,
  wsServerMessageSchema,
} from '../contracts.js';

describe('BRIEF.md contract schemas', () => {
  it('validates health response exact shape', () => {
    expect(healthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
    expect(healthResponseSchema.safeParse({ status: 'healthy' }).success).toBe(false);
  });

  it('normalizes email and validates signup/login payloads', () => {
    const signup = signupRequestSchema.parse({
      email: '  FAN@Example.COM ',
      password: 'strong-password-1',
      name: 'Virat Fan',
    });
    expect(signup.email).toBe('fan@example.com');
    expect(
      signupRequestSchema.safeParse({ email: 'a@b.com', password: 'short', name: 'A' }).success,
    ).toBe(false);
    expect(loginRequestSchema.parse({ email: 'A@B.COM', password: 'x' }).email).toBe('a@b.com');
  });

  it('validates auth response user shape without password hash', () => {
    const parsed = authResponseSchema.parse({
      token: 'jwt-token-value',
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'fan@example.com',
        name: 'Fan One',
        role: 'fan',
        createdAt: '2026-12-27T00:00:00.000Z',
      },
    });
    expect(parsed.user.role).toBe('fan');
  });

  it('parses balls and ws query parameters', () => {
    expect(ballsQuerySchema.parse({})).toEqual({ since: 0 });
    expect(ballsQuerySchema.parse({ since: '12' })).toEqual({ since: 12 });
    expect(ballsQuerySchema.safeParse({ since: '-1' }).success).toBe(false);

    expect(wsQuerySchema.parse({ matchId: 'demo' })).toEqual({ matchId: 'demo' });
    expect(wsQuerySchema.parse({ matchId: 'demo', since: '7' })).toEqual({
      matchId: 'demo',
      since: 7,
    });
    expect(wsQuerySchema.safeParse({ matchId: '' }).success).toBe(false);
  });

  it('enforces prediction buckets, chat limits, and ask response shape', () => {
    expect(createPredictionRequestSchema.parse({ innings: 1, over: 2, bucket: '6-10' })).toEqual({
      innings: 1,
      over: 2,
      bucket: '6-10',
    });
    expect(
      createPredictionRequestSchema.safeParse({ innings: 1, over: 2, bucket: '12+' }).success,
    ).toBe(false);
    expect(createChatMessageRequestSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(askRequestSchema.parse({ question: '  Who is top scorer? ' })).toEqual({
      question: 'Who is top scorer?',
    });
    expect(askResponseSchema.parse({ answer: 'No data yet.', evidence: [] })).toEqual({
      answer: 'No data yet.',
      evidence: [],
    });
  });

  it('validates WS ball frames with type=ball and integer seq', () => {
    const ballFrame = wsServerMessageSchema.parse({
      type: 'ball',
      seq: 1,
      matchId: 'demo',
      cycle: 1,
      innings: 1,
      over: 1,
      ballInOver: 1,
      legalBall: true,
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      runsOffBat: 4,
      extras: 0,
      extraType: 'none',
      totalRuns: 4,
      isWicket: false,
      wicketType: null,
      dismissedBatter: null,
      commentary: null,
      timestamp: '2026-12-27T00:00:00.000Z',
      scoreboard: {
        innings: 1,
        runs: 4,
        wickets: 0,
        legalBalls: 1,
        overs: '0.1',
        runRate: 24,
        target: null,
      },
    });
    expect(ballFrame.type).toBe('ball');
    if (ballFrame.type === 'ball') {
      expect(ballFrame.seq).toBe(1);
    }
  });
});

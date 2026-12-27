import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import {
  computeCyclePredictionPoints,
  derivePredictionDisplayStatus,
  formatChatApiError,
  resolveEvidenceBalls,
} from '../lib/panelHelpers';
import { createInitialMatchState, matchReducer } from '../lib/matchState';

function makeBall(seq: number, innings: 1 | 2, over: number): Ball {
  return {
    seq,
    matchId: 'demo',
    cycle: 1,
    innings,
    over,
    ballInOver: 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Karthik Shetty',
    runsOffBat: 4,
    extras: 0,
    extraType: 'none',
    totalRuns: 4,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: 'Driven through cover.',
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings,
      runs: 4,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 24,
      target: null,
    },
  };
}

describe('panelHelpers', () => {
  it('derives open, locked, scored, and void prediction statuses accurately', () => {
    const balls = [makeBall(1, 1, 1)];
    expect(derivePredictionDisplayStatus({ innings: 1, over: 2, status: 'open' }, balls)).toBe(
      'open',
    );
    expect(derivePredictionDisplayStatus({ innings: 1, over: 1, status: 'open' }, balls)).toBe(
      'locked',
    );
    expect(derivePredictionDisplayStatus({ innings: 1, over: 1, status: 'scored' }, balls)).toBe(
      'scored',
    );
    expect(derivePredictionDisplayStatus({ innings: 1, over: 3, status: 'void' }, balls)).toBe(
      'void',
    );
  });

  it('totals cycle prediction points strictly from scored rows', () => {
    expect(
      computeCyclePredictionPoints([
        { status: 'scored', points: 10 },
        { status: 'scored', points: 3 },
        { status: 'scored', points: 0 },
        { status: 'open', points: null },
        { status: 'void', points: null },
      ]),
    ).toBe(13);
  });

  it('resolves evidence deliveries in order and reports missing seqs', () => {
    const balls = [makeBall(5, 1, 1), makeBall(2, 1, 1)];
    const result = resolveEvidenceBalls([5, 9, 2, 5], balls);
    expect(result.matched.map((b) => b.seq)).toEqual([2, 5]);
    expect(result.missingSeqs).toEqual([9]);
  });

  it('formats inline 422 and 429 chat errors clearly', () => {
    expect(formatChatApiError(422, 'Blocked', { reason: 'abusive language' }, null)).toEqual({
      code: '422',
      text: 'Blocked by moderation (abusive language). Edit your message and try again.',
    });
    expect(formatChatApiError(429, 'Too fast', undefined, 6)).toEqual({
      code: '429',
      text: 'Rate limit reached (5 messages per 10 seconds). Try again in 6s.',
    });
  });

  it('dedupes chat messages by id across optimistic insert and WS echo', () => {
    const msg = {
      id: '33333333-3333-4333-8333-333333333333',
      matchId: 'demo',
      userId: '11111111-1111-4111-8111-111111111111',
      userName: 'Fan A',
      text: 'Great shot',
      createdAt: '2026-12-27T06:00:00.000Z',
    };
    let state = matchReducer(createInitialMatchState('demo'), {
      type: 'WS_MESSAGE',
      message: { type: 'chat', message: msg },
    });
    state = matchReducer(state, {
      type: 'WS_MESSAGE',
      message: { type: 'chat', message: msg },
    });
    expect(state.chatMessages).toHaveLength(1);
  });
});

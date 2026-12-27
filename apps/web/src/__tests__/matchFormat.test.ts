import { describe, expect, it } from 'vitest';
import type { Ball, BatterLine, PublicUser } from '@krikbuzz/shared';
import {
  canBowlNextBall,
  computeCommentaryFeedView,
  computeEndOfOverSummaries,
  computeOverMomentum,
  formatBallLabel,
  formatBallOutcomeChip,
  formatScorecardDismissal,
} from '../lib/matchFormat';

function makeBall(overrides: Partial<Ball> & { seq: number }): Ball {
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Karthik Shetty',
    runsOffBat: 1,
    extras: 0,
    extraType: 'none',
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: null,
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: 1,
      runs: 1,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 6,
      target: null,
    },
    ...overrides,
  };
}

describe('matchFormat helpers', () => {
  it('formats over.ball labels and outcome chips accurately', () => {
    expect(formatBallLabel(makeBall({ seq: 1, over: 1, ballInOver: 0, legalBall: false }))).toBe(
      '0.0',
    );
    expect(formatBallLabel(makeBall({ seq: 2, over: 1, ballInOver: 1 }))).toBe('0.1');
    expect(formatBallLabel(makeBall({ seq: 7, over: 1, ballInOver: 6 }))).toBe('0.6');
    expect(formatBallLabel(makeBall({ seq: 8, over: 2, ballInOver: 1 }))).toBe('1.1');

    expect(formatBallOutcomeChip(makeBall({ seq: 1, runsOffBat: 0, totalRuns: 0 }))).toBe('0');
    expect(formatBallOutcomeChip(makeBall({ seq: 2, runsOffBat: 4, totalRuns: 4 }))).toBe('4');
    expect(formatBallOutcomeChip(makeBall({ seq: 3, runsOffBat: 6, totalRuns: 6 }))).toBe('6');
    expect(
      formatBallOutcomeChip(
        makeBall({ seq: 4, isWicket: true, wicketType: 'bowled', runsOffBat: 0, totalRuns: 0 }),
      ),
    ).toBe('W');
    expect(
      formatBallOutcomeChip(
        makeBall({
          seq: 5,
          extraType: 'wide',
          extras: 1,
          runsOffBat: 0,
          totalRuns: 1,
          legalBall: false,
        }),
      ),
    ).toBe('WD');
    expect(
      formatBallOutcomeChip(
        makeBall({
          seq: 6,
          extraType: 'noball',
          extras: 1,
          runsOffBat: 4,
          totalRuns: 5,
          legalBall: false,
        }),
      ),
    ).toBe('5NB');
    expect(
      formatBallOutcomeChip(
        makeBall({ seq: 7, extraType: 'legbye', extras: 2, runsOffBat: 0, totalRuns: 2 }),
      ),
    ).toBe('2LB');
  });

  it('computes end-of-over summaries, momentum points, and new-balls freeze view', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, over: 1, ballInOver: 1, runsOffBat: 4, totalRuns: 4 }),
      makeBall({ seq: 2, over: 1, ballInOver: 2, runsOffBat: 0, totalRuns: 0 }),
      makeBall({ seq: 3, over: 1, ballInOver: 3, runsOffBat: 1, totalRuns: 1 }),
      makeBall({
        seq: 4,
        over: 1,
        ballInOver: 4,
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'bowled',
      }),
      makeBall({ seq: 5, over: 1, ballInOver: 5, runsOffBat: 2, totalRuns: 2 }),
      makeBall({
        seq: 6,
        over: 1,
        ballInOver: 6,
        runsOffBat: 1,
        totalRuns: 1,
        scoreboard: {
          innings: 1,
          runs: 8,
          wickets: 1,
          legalBalls: 6,
          overs: '1.0',
          runRate: 8,
          target: null,
        },
      }),
      makeBall({
        seq: 7,
        over: 2,
        ballInOver: 1,
        runsOffBat: 6,
        totalRuns: 6,
        scoreboard: {
          innings: 1,
          runs: 14,
          wickets: 1,
          legalBalls: 7,
          overs: '1.1',
          runRate: 12,
          target: null,
        },
      }),
    ];

    const overEnds = computeEndOfOverSummaries(balls);
    expect(overEnds.size).toBe(1);
    expect(overEnds.get(6)).toMatchObject({
      over: 1,
      runsInOver: 8,
      wicketsInOver: 1,
      bucket: '6-10',
      teamRuns: 8,
      teamWickets: 1,
    });

    const momentum = computeOverMomentum(balls);
    expect(momentum).toEqual([
      { key: '1:1', innings: 1, over: 1, runs: 8, wickets: 1, cumulativeRuns: 8, bucket: '6-10' },
      { key: '1:2', innings: 1, over: 2, runs: 6, wickets: 0, cumulativeRuns: 14, bucket: '6-10' },
    ]);

    const liveView = computeCommentaryFeedView(balls, null);
    expect(liveView.visibleBallsNewestFirst.map((b) => b.seq)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(liveView.newBallsCount).toBe(0);

    const frozenView = computeCommentaryFeedView(balls, 5);
    expect(frozenView.visibleBallsNewestFirst.map((b) => b.seq)).toEqual([5, 4, 3, 2, 1]);
    expect(frozenView.newBallsCount).toBe(2);
  });

  it('formats dismissals honestly and restricts Bowl next ball strictly to admin', () => {
    const baseBatter: BatterLine = {
      name: 'Aarav Kulkarni',
      runs: 12,
      balls: 8,
      fours: 1,
      sixes: 0,
      strikeRate: 150,
      out: true,
      dismissal: 'caught',
      dismissedBy: 'Darshan Bhat',
    };
    expect(formatScorecardDismissal(baseBatter)).toBe('caught (b Darshan Bhat)');
    expect(
      formatScorecardDismissal({ ...baseBatter, dismissal: 'run_out', dismissedBy: null }),
    ).toBe('run out');
    expect(formatScorecardDismissal({ ...baseBatter, out: false, dismissal: null })).toBe(
      'not out',
    );

    const fan: PublicUser = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'fan@example.com',
      name: 'Fan',
      role: 'fan',
      createdAt: '2026-12-27T06:00:00.000Z',
    };
    expect(canBowlNextBall(null)).toBe(false);
    expect(canBowlNextBall(fan)).toBe(false);
    expect(canBowlNextBall({ ...fan, role: 'admin' })).toBe(true);
  });
});

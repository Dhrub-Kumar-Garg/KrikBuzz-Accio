import { describe, expect, it } from 'vitest';
import type { Ball, MatchScorecard } from '@krikbuzz/shared';
import { generateMatchNotes } from '../lib/matchNotes';

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq'>): Ball {
  const runsOffBat = overrides.runsOffBat ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: ((overrides.seq - 1) % 6) + 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    nonStriker: 'Rohan Deshmukh',
    bowler: 'Tejas Reddy',
    runsOffBat,
    extras,
    extraType: 'none',
    totalRuns: runsOffBat + extras,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: null,
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: overrides.innings ?? 1,
      runs: runsOffBat + extras,
      wickets: 0,
      legalBalls: overrides.seq,
      overs: `0.${String(Math.min(5, overrides.seq))}`,
      runRate: 6,
      target: null,
    },
    ...overrides,
  };
}

describe('generateMatchNotes', () => {
  it('returns empty list when there are no deliveries or notable events', () => {
    expect(generateMatchNotes({ balls: [] })).toEqual([]);
    const quietBalls = [
      makeBall({ seq: 1, runsOffBat: 1, over: 1, ballInOver: 1 }),
      makeBall({ seq: 2, runsOffBat: 0, over: 1, ballInOver: 2 }),
      makeBall({ seq: 3, runsOffBat: 2, over: 1, ballInOver: 3 }),
    ];
    expect(generateMatchNotes({ balls: quietBalls })).toEqual([]);
  });

  it('groups wickets in quick succession and ignores widely spaced wickets', () => {
    const balls = [
      makeBall({
        seq: 1,
        over: 1,
        ballInOver: 1,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Batter One',
      }),
      makeBall({ seq: 2, over: 1, ballInOver: 2 }),
      makeBall({
        seq: 3,
        over: 1,
        ballInOver: 3,
        isWicket: true,
        wicketType: 'caught',
        dismissedBatter: 'Batter Two',
      }),
      makeBall({
        seq: 4,
        over: 1,
        ballInOver: 4,
        isWicket: true,
        wicketType: 'lbw',
        dismissedBatter: 'Batter Three',
      }),
      // 7 quiet legal balls later -> separate isolated wicket
      ...Array.from({ length: 7 }, (_v, idx) =>
        makeBall({ seq: 5 + idx, over: 2, ballInOver: (idx % 6) + 1 }),
      ),
      makeBall({
        seq: 12,
        over: 3,
        ballInOver: 1,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Batter Four',
      }),
    ];

    const notes = generateMatchNotes({ balls }).filter((n) => n.kind === 'quick_wickets');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.headline).toBe('3 wickets in 4 balls');
    expect(notes[0]?.ballSeqs).toEqual([1, 3, 4]);
    expect(notes[0]?.seq).toBe(4);
  });

  it('generates 50 and 100 batter milestones without counting wides as balls faced', () => {
    const balls: Ball[] = [
      // Wide should not increment ballsFaced
      makeBall({
        seq: 1,
        extraType: 'wide',
        extras: 1,
        totalRuns: 1,
        legalBall: false,
        batter: 'Aarav Kulkarni',
      }),
    ];
    for (let i = 0; i < 8; i += 1) {
      balls.push(makeBall({ seq: 2 + i, over: Math.floor(i / 6) + 1, runsOffBat: 6 }));
    }
    // Seq 10: 48 -> 52 off 9 balls faced (wide excluded)
    balls.push(makeBall({ seq: 10, over: 2, runsOffBat: 4 }));
    for (let i = 0; i < 8; i += 1) {
      balls.push(makeBall({ seq: 11 + i, over: 3, runsOffBat: 6 }));
    }
    // Total runs: 52 + 48 = 100 off 17 balls faced

    const notes = generateMatchNotes({ balls });
    const fifty = notes.find((n) => n.kind === 'fifty');
    const hundred = notes.find((n) => n.kind === 'hundred');

    expect(fifty?.headline).toBe('Aarav Kulkarni reaches 50 (52 off 9b)');
    expect(fifty?.seq).toBe(10);
    expect(fifty?.ballSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    expect(hundred?.headline).toBe('Aarav Kulkarni scores 100 (100 off 17b)');
    expect(hundred?.seq).toBe(18);
    expect(hundred?.ballSeqs).toHaveLength(18);
  });

  it('flags big overs (>= 15 runs) and skips 14-run overs', () => {
    const balls = [
      // Over 1: 14 runs -> NOT a big over
      makeBall({ seq: 1, over: 1, ballInOver: 1, runsOffBat: 6 }),
      makeBall({ seq: 2, over: 1, ballInOver: 2, runsOffBat: 4 }),
      makeBall({ seq: 3, over: 1, ballInOver: 3, runsOffBat: 4 }),
      // Over 2: 18 runs -> BIG over
      makeBall({ seq: 4, over: 2, ballInOver: 1, runsOffBat: 6, bowler: 'Darshan Bhat' }),
      makeBall({ seq: 5, over: 2, ballInOver: 2, runsOffBat: 6, bowler: 'Darshan Bhat' }),
      makeBall({ seq: 6, over: 2, ballInOver: 3, runsOffBat: 6, bowler: 'Darshan Bhat' }),
    ];

    const bigOvers = generateMatchNotes({ balls }).filter((n) => n.kind === 'big_over');
    expect(bigOvers).toHaveLength(1);
    expect(bigOvers[0]?.headline).toBe('Big over: 18 runs in Over 2 off Darshan Bhat');
    expect(bigOvers[0]?.detail).toContain('3×6');
    expect(bigOvers[0]?.ballSeqs).toEqual([4, 5, 6]);
  });

  it('detects 50-run partnerships and resets on wickets', () => {
    const balls: Ball[] = [];
    for (let i = 1; i <= 8; i += 1) {
      balls.push(
        makeBall({
          seq: i,
          over: Math.floor((i - 1) / 6) + 1,
          runsOffBat: 6,
          batter: 'Aarav Kulkarni',
          nonStriker: 'Rohan Deshmukh',
        }),
      );
    }
    // 48 -> 52 (50-run partnership)
    balls.push(
      makeBall({
        seq: 9,
        over: 2,
        runsOffBat: 4,
        batter: 'Aarav Kulkarni',
        nonStriker: 'Rohan Deshmukh',
      }),
    );
    // Wicket resets partnership stand
    balls.push(
      makeBall({
        seq: 10,
        over: 2,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Aarav Kulkarni',
      }),
    );
    // Next stand scores 12 runs -> no second partnership note
    balls.push(
      makeBall({
        seq: 11,
        over: 2,
        runsOffBat: 6,
        batter: 'Devansh Patwardhan',
        nonStriker: 'Rohan Deshmukh',
      }),
    );
    balls.push(
      makeBall({
        seq: 12,
        over: 2,
        runsOffBat: 6,
        batter: 'Devansh Patwardhan',
        nonStriker: 'Rohan Deshmukh',
      }),
    );

    const partnerships = generateMatchNotes({ balls }).filter((n) => n.kind === 'partnership_50');
    expect(partnerships).toHaveLength(1);
    expect(partnerships[0]?.headline).toBe('50-run partnership: Aarav Kulkarni & Rohan Deshmukh');
    expect(partnerships[0]?.ballSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('includes innings results from the scorecard and sorts newest first while filtering to latest cycle', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, cycle: 1, innings: 1, runsOffBat: 6 }),
      makeBall({ seq: 50, cycle: 2, innings: 1, over: 5, ballInOver: 6, runsOffBat: 2 }),
      makeBall({ seq: 80, cycle: 2, innings: 2, over: 4, ballInOver: 6, runsOffBat: 4 }),
    ];

    const scorecard: MatchScorecard = {
      innings: [
        {
          innings: 1,
          battingTeam: 'Mumbai Mariners',
          bowlingTeam: 'Bengaluru Bolts',
          runs: 52,
          wickets: 3,
          legalBalls: 30,
          overs: '5.0',
          runRate: 10.4,
          target: null,
          requiredRuns: null,
          requiredRunRate: null,
          extras: { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 },
          batters: [],
          bowlers: [],
          didNotBat: [],
          fallOfWickets: [],
          thisOver: [],
          currentStriker: null,
          currentNonStriker: null,
          currentBowler: null,
          isComplete: true,
          endReason: 'overs_complete',
        },
        {
          innings: 2,
          battingTeam: 'Bengaluru Bolts',
          bowlingTeam: 'Mumbai Mariners',
          runs: 55,
          wickets: 2,
          legalBalls: 24,
          overs: '4.0',
          runRate: 13.75,
          target: 53,
          requiredRuns: 0,
          requiredRunRate: 0,
          extras: { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 },
          batters: [],
          bowlers: [],
          didNotBat: [],
          fallOfWickets: [],
          thisOver: [],
          currentStriker: null,
          currentNonStriker: null,
          currentBowler: null,
          isComplete: true,
          endReason: 'target_reached',
        },
      ],
      scoreboard: {
        innings: 2,
        runs: 55,
        wickets: 2,
        legalBalls: 24,
        overs: '4.0',
        runRate: 13.75,
        target: 53,
      },
      result: {
        winner: 'Bengaluru Bolts',
        summary: 'Bengaluru Bolts won by 8 wickets',
      },
    };

    const notes = generateMatchNotes({ balls, scorecard });
    expect(notes.map((n) => n.seq)).toEqual([80, 50]);
    expect(notes[0]?.headline).toBe('Match result: Bengaluru Bolts won by 8 wickets');
    expect(notes[0]?.ballSeqs).toEqual([80]);
    expect(notes[1]?.headline).toBe('Innings 1 complete: Mumbai Mariners 52/3 (5.0)');
    expect(notes[1]?.detail).toBe('Target 53 for Bengaluru Bolts');
    expect(notes[1]?.ballSeqs).toEqual([50]);
  });
});

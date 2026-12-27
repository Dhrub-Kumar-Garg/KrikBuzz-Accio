import { describe, expect, it } from 'vitest';
import type { Ball, MatchRoster } from '@krikbuzz/shared';
import {
  computeRewindJumpTargets,
  computeRewindState,
  formatRewindPointLabel,
} from '../lib/rewindHelpers';

function makeTeam(name: string, shortName: string) {
  return {
    name,
    shortName,
    players: Array.from({ length: 11 }, (_v, idx) => ({
      name: `${shortName} Player ${String(idx + 1)}`,
      role: idx < 5 ? ('batter' as const) : ('bowler' as const),
      isBowler: idx >= 5,
    })),
  };
}

const ROSTER: MatchRoster = {
  teamA: makeTeam('Mumbai Mariners', 'MUM'),
  teamB: makeTeam('Bengaluru Bolts', 'BLR'),
};

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq' | 'over' | 'ballInOver'>): Ball {
  const runsOffBat = overrides.runsOffBat ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    legalBall: true,
    battingTeam: 'Mumbai Mariners',
    bowlingTeam: 'Bengaluru Bolts',
    batter: 'MUM Player 1',
    nonStriker: 'MUM Player 2',
    bowler: 'BLR Player 6',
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
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 0,
      target: null,
    },
    ...overrides,
  };
}

describe('match rewind helpers', () => {
  const sampleBalls: Ball[] = [
    makeBall({
      seq: 10,
      over: 1,
      ballInOver: 1,
      runsOffBat: 4,
      scoreboard: {
        innings: 1,
        runs: 4,
        wickets: 0,
        legalBalls: 1,
        overs: '0.1',
        runRate: 24,
        target: null,
      },
    }),
    makeBall({
      seq: 11,
      over: 1,
      ballInOver: 2,
      batter: 'MUM Player 1',
      nonStriker: 'MUM Player 2',
      runsOffBat: 1,
      scoreboard: {
        innings: 1,
        runs: 5,
        wickets: 0,
        legalBalls: 2,
        overs: '0.2',
        runRate: 15,
        target: null,
      },
    }),
    makeBall({
      seq: 12,
      over: 1,
      ballInOver: 3,
      batter: 'MUM Player 2',
      nonStriker: 'MUM Player 1',
      isWicket: true,
      wicketType: 'bowled',
      dismissedBatter: 'MUM Player 2',
      scoreboard: {
        innings: 1,
        runs: 5,
        wickets: 1,
        legalBalls: 3,
        overs: '0.3',
        runRate: 10,
        target: null,
      },
    }),
    makeBall({
      seq: 13,
      over: 2,
      ballInOver: 1,
      batter: 'MUM Player 3',
      nonStriker: 'MUM Player 1',
      bowler: 'BLR Player 7',
      runsOffBat: 6,
      scoreboard: {
        innings: 1,
        runs: 11,
        wickets: 1,
        legalBalls: 4,
        overs: '1.1',
        runRate: 16.5,
        target: null,
      },
    }),
  ];

  it('recomputes scoreboard and scorecard strictly up to rewindSeq via shared scoring', () => {
    const atBall2 = computeRewindState(sampleBalls, ROSTER, 5, 11);
    expect(atBall2).not.toBeNull();
    expect(atBall2?.ballsUpToPoint.map((b) => b.seq)).toEqual([10, 11]);
    expect(atBall2?.newBallsCount).toBe(2);
    expect(atBall2?.scorecard.scoreboard.runs).toBe(5);
    expect(atBall2?.scorecard.scoreboard.wickets).toBe(0);
    expect(atBall2?.scorecard.scoreboard.overs).toBe('0.2');
    expect(atBall2?.scorecard.innings[0]?.batters[0]?.runs).toBe(5);

    const atWicket = computeRewindState(sampleBalls, ROSTER, 5, 12);
    expect(atWicket?.scorecard.scoreboard.runs).toBe(5);
    expect(atWicket?.scorecard.scoreboard.wickets).toBe(1);
    expect(atWicket?.scorecard.innings[0]?.fallOfWickets).toHaveLength(1);
    expect(atWicket?.scorecard.innings[0]?.fallOfWickets[0]?.batter).toBe('MUM Player 2');
    expect(atWicket?.newBallsCount).toBe(1);
  });

  it('keeps rewind pinned to the chosen seq even after new live balls arrive', () => {
    const withNewLiveBall = [
      ...sampleBalls,
      makeBall({
        seq: 14,
        over: 2,
        ballInOver: 2,
        batter: 'MUM Player 3',
        nonStriker: 'MUM Player 1',
        bowler: 'BLR Player 7',
        runsOffBat: 4,
      }),
    ];
    const rewound = computeRewindState(withNewLiveBall, ROSTER, 5, 11);
    expect(rewound?.activeBall.seq).toBe(11);
    expect(rewound?.newBallsCount).toBe(3);
    expect(rewound?.scorecard.scoreboard.runs).toBe(5);
  });

  it('builds jump-to-wicket and jump-to-over targets cleanly', () => {
    const targets = computeRewindJumpTargets(sampleBalls);
    expect(targets.wickets).toHaveLength(1);
    expect(targets.wickets[0]?.seq).toBe(12);
    expect(targets.wickets[0]?.label).toContain('MUM Player 2');

    expect(targets.overs).toHaveLength(2);
    expect(targets.overs[0]?.seq).toBe(12);
    expect(targets.overs[1]?.seq).toBe(13);
    const wicketBall = sampleBalls[2];
    expect(wicketBall).toBeDefined();
    if (wicketBall) {
      expect(formatRewindPointLabel(wicketBall)).toBe('Inn 1 · 0.3 · #12');
    }
  });
});

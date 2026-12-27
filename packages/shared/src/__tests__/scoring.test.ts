import { describe, expect, it } from 'vitest';
import type { MatchRoster } from '../contracts.js';
import {
  classifyOverBucket,
  computeMatchScorecard,
  computeOvers,
  computeRunRate,
  computeScoreboard,
  isLegalExtra,
  scorePrediction,
  type ScorecardBall,
} from '../scoring.js';

const TEST_ROSTER: MatchRoster = {
  teamA: {
    name: 'Mumbai Mariners',
    shortName: 'MUM',
    players: [
      { name: 'A1', role: 'batter', isBowler: false },
      { name: 'A2', role: 'batter', isBowler: false },
      { name: 'A3', role: 'batter', isBowler: false },
      { name: 'A4', role: 'batter', isBowler: false },
      { name: 'A5', role: 'batter', isBowler: false },
      { name: 'A6', role: 'all_rounder', isBowler: true },
      { name: 'A7', role: 'all_rounder', isBowler: true },
      { name: 'A8', role: 'bowler', isBowler: true },
      { name: 'A9', role: 'bowler', isBowler: true },
      { name: 'A10', role: 'bowler', isBowler: true },
      { name: 'A11', role: 'bowler', isBowler: true },
    ],
  },
  teamB: {
    name: 'Bengaluru Bolts',
    shortName: 'BLR',
    players: [
      { name: 'B1', role: 'batter', isBowler: false },
      { name: 'B2', role: 'batter', isBowler: false },
      { name: 'B3', role: 'batter', isBowler: false },
      { name: 'B4', role: 'batter', isBowler: false },
      { name: 'B5', role: 'batter', isBowler: false },
      { name: 'B6', role: 'all_rounder', isBowler: true },
      { name: 'B7', role: 'all_rounder', isBowler: true },
      { name: 'B8', role: 'bowler', isBowler: true },
      { name: 'B9', role: 'bowler', isBowler: true },
      { name: 'B10', role: 'bowler', isBowler: true },
      { name: 'B11', role: 'bowler', isBowler: true },
    ],
  },
};

function makeBall(
  seq: number,
  over: number,
  ball: number,
  overrides: Partial<ScorecardBall> = {},
): ScorecardBall {
  const extraType = overrides.extraType ?? null;
  const isLegal = overrides.isLegal ?? (extraType !== 'wide' && extraType !== 'noball');
  return {
    seq,
    innings: 1,
    over,
    ball,
    isLegal,
    battingTeam: 'Mumbai Mariners',
    bowlingTeam: 'Bengaluru Bolts',
    batter: 'A1',
    nonStriker: 'A2',
    bowler: 'B7',
    runsBat: 0,
    extras: 0,
    extraType: null,
    wicketType: null,
    playerOut: null,
    ...overrides,
  };
}

describe('pure cricket scoring helpers', () => {
  it('formats overs from legal balls only', () => {
    expect(computeOvers(0)).toBe('0.0');
    expect(computeOvers(5)).toBe('0.5');
    expect(computeOvers(6)).toBe('1.0');
    expect(computeOvers(14)).toBe('2.2');
  });

  it('computes run rate safely with zero legal balls and rounds to 2 decimals', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(2, 0)).toBe(0);
    expect(computeRunRate(10, 6)).toBe(10);
    expect(computeRunRate(10, 7)).toBe(8.57);
  });

  it('classifies over run buckets and scores exact/adjacent/miss', () => {
    expect(classifyOverBucket(0)).toBe('0-5');
    expect(classifyOverBucket(5)).toBe('0-5');
    expect(classifyOverBucket(6)).toBe('6-10');
    expect(classifyOverBucket(10)).toBe('6-10');
    expect(classifyOverBucket(11)).toBe('11+');

    expect(scorePrediction('0-5', '0-5')).toBe(10);
    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('6-10', '11+')).toBe(3);
    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('11+', '0-5')).toBe(0);
  });

  it('excludes wides and no-balls from legal ball count in scoreboard calculation', () => {
    expect(isLegalExtra('wide')).toBe(false);
    expect(isLegalExtra('noball')).toBe(false);
    expect(isLegalExtra('bye')).toBe(true);
    expect(isLegalExtra('legbye')).toBe(true);
    expect(isLegalExtra('none')).toBe(true);

    const board = computeScoreboard(
      [
        { innings: 1, runsOffBat: 4, extras: 0, extraType: 'none', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 1, extraType: 'wide', isWicket: false },
        { innings: 1, runsOffBat: 1, extras: 1, extraType: 'noball', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 2, extraType: 'legbye', isWicket: false },
        { innings: 1, runsOffBat: 0, extras: 0, extraType: 'none', isWicket: true },
        { innings: 2, runsOffBat: 6, extras: 0, extraType: 'none', isWicket: false },
      ],
      1,
    );

    expect(board).toEqual({
      innings: 1,
      runs: 9,
      wickets: 1,
      legalBalls: 3,
      overs: '0.3',
      runRate: 18,
      target: null,
    });
  });
});

describe('computeMatchScorecard rules', () => {
  it('handles wides, no-balls, byes, leg-byes, strike rotation, and batter/bowler charging', () => {
    const balls: ScorecardBall[] = [
      // Wide (1 penalty, 0 run) -> not legal, not ball faced, no rotate
      makeBall(1, 1, 0, { extraType: 'wide', extras: 1 }),
      // Wide + 1 run -> not legal, not ball faced, rotates strike to A2
      makeBall(2, 1, 0, { extraType: 'wide', extras: 2 }),
      // No-ball + 4 off bat -> not legal, ball faced by A2, bowler charged 5 (4+1), no rotate
      makeBall(3, 1, 0, {
        batter: 'A2',
        nonStriker: 'A1',
        extraType: 'noball',
        runsBat: 4,
        extras: 1,
      }),
      // Bye (1 run) -> legal, ball faced by A2, not charged to batter or bowler, rotates to A1
      makeBall(4, 1, 1, {
        batter: 'A2',
        nonStriker: 'A1',
        extraType: 'bye',
        extras: 1,
      }),
      // Leg-bye (2 runs) -> legal, ball faced by A1, not charged to batter or bowler, no rotate
      makeBall(5, 1, 2, {
        batter: 'A1',
        nonStriker: 'A2',
        extraType: 'legbye',
        extras: 2,
      }),
      // Normal 1 run -> legal, ball faced by A1, rotates to A2
      makeBall(6, 1, 3, {
        batter: 'A1',
        nonStriker: 'A2',
        runsBat: 1,
      }),
    ];

    const scorecard = computeMatchScorecard(TEST_ROSTER, balls);
    const inn1 = scorecard.innings[0];
    expect(inn1).toBeDefined();
    if (!inn1) return;

    expect(inn1.runs).toBe(1 + 2 + 5 + 1 + 2 + 1);
    expect(inn1.legalBalls).toBe(3);
    expect(inn1.overs).toBe('0.3');
    expect(inn1.extras).toEqual({ wides: 3, noballs: 1, byes: 1, legbyes: 2, total: 7 });
    expect(inn1.thisOver).toEqual(['Wd', 'Wd+1', 'Nb+4', '1b', '2lb', '1']);
    expect(inn1.currentStriker).toBe('A2');
    expect(inn1.currentNonStriker).toBe('A1');

    const a1 = inn1.batters.find((b) => b.name === 'A1');
    const a2 = inn1.batters.find((b) => b.name === 'A2');
    const b7 = inn1.bowlers.find((b) => b.name === 'B7');

    // A1 faced leg-bye (1) + normal 1 (1) = 2 balls; wides excluded
    expect(a1).toMatchObject({ runs: 1, balls: 2, fours: 0, sixes: 0, strikeRate: 50 });
    // A2 faced no-ball (1) + bye (1) = 2 balls, 4 runs, 1 four
    expect(a2).toMatchObject({ runs: 4, balls: 2, fours: 1, sixes: 0, strikeRate: 200 });
    // Bowler charged: wide(1) + wide(2) + noball(4+1) + normal(1) = 9 (byes & leg-byes excluded)
    expect(b7).toMatchObject({ legalBalls: 3, overs: '0.3', maidens: 0, runs: 9, economy: 18 });

    // Reconciliation: batter runs + extras = total
    const batterRuns = inn1.batters.reduce((sum, b) => sum + b.runs, 0);
    expect(batterRuns + inn1.extras.total).toBe(inn1.runs);
  });

  it('rotates strike on odd runs AND at over end (double swap leaves striker unchanged)', () => {
    const balls: ScorecardBall[] = [
      makeBall(1, 1, 1, { runsBat: 0 }),
      makeBall(2, 1, 2, { runsBat: 0 }),
      makeBall(3, 1, 3, { runsBat: 0 }),
      makeBall(4, 1, 4, { runsBat: 0 }),
      makeBall(5, 1, 5, { runsBat: 0 }),
      makeBall(6, 1, 6, { runsBat: 1 }), // odd run swaps A1/A2, over-end swaps back -> A1 stays on strike
    ];

    const scorecard = computeMatchScorecard(TEST_ROSTER, balls);
    const inn1 = scorecard.innings[0];
    expect(inn1?.overs).toBe('1.0');
    expect(inn1?.currentStriker).toBe('A1');
    expect(inn1?.currentNonStriker).toBe('A2');
    expect(inn1?.bowlers[0]?.maidens).toBe(0);
  });

  it('credits a maiden over even when only byes or leg-byes were scored', () => {
    const balls: ScorecardBall[] = [
      makeBall(1, 1, 1, { extraType: 'bye', extras: 1 }),
      makeBall(2, 1, 2, { runsBat: 0 }),
      makeBall(3, 1, 3, { extraType: 'legbye', extras: 2 }),
      makeBall(4, 1, 4, { runsBat: 0 }),
      makeBall(5, 1, 5, { runsBat: 0 }),
      makeBall(6, 1, 6, { runsBat: 0 }),
    ];

    const scorecard = computeMatchScorecard(TEST_ROSTER, balls);
    expect(scorecard.innings[0]?.bowlers[0]).toMatchObject({
      overs: '1.0',
      maidens: 1,
      runs: 0,
      economy: 0,
    });
    expect(scorecard.innings[0]?.runs).toBe(3);
  });

  it('rejects consecutive overs by the same bowler and exceeding 4 overs per bowler', () => {
    const consecutive: ScorecardBall[] = [];
    let seq = 1;
    for (let i = 1; i <= 6; i += 1) {
      consecutive.push(makeBall(seq++, 1, i, { bowler: 'B7' }));
    }
    consecutive.push(makeBall(seq, 2, 1, { bowler: 'B7' }));
    expect(() => computeMatchScorecard(TEST_ROSTER, consecutive)).toThrow(/consecutive overs/i);

    const tooManyOvers: ScorecardBall[] = [];
    seq = 1;
    for (let over = 1; over <= 9; over += 1) {
      const bowler = over % 2 === 1 ? 'B7' : 'B8';
      for (let i = 1; i <= 6; i += 1) {
        tooManyOvers.push(makeBall(seq++, over, i, { bowler }));
      }
    }
    expect(() => computeMatchScorecard(TEST_ROSTER, tooManyOvers)).toThrow(
      /cannot bowl more than 4 overs/i,
    );
  });

  it('excludes run outs from bowler wickets and enforces allowed dismissals on wides and no-balls', () => {
    // Valid: stumped off wide, run out off no-ball, run out off legal ball, hit_wicket off wide
    const valid = computeMatchScorecard(TEST_ROSTER, [
      makeBall(1, 1, 1, {
        extraType: 'wide',
        extras: 1,
        wicketType: 'stumped',
        playerOut: 'A1',
      }),
      makeBall(2, 1, 1, {
        batter: 'A3',
        extraType: 'noball',
        extras: 1,
        wicketType: 'run_out',
        playerOut: 'A2',
      }),
      makeBall(3, 1, 1, {
        batter: 'A3',
        nonStriker: 'A4',
        wicketType: 'run_out',
        playerOut: 'A3',
      }),
      makeBall(4, 1, 1, {
        batter: 'A5',
        nonStriker: 'A4',
        extraType: 'wide',
        extras: 1,
        wicketType: 'hit_wicket',
        playerOut: 'A5',
      }),
    ]);

    const inn1 = valid.innings[0];
    expect(inn1?.wickets).toBe(4);
    expect(inn1?.bowlers[0]?.wickets).toBe(2); // stumped + hit_wicket only; both run outs excluded
    expect(inn1?.fallOfWickets).toHaveLength(4);
    expect(inn1?.batters.find((b) => b.name === 'A2')?.dismissedBy).toBeNull();
    expect(inn1?.batters.find((b) => b.name === 'A1')?.dismissedBy).toBe('B7');

    // Disallowed on wide: bowled, caught, lbw
    for (const bad of ['bowled', 'caught', 'lbw'] as const) {
      expect(() =>
        computeMatchScorecard(TEST_ROSTER, [
          makeBall(1, 1, 0, { extraType: 'wide', extras: 1, wicketType: bad, playerOut: 'A1' }),
        ]),
      ).toThrow(/not allowed/i);
    }

    // Disallowed on no-ball: bowled, caught, lbw, stumped, hit_wicket
    for (const bad of ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket'] as const) {
      expect(() =>
        computeMatchScorecard(TEST_ROSTER, [
          makeBall(1, 1, 0, { extraType: 'noball', extras: 1, wicketType: bad, playerOut: 'A1' }),
        ]),
      ).toThrow(/not allowed/i);
    }
  });

  it('ends innings at 10 wickets and rejects extra deliveries afterward', () => {
    const balls: ScorecardBall[] = [];
    for (let w = 1; w <= 10; w += 1) {
      balls.push(
        makeBall(w, Math.floor((w - 1) / 6) + 1, ((w - 1) % 6) + 1, {
          batter: `A${String(w)}`,
          nonStriker: w === 10 ? 'A11' : `A${String(w + 1)}`,
          bowler: w <= 6 ? 'B7' : 'B8',
          wicketType: 'bowled',
          playerOut: `A${String(w)}`,
        }),
      );
    }
    const scorecard = computeMatchScorecard(TEST_ROSTER, balls);
    expect(scorecard.innings[0]?.isComplete).toBe(true);
    expect(scorecard.innings[0]?.endReason).toBe('all_out');
    expect(scorecard.innings[0]?.didNotBat).toEqual([]);

    expect(() =>
      computeMatchScorecard(TEST_ROSTER, [
        ...balls,
        makeBall(11, 2, 5, { batter: 'A11', nonStriker: 'A10', bowler: 'B8' }),
      ]),
    ).toThrow(/already ended/i);
  });

  it('reconciles a full 20-over simulated match with a chase ending when target is reached', () => {
    const teamABowlers = ['A7', 'A8', 'A9', 'A10', 'A11'];
    const teamBBowlers = ['B7', 'B8', 'B9', 'B10', 'B11'];
    const balls: ScorecardBall[] = [];
    let seq = 1;

    // Innings 1: 20 full overs (each of 5 bowlers bowls exactly 4 overs, never consecutive)
    const inn1Batting = TEST_ROSTER.teamA.players.map((p) => p.name);
    let striker = inn1Batting[0] ?? 'A1';
    let nonStriker = inn1Batting[1] ?? 'A2';
    let nextBatterIdx = 2;
    let inn1Total = 0;

    for (let over = 1; over <= 20; over += 1) {
      const bowler = teamBBowlers[(over - 1) % teamBBowlers.length] ?? 'B7';
      for (let legal = 1; legal <= 6; legal += 1) {
        if (over === 1 && legal === 2) {
          balls.push(
            makeBall(seq++, over, legal - 1, {
              battingTeam: 'Mumbai Mariners',
              bowlingTeam: 'Bengaluru Bolts',
              batter: striker,
              nonStriker,
              bowler,
              extraType: 'wide',
              extras: 2,
            }),
          );
          inn1Total += 2;
          const tmp = striker;
          striker = nonStriker;
          nonStriker = tmp;
        }
        if (over === 5 && legal === 4) {
          balls.push(
            makeBall(seq++, over, legal - 1, {
              battingTeam: 'Mumbai Mariners',
              bowlingTeam: 'Bengaluru Bolts',
              batter: striker,
              nonStriker,
              bowler,
              extraType: 'noball',
              runsBat: 6,
              extras: 1,
            }),
          );
          inn1Total += 7;
        }

        // Over 2 is a maiden (all 0s), otherwise mix of 0, 1, 2, 4, 6, bye, legbye, and wickets
        let extraType: ScorecardBall['extraType'] = null;
        let runsBat = 0;
        let extras = 0;
        let wicketType: ScorecardBall['wicketType'] = null;
        let playerOut: string | null = null;

        if (over === 2) {
          runsBat = 0;
        } else if (over === 3 && legal === 3) {
          extraType = 'bye';
          extras = 1;
        } else if (over === 4 && legal === 5) {
          extraType = 'legbye';
          extras = 2;
        } else if ((over === 6 && legal === 6) || (over === 12 && legal === 2)) {
          wicketType = 'caught';
          playerOut = striker;
        } else if (over === 15 && legal === 4) {
          wicketType = 'run_out';
          playerOut = nonStriker;
          runsBat = 1;
        } else {
          const pattern = [0, 1, 4, 2, 1, 6];
          runsBat = pattern[(over + legal) % pattern.length] ?? 0;
        }

        balls.push(
          makeBall(seq++, over, legal, {
            battingTeam: 'Mumbai Mariners',
            bowlingTeam: 'Bengaluru Bolts',
            batter: striker,
            nonStriker,
            bowler,
            runsBat,
            extras,
            extraType,
            wicketType,
            playerOut,
          }),
        );
        inn1Total += runsBat + extras;

        const runsRun = extraType ? extras : runsBat;
        if (runsRun % 2 === 1) {
          const tmp = striker;
          striker = nonStriker;
          nonStriker = tmp;
        }
        if (playerOut !== null) {
          const incoming = inn1Batting[nextBatterIdx++] ?? 'A11';
          if (striker === playerOut) striker = incoming;
          else nonStriker = incoming;
        }
        if (legal === 6) {
          const tmp = striker;
          striker = nonStriker;
          nonStriker = tmp;
        }
      }
    }

    // Innings 2: chase until target reached (inn1Total + 1)
    const target = inn1Total + 1;
    const inn2Batting = TEST_ROSTER.teamB.players.map((p) => p.name);
    striker = inn2Batting[0] ?? 'B1';
    nonStriker = inn2Batting[1] ?? 'B2';
    nextBatterIdx = 2;
    let inn2Total = 0;

    for (let over = 1; over <= 20 && inn2Total < target; over += 1) {
      const bowler = teamABowlers[(over - 1) % teamABowlers.length] ?? 'A7';
      for (let legal = 1; legal <= 6 && inn2Total < target; legal += 1) {
        let runsBat = (over + legal) % 3 === 0 ? 6 : 4;
        let wicketType: ScorecardBall['wicketType'] = null;
        let playerOut: string | null = null;
        if (over === 1 && legal === 6) {
          runsBat = 0;
          wicketType = 'bowled';
          playerOut = striker;
        } else if (inn2Total + runsBat >= target) {
          runsBat = Math.min(4, target - inn2Total);
        }
        balls.push(
          makeBall(seq++, over, legal, {
            innings: 2,
            battingTeam: 'Bengaluru Bolts',
            bowlingTeam: 'Mumbai Mariners',
            batter: striker,
            nonStriker,
            bowler,
            runsBat,
            wicketType,
            playerOut,
          }),
        );
        inn2Total += runsBat;
        if (playerOut !== null) {
          const incoming = inn2Batting[nextBatterIdx++] ?? 'B11';
          striker = incoming;
        }
        if (legal === 6) {
          const tmp = striker;
          striker = nonStriker;
          nonStriker = tmp;
        }
      }
    }

    const scorecard = computeMatchScorecard(TEST_ROSTER, balls);
    const inn1 = scorecard.innings[0];
    const inn2 = scorecard.innings[1];
    expect(inn1).toBeDefined();
    expect(inn2).toBeDefined();
    if (!inn1 || !inn2) return;

    // Innings 1 reconciliation
    expect(inn1.isComplete).toBe(true);
    expect(inn1.endReason).toBe('overs_complete');
    expect(inn1.overs).toBe('20.0');
    expect(inn1.wickets).toBe(3);
    expect(inn1.bowlers[1]?.maidens).toBe(1); // B8 bowled over 2 maiden
    expect(inn1.batters.reduce((sum, b) => sum + b.runs, 0) + inn1.extras.total).toBe(inn1.runs);
    expect(inn1.bowlers.reduce((sum, b) => sum + b.legalBalls, 0)).toBe(inn1.legalBalls);
    expect(inn1.bowlers.reduce((sum, b) => sum + b.wickets, 0)).toBe(2); // 1 run out excluded
    expect(inn1.didNotBat).toEqual(['A6', 'A7', 'A8', 'A9', 'A10', 'A11']);

    // Innings 2 chase reconciliation
    expect(inn2.target).toBe(inn1.runs + 1);
    expect(inn2.isComplete).toBe(true);
    expect(inn2.endReason).toBe('target_reached');
    expect(inn2.requiredRuns).toBe(0);
    expect(inn2.requiredRunRate).toBe(0);
    expect(inn2.batters.reduce((sum, b) => sum + b.runs, 0) + inn2.extras.total).toBe(inn2.runs);
    expect(inn2.bowlers.reduce((sum, b) => sum + b.legalBalls, 0)).toBe(inn2.legalBalls);
    expect(scorecard.result).toEqual({
      winner: 'Bengaluru Bolts',
      summary: 'Bengaluru Bolts won by 9 wickets',
    });
  });

  it('computes won-by-runs and tied match results', () => {
    const firstInnings: ScorecardBall[] = [];
    for (let i = 1; i <= 6; i += 1) {
      firstInnings.push(makeBall(i, 1, i, { runsBat: 2 })); // 12 runs in 1-over match
    }

    const tiedBalls: ScorecardBall[] = [...firstInnings];
    for (let i = 1; i <= 6; i += 1) {
      tiedBalls.push(
        makeBall(6 + i, 1, i, {
          innings: 2,
          battingTeam: 'Bengaluru Bolts',
          bowlingTeam: 'Mumbai Mariners',
          batter: 'B1',
          nonStriker: 'B2',
          bowler: 'A7',
          runsBat: 2,
        }),
      );
    }
    expect(computeMatchScorecard(TEST_ROSTER, tiedBalls, { maxOvers: 1 }).result).toEqual({
      winner: null,
      summary: 'Match tied',
    });

    const lossBalls: ScorecardBall[] = [...firstInnings];
    for (let i = 1; i <= 6; i += 1) {
      lossBalls.push(
        makeBall(6 + i, 1, i, {
          innings: 2,
          battingTeam: 'Bengaluru Bolts',
          bowlingTeam: 'Mumbai Mariners',
          batter: 'B1',
          nonStriker: 'B2',
          bowler: 'A7',
          runsBat: i === 6 ? 1 : 0, // 1 run -> loses by 11 runs
        }),
      );
    }
    const lost = computeMatchScorecard(TEST_ROSTER, lossBalls, { maxOvers: 1 });
    expect(lost.result).toEqual({
      winner: 'Mumbai Mariners',
      summary: 'Mumbai Mariners won by 11 runs',
    });
    expect(lost.innings[1]?.requiredRuns).toBe(12);
    expect(lost.innings[1]?.requiredRunRate).toBeNull();
  });
});

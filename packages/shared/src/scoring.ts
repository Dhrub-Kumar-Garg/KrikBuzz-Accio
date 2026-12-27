import {
  PREDICTION_BUCKET_ORDER,
  type ExtraType,
  type Innings,
  type MatchRoster,
  type PredictionBucket,
  type Scoreboard,
  type TeamRoster,
} from './contracts.js';

export interface ScoringDelivery {
  innings: Innings;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType;
  isWicket: boolean;
}

/** Wides and no-balls do not increment the legal delivery count. */
export function isLegalExtra(extraType: ExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

/** Formats legal balls as standard cricket overs notation (e.g. 7 legal balls -> "1.1"). */
export function computeOvers(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new RangeError('legalBalls must be a non-negative integer');
  }
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInCurrentOver = legalBalls % 6;
  return `${String(completedOvers)}.${String(ballsInCurrentOver)}`;
}

/** Computes run rate rounded to 2 decimal places; returns 0 before the first legal ball. */
export function computeRunRate(runs: number, legalBalls: number): number {
  if (runs < 0 || !Number.isFinite(runs)) {
    throw new RangeError('runs must be a non-negative finite number');
  }
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new RangeError('legalBalls must be a non-negative integer');
  }
  if (legalBalls === 0) {
    return 0;
  }
  const rate = runs / (legalBalls / 6);
  return round2(rate);
}

/** Maps total runs conceded in an over to its BRIEF.md prediction bucket. */
export function classifyOverBucket(overRuns: number): PredictionBucket {
  if (!Number.isInteger(overRuns) || overRuns < 0) {
    throw new RangeError('overRuns must be a non-negative integer');
  }
  if (overRuns <= 5) {
    return '0-5';
  }
  if (overRuns <= 10) {
    return '6-10';
  }
  return '11+';
}

/**
 * BRIEF.md M4 scoring:
 * - 10 points for the exact bucket
 * - 3 points for the adjacent bucket
 * - 0 points otherwise
 */
export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): 0 | 3 | 10 {
  const predictedIndex = PREDICTION_BUCKET_ORDER.indexOf(predicted);
  const actualIndex = PREDICTION_BUCKET_ORDER.indexOf(actual);
  const distance = Math.abs(predictedIndex - actualIndex);
  if (distance === 0) {
    return 10;
  }
  if (distance === 1) {
    return 3;
  }
  return 0;
}

/** Computes an authoritative scoreboard snapshot for the given innings deliveries. */
export function computeScoreboard(
  deliveries: readonly ScoringDelivery[],
  innings: Innings,
  target: number | null = null,
): Scoreboard {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const delivery of deliveries) {
    if (delivery.innings !== innings) {
      continue;
    }
    runs += delivery.runsOffBat + delivery.extras;
    if (delivery.isWicket) {
      wickets += 1;
    }
    if (isLegalExtra(delivery.extraType)) {
      legalBalls += 1;
    }
  }

  return {
    innings,
    runs,
    wickets: Math.min(wickets, 10),
    legalBalls,
    overs: computeOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    target,
  };
}

// ---------------------------------------------------------------------------
// Full T20 scorecard engine (pure function from roster + ordered cycle balls)
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_OVERS = 20;
export const DEFAULT_MAX_BOWLER_OVERS = 4;

export type ScorecardExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export type ScorecardWicketType =
  'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped' | 'hit_wicket';

/** MCC Laws: dismissals permitted on wide deliveries. */
export const ALLOWED_WIDE_DISMISSALS: ReadonlySet<ScorecardWicketType> = new Set([
  'stumped',
  'run_out',
  'hit_wicket',
]);

/** MCC Laws: dismissals permitted on no-ball deliveries. */
export const ALLOWED_NOBALL_DISMISSALS: ReadonlySet<ScorecardWicketType> = new Set(['run_out']);

/** Dismissals permitted on bye / leg-bye deliveries. */
export const ALLOWED_BYE_DISMISSALS: ReadonlySet<ScorecardWicketType> = new Set(['run_out']);

/** Dismissals that count toward the bowler's wicket tally (run_out excluded). */
export const BOWLER_CREDITED_DISMISSALS: ReadonlySet<ScorecardWicketType> = new Set([
  'bowled',
  'caught',
  'lbw',
  'stumped',
  'hit_wicket',
]);

export interface ScorecardBall {
  seq: number;
  innings: Innings;
  over: number;
  ball: number;
  isLegal: boolean;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ScorecardExtraType;
  wicketType: ScorecardWicketType | null;
  playerOut: string | null;
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: ScorecardWicketType | null;
  dismissedBy: string | null;
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
}

export interface ExtrasBreakdown {
  wides: number;
  noballs: number;
  byes: number;
  legbyes: number;
  total: number;
}

export interface FallOfWicket {
  wicketNumber: number;
  runs: number;
  overs: string;
  batter: string;
  wicketType: ScorecardWicketType;
  bowler: string;
  seq: number;
}

export type InningsEndReason = 'all_out' | 'overs_complete' | 'target_reached' | null;

export interface InningsScorecard {
  innings: Innings;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  requiredRuns: number | null;
  requiredRunRate: number | null;
  isComplete: boolean;
  endReason: InningsEndReason;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  extras: ExtrasBreakdown;
  fallOfWickets: FallOfWicket[];
  didNotBat: string[];
  thisOver: string[];
  currentStriker: string | null;
  currentNonStriker: string | null;
  currentBowler: string | null;
}

export interface MatchResult {
  winner: string | null;
  summary: string;
}

export interface MatchScorecard {
  scoreboard: Scoreboard;
  innings: InningsScorecard[];
  result: MatchResult | null;
}

export interface ScorecardOptions {
  maxOvers?: number;
  maxBowlerOvers?: number;
}

interface MutableBatter {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: ScorecardWicketType | null;
  dismissedBy: string | null;
}

interface MutableBowler {
  name: string;
  legalBalls: number;
  maidens: number;
  runs: number;
  wickets: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isLegalScorecardExtra(extraType: ScorecardExtraType): boolean {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function computeStrikeRate(runs: number, ballsFaced: number): number {
  if (ballsFaced === 0) {
    return 0;
  }
  return round2((runs / ballsFaced) * 100);
}

export function computeEconomy(runsConceded: number, legalBalls: number): number {
  if (legalBalls === 0) {
    return 0;
  }
  return round2(runsConceded / (legalBalls / 6));
}

export function isWicketAllowed(
  extraType: ScorecardExtraType,
  wicketType: ScorecardWicketType,
): boolean {
  if (extraType === 'wide') {
    return ALLOWED_WIDE_DISMISSALS.has(wicketType);
  }
  if (extraType === 'noball') {
    return ALLOWED_NOBALL_DISMISSALS.has(wicketType);
  }
  if (extraType === 'bye' || extraType === 'legbye') {
    return ALLOWED_BYE_DISMISSALS.has(wicketType);
  }
  return true;
}

export function isBowlerWicket(wicketType: ScorecardWicketType): boolean {
  return BOWLER_CREDITED_DISMISSALS.has(wicketType);
}

/** Returns runs actually run between the wickets / off the bat (excluding wide/no-ball penalty). */
export function getRunsActuallyRun(
  ball: Pick<ScorecardBall, 'extraType' | 'runsBat' | 'extras'>,
): number {
  if (ball.extraType === 'wide') {
    return ball.extras - 1;
  }
  if (ball.extraType === 'noball') {
    return ball.runsBat + (ball.extras - 1);
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return ball.extras;
  }
  return ball.runsBat;
}

export function formatBallSymbol(
  ball: Pick<ScorecardBall, 'extraType' | 'runsBat' | 'extras' | 'wicketType'>,
): string {
  const wicketSuffix = ball.wicketType !== null ? 'W' : '';
  if (ball.extraType === 'wide') {
    const extraRun = ball.extras - 1;
    const base = extraRun > 0 ? `Wd+${String(extraRun)}` : 'Wd';
    return wicketSuffix ? `${base}+${wicketSuffix}` : base;
  }
  if (ball.extraType === 'noball') {
    const totalOffNb = ball.runsBat + (ball.extras - 1);
    const base = totalOffNb > 0 ? `Nb+${String(totalOffNb)}` : 'Nb';
    return wicketSuffix ? `${base}+${wicketSuffix}` : base;
  }
  if (ball.extraType === 'bye') {
    const base = `${String(ball.extras)}b`;
    return wicketSuffix ? `${base}+${wicketSuffix}` : base;
  }
  if (ball.extraType === 'legbye') {
    const base = `${String(ball.extras)}lb`;
    return wicketSuffix ? `${base}+${wicketSuffix}` : base;
  }
  if (wicketSuffix) {
    return ball.runsBat > 0 ? `${String(ball.runsBat)}+${wicketSuffix}` : wicketSuffix;
  }
  return String(ball.runsBat);
}

function getTeamRoster(roster: MatchRoster, teamName: string): TeamRoster | null {
  if (roster.teamA.name === teamName) {
    return roster.teamA;
  }
  if (roster.teamB.name === teamName) {
    return roster.teamB;
  }
  return null;
}

function validateDelivery(ball: ScorecardBall, maxOvers: number): void {
  if (!Number.isInteger(ball.runsBat) || ball.runsBat < 0 || ball.runsBat > 6) {
    throw new RangeError(`Invalid runsBat (${String(ball.runsBat)}) at seq ${String(ball.seq)}`);
  }
  if (!Number.isInteger(ball.extras) || ball.extras < 0) {
    throw new RangeError(`Invalid extras (${String(ball.extras)}) at seq ${String(ball.seq)}`);
  }
  if (!Number.isInteger(ball.over) || ball.over < 1 || ball.over > maxOvers) {
    throw new RangeError(`Invalid over (${String(ball.over)}) at seq ${String(ball.seq)}`);
  }

  const expectedLegal = isLegalScorecardExtra(ball.extraType);
  if (ball.isLegal !== expectedLegal) {
    throw new RangeError(
      `isLegal (${String(ball.isLegal)}) does not match extraType (${String(ball.extraType)}) at seq ${String(ball.seq)}`,
    );
  }

  if (ball.extraType === 'wide') {
    if (ball.runsBat !== 0 || ball.extras < 1) {
      throw new RangeError(
        `Wide delivery must have runsBat=0 and extras>=1 at seq ${String(ball.seq)}`,
      );
    }
  } else if (ball.extraType === 'noball') {
    if (ball.extras < 1) {
      throw new RangeError(`No-ball delivery must have extras>=1 at seq ${String(ball.seq)}`);
    }
  } else if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    if (ball.runsBat !== 0 || ball.extras < 1) {
      throw new RangeError(
        `${ball.extraType} delivery must have runsBat=0 and extras>=1 at seq ${String(ball.seq)}`,
      );
    }
  } else if (ball.extras !== 0) {
    throw new RangeError(`Normal delivery must have extras=0 at seq ${String(ball.seq)}`);
  }

  if (ball.wicketType !== null) {
    if (!ball.playerOut || ball.playerOut.trim().length === 0) {
      throw new RangeError(`Wicket delivery requires playerOut at seq ${String(ball.seq)}`);
    }
    if (!isWicketAllowed(ball.extraType, ball.wicketType)) {
      throw new RangeError(
        `Dismissal "${ball.wicketType}" is not allowed off "${String(ball.extraType)}" at seq ${String(ball.seq)}`,
      );
    }
  } else if (ball.playerOut !== null) {
    throw new RangeError(
      `playerOut must be null when wicketType is null at seq ${String(ball.seq)}`,
    );
  }
}

function scoreInnings(
  innings: Innings,
  battingTeam: string,
  bowlingTeam: string,
  battingRoster: TeamRoster,
  balls: readonly ScorecardBall[],
  target: number | null,
  maxOvers: number,
  maxBowlerOvers: number,
): InningsScorecard {
  const maxLegalBalls = maxOvers * 6;
  const maxBowlerLegalBalls = maxBowlerOvers * 6;

  const batterMap = new Map<string, MutableBatter>();
  const batterOrder: string[] = [];
  const bowlerMap = new Map<string, MutableBowler>();
  const bowlerOrder: string[] = [];

  const ensureBatter = (name: string): MutableBatter => {
    let line = batterMap.get(name);
    if (!line) {
      line = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
        dismissedBy: null,
      };
      batterMap.set(name, line);
      batterOrder.push(name);
    }
    return line;
  };

  const ensureBowler = (name: string): MutableBowler => {
    let line = bowlerMap.get(name);
    if (!line) {
      line = {
        name,
        legalBalls: 0,
        maidens: 0,
        runs: 0,
        wickets: 0,
      };
      bowlerMap.set(name, line);
      bowlerOrder.push(name);
    }
    return line;
  };

  const extras: ExtrasBreakdown = {
    wides: 0,
    noballs: 0,
    byes: 0,
    legbyes: 0,
    total: 0,
  };
  const fallOfWickets: FallOfWicket[] = [];

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let isComplete = false;
  let endReason: InningsEndReason = null;

  let currentOverNumber = 0;
  let legalBallsInOver = 0;
  let bowlerRunsInOver = 0;
  let previousOverBowler: string | null = null;
  let activeOverBowler: string | null = null;
  let thisOver: string[] = [];

  let currentStriker: string | null = null;
  let currentNonStriker: string | null = null;
  let currentBowler: string | null = null;

  for (const ball of balls) {
    if (isComplete) {
      throw new RangeError(
        `Innings ${String(innings)} already ended (${String(endReason)}) before seq ${String(ball.seq)}`,
      );
    }

    if (ball.battingTeam !== battingTeam || ball.bowlingTeam !== bowlingTeam) {
      throw new RangeError(
        `Teams changed mid-innings at seq ${String(ball.seq)} (${ball.battingTeam} vs ${ball.bowlingTeam})`,
      );
    }

    validateDelivery(ball, maxOvers);

    const expectedOverNumber = Math.floor(legalBalls / 6) + 1;
    if (ball.over !== expectedOverNumber) {
      throw new RangeError(
        `Expected over ${String(expectedOverNumber)} but received over ${String(ball.over)} at seq ${String(ball.seq)}`,
      );
    }

    if (ball.over !== currentOverNumber) {
      currentOverNumber = ball.over;
      legalBallsInOver = 0;
      bowlerRunsInOver = 0;
      thisOver = [];
      activeOverBowler = ball.bowler;

      if (previousOverBowler !== null && ball.bowler === previousOverBowler) {
        throw new RangeError(
          `Bowler "${ball.bowler}" cannot bowl consecutive overs (over ${String(ball.over)})`,
        );
      }
    } else if (activeOverBowler !== null && ball.bowler !== activeOverBowler) {
      throw new RangeError(
        `Expected bowler "${activeOverBowler}" to finish over ${String(ball.over)} at seq ${String(ball.seq)}`,
      );
    }

    const batterLine = ensureBatter(ball.batter);
    ensureBatter(ball.nonStriker);
    const bowlerLine = ensureBowler(ball.bowler);

    if (ball.isLegal && bowlerLine.legalBalls >= maxBowlerLegalBalls) {
      throw new RangeError(
        `Bowler "${ball.bowler}" cannot bowl more than ${String(maxBowlerOvers)} overs`,
      );
    }

    if (ball.extraType === 'wide') {
      extras.wides += ball.extras;
      extras.total += ball.extras;
      bowlerLine.runs += ball.extras;
      bowlerRunsInOver += ball.extras;
      runs += ball.extras;
    } else if (ball.extraType === 'noball') {
      // No-ball: batter faces the ball and keeps bat runs; 1-run penalty goes to bowler.
      // Any additional bye/leg-bye runs off the no-ball remain team extras only.
      batterLine.balls += 1;
      batterLine.runs += ball.runsBat;
      if (ball.runsBat === 4) {
        batterLine.fours += 1;
      } else if (ball.runsBat === 6) {
        batterLine.sixes += 1;
      }
      extras.noballs += ball.extras;
      extras.total += ball.extras;
      const bowlerCharged = ball.runsBat + 1;
      bowlerLine.runs += bowlerCharged;
      bowlerRunsInOver += bowlerCharged;
      runs += ball.runsBat + ball.extras;
    } else if (ball.extraType === 'bye') {
      batterLine.balls += 1;
      extras.byes += ball.extras;
      extras.total += ball.extras;
      runs += ball.extras;
    } else if (ball.extraType === 'legbye') {
      batterLine.balls += 1;
      extras.legbyes += ball.extras;
      extras.total += ball.extras;
      runs += ball.extras;
    } else {
      batterLine.balls += 1;
      batterLine.runs += ball.runsBat;
      if (ball.runsBat === 4) {
        batterLine.fours += 1;
      } else if (ball.runsBat === 6) {
        batterLine.sixes += 1;
      }
      bowlerLine.runs += ball.runsBat;
      bowlerRunsInOver += ball.runsBat;
      runs += ball.runsBat;
    }

    if (ball.isLegal) {
      legalBalls += 1;
      legalBallsInOver += 1;
      bowlerLine.legalBalls += 1;
    }

    thisOver.push(formatBallSymbol(ball));

    let strikerAfter = ball.batter;
    let nonStrikerAfter = ball.nonStriker;
    const runsRun = getRunsActuallyRun(ball);
    if (runsRun % 2 === 1) {
      strikerAfter = ball.nonStriker;
      nonStrikerAfter = ball.batter;
    }

    if (ball.wicketType !== null && ball.playerOut !== null) {
      wickets += 1;
      const outLine = ensureBatter(ball.playerOut);
      outLine.out = true;
      outLine.dismissal = ball.wicketType;
      outLine.dismissedBy = isBowlerWicket(ball.wicketType) ? ball.bowler : null;

      if (isBowlerWicket(ball.wicketType)) {
        bowlerLine.wickets += 1;
      }

      fallOfWickets.push({
        wicketNumber: wickets,
        runs,
        overs: computeOvers(legalBalls),
        batter: ball.playerOut,
        wicketType: ball.wicketType,
        bowler: ball.bowler,
        seq: ball.seq,
      });

      if (strikerAfter === ball.playerOut) {
        strikerAfter = '';
      } else if (nonStrikerAfter === ball.playerOut) {
        nonStrikerAfter = '';
      }
    }

    if (legalBallsInOver === 6) {
      if (bowlerRunsInOver === 0) {
        bowlerLine.maidens += 1;
      }
      previousOverBowler = ball.bowler;
      activeOverBowler = null;
      const swap = strikerAfter;
      strikerAfter = nonStrikerAfter;
      nonStrikerAfter = swap;
    }

    currentStriker = strikerAfter || null;
    currentNonStriker = nonStrikerAfter || null;
    currentBowler = ball.bowler;

    if (target !== null && runs >= target) {
      isComplete = true;
      endReason = 'target_reached';
    } else if (wickets >= 10) {
      isComplete = true;
      endReason = 'all_out';
    } else if (legalBalls >= maxLegalBalls) {
      isComplete = true;
      endReason = 'overs_complete';
    }
  }

  const batters: BatterLine[] = batterOrder.map((name) => {
    const line = batterMap.get(name);
    if (!line) {
      throw new Error(`Missing batter stats for "${name}"`);
    }
    return {
      name: line.name,
      runs: line.runs,
      balls: line.balls,
      fours: line.fours,
      sixes: line.sixes,
      strikeRate: computeStrikeRate(line.runs, line.balls),
      out: line.out,
      dismissal: line.dismissal,
      dismissedBy: line.dismissedBy,
    };
  });

  const bowlers: BowlerLine[] = bowlerOrder.map((name) => {
    const line = bowlerMap.get(name);
    if (!line) {
      throw new Error(`Missing bowler stats for "${name}"`);
    }
    return {
      name: line.name,
      legalBalls: line.legalBalls,
      overs: computeOvers(line.legalBalls),
      maidens: line.maidens,
      runs: line.runs,
      wickets: line.wickets,
      economy: computeEconomy(line.runs, line.legalBalls),
    };
  });

  const didNotBat = battingRoster.players
    .map((player) => player.name)
    .filter((name) => !batterMap.has(name));

  let requiredRuns: number | null = null;
  let requiredRunRate: number | null = null;
  if (target !== null) {
    requiredRuns = Math.max(0, target - runs);
    const ballsRemaining = maxLegalBalls - legalBalls;
    if (requiredRuns === 0) {
      requiredRunRate = 0;
    } else if (!isComplete && ballsRemaining > 0) {
      requiredRunRate = round2(requiredRuns / (ballsRemaining / 6));
    }
  }

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: computeOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    target,
    requiredRuns,
    requiredRunRate,
    isComplete,
    endReason,
    batters,
    bowlers,
    extras,
    fallOfWickets,
    didNotBat,
    thisOver,
    currentStriker: isComplete ? null : currentStriker,
    currentNonStriker: isComplete ? null : currentNonStriker,
    currentBowler: isComplete ? null : currentBowler,
  };
}

/**
 * Pure T20 match scorecard calculator.
 * Converts the match roster plus one cycle's ordered deliveries into scoreboard and full scorecard.
 */
export function computeMatchScorecard(
  roster: MatchRoster,
  balls: readonly ScorecardBall[],
  options: ScorecardOptions = {},
): MatchScorecard {
  const maxOvers = options.maxOvers ?? DEFAULT_MAX_OVERS;
  const maxBowlerOvers = options.maxBowlerOvers ?? DEFAULT_MAX_BOWLER_OVERS;

  if (!Number.isInteger(maxOvers) || maxOvers <= 0) {
    throw new RangeError('maxOvers must be a positive integer');
  }
  if (!Number.isInteger(maxBowlerOvers) || maxBowlerOvers <= 0) {
    throw new RangeError('maxBowlerOvers must be a positive integer');
  }

  let lastSeq = -Infinity;
  let seenInnings2 = false;
  const innings1Balls: ScorecardBall[] = [];
  const innings2Balls: ScorecardBall[] = [];

  for (const ball of balls) {
    if (ball.seq <= lastSeq) {
      throw new RangeError(
        `Balls must be strictly ordered by ascending seq (saw ${String(ball.seq)} after ${String(lastSeq)})`,
      );
    }
    lastSeq = ball.seq;

    if (ball.innings === 1) {
      if (seenInnings2) {
        throw new RangeError(`Innings 1 ball cannot follow innings 2 at seq ${String(ball.seq)}`);
      }
      innings1Balls.push(ball);
    } else {
      seenInnings2 = true;
      innings2Balls.push(ball);
    }
  }

  const firstBall1 = innings1Balls[0];
  const innings1BattingTeam = firstBall1?.battingTeam ?? roster.teamA.name;
  const innings1BowlingTeam = firstBall1?.bowlingTeam ?? roster.teamB.name;
  const innings1BattingRoster = getTeamRoster(roster, innings1BattingTeam) ?? roster.teamA;

  const innings1 = scoreInnings(
    1,
    innings1BattingTeam,
    innings1BowlingTeam,
    innings1BattingRoster,
    innings1Balls,
    null,
    maxOvers,
    maxBowlerOvers,
  );

  const inningsList: InningsScorecard[] = [innings1];
  let result: MatchResult | null = null;

  if (innings2Balls.length > 0) {
    if (!innings1.isComplete) {
      throw new RangeError('Cannot score innings 2 before innings 1 has ended');
    }

    const firstBall2 = innings2Balls[0];
    const innings2BattingTeam = firstBall2?.battingTeam ?? innings1BowlingTeam;
    const innings2BowlingTeam = firstBall2?.bowlingTeam ?? innings1BattingTeam;
    const innings2BattingRoster = getTeamRoster(roster, innings2BattingTeam) ?? roster.teamB;
    const target = innings1.runs + 1;

    const innings2 = scoreInnings(
      2,
      innings2BattingTeam,
      innings2BowlingTeam,
      innings2BattingRoster,
      innings2Balls,
      target,
      maxOvers,
      maxBowlerOvers,
    );
    inningsList.push(innings2);

    if (innings2.isComplete) {
      if (innings2.runs >= target) {
        const wicketsLeft = 10 - innings2.wickets;
        result = {
          winner: innings2.battingTeam,
          summary: `${innings2.battingTeam} won by ${String(wicketsLeft)} wicket${wicketsLeft === 1 ? '' : 's'}`,
        };
      } else if (innings2.runs === innings1.runs) {
        result = {
          winner: null,
          summary: 'Match tied',
        };
      } else {
        const runMargin = innings1.runs - innings2.runs;
        result = {
          winner: innings1.battingTeam,
          summary: `${innings1.battingTeam} won by ${String(runMargin)} run${runMargin === 1 ? '' : 's'}`,
        };
      }
    }
  }

  const active = inningsList[inningsList.length - 1] ?? innings1;

  return {
    scoreboard: {
      innings: active.innings,
      runs: active.runs,
      wickets: active.wickets,
      legalBalls: active.legalBalls,
      overs: active.overs,
      runRate: active.runRate,
      target: active.target,
    },
    innings: inningsList,
    result,
  };
}

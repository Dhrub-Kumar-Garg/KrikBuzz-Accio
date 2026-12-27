import {
  computeMatchScorecard,
  type Ball,
  type Innings,
  type MatchRoster,
  type MatchScorecard,
  type ScorecardBall,
} from '@krikbuzz/shared';

export interface RewindJumpTarget {
  index: number;
  seq: number;
  innings: Innings;
  over: number;
  ballInOver: number;
  label: string;
}

export interface RewindComputation {
  ballsUpToPoint: Ball[];
  activeBall: Ball;
  activeIndex: number;
  scorecard: MatchScorecard;
  newBallsCount: number;
}

function resolveDefaultInningsTeams(
  innings: Innings,
  roster: MatchRoster,
  existingScorecard: MatchScorecard | null,
): { battingTeam: string; bowlingTeam: string } {
  const fromScorecard = existingScorecard?.innings.find((item) => item.innings === innings);
  if (fromScorecard) {
    return {
      battingTeam: fromScorecard.battingTeam,
      bowlingTeam: fromScorecard.bowlingTeam,
    };
  }
  if (innings === 1) {
    return {
      battingTeam: roster.teamA.name,
      bowlingTeam: roster.teamB.name,
    };
  }
  const inn1 = existingScorecard?.innings.find((item) => item.innings === 1);
  if (inn1) {
    return {
      battingTeam: inn1.bowlingTeam,
      bowlingTeam: inn1.battingTeam,
    };
  }
  return {
    battingTeam: roster.teamB.name,
    bowlingTeam: roster.teamA.name,
  };
}

/**
 * Converts client `Ball` records into `ScorecardBall[]` for `computeMatchScorecard()`.
 * Uses exact `battingTeam`, `bowlingTeam`, and `nonStriker` fields whenever supplied by the API,
 * falling back cleanly if an older cached ball lacks them.
 */
export function ballsToScorecardBalls(
  balls: readonly Ball[],
  roster: MatchRoster,
  existingScorecard: MatchScorecard | null = null,
): ScorecardBall[] {
  return balls.map((ball) => {
    const defaults = resolveDefaultInningsTeams(ball.innings, roster, existingScorecard);
    return {
      seq: ball.seq,
      innings: ball.innings,
      over: ball.over,
      ball: ball.ballInOver,
      isLegal: ball.legalBall,
      battingTeam: ball.battingTeam ?? defaults.battingTeam,
      bowlingTeam: ball.bowlingTeam ?? defaults.bowlingTeam,
      batter: ball.batter,
      nonStriker: ball.nonStriker ?? ball.batter,
      bowler: ball.bowler,
      runsBat: ball.runsOffBat,
      extras: ball.extras,
      extraType: ball.extraType === 'none' ? null : ball.extraType,
      wicketType: ball.wicketType,
      playerOut: ball.dismissedBatter,
    };
  });
}

/**
 * Recomputes scoreboard and full scorecard strictly up to `rewindSeq` via the shared scoring function.
 */
export function computeRewindState(
  liveBalls: readonly Ball[],
  roster: MatchRoster,
  maxOvers: number,
  rewindSeq: number,
  existingScorecard: MatchScorecard | null = null,
): RewindComputation | null {
  if (liveBalls.length === 0) {
    return null;
  }

  let activeIndex = -1;
  for (let i = 0; i < liveBalls.length; i += 1) {
    const ball = liveBalls[i];
    if (ball && ball.seq <= rewindSeq) {
      activeIndex = i;
    } else {
      break;
    }
  }
  if (activeIndex < 0) {
    activeIndex = 0;
  }

  const ballsUpToPoint = liveBalls.slice(0, activeIndex + 1);
  const activeBall = ballsUpToPoint[ballsUpToPoint.length - 1];
  if (!activeBall) {
    return null;
  }

  const scorecardBalls = ballsToScorecardBalls(ballsUpToPoint, roster, existingScorecard);
  const scorecard = computeMatchScorecard(roster, scorecardBalls, { maxOvers });

  return {
    ballsUpToPoint,
    activeBall,
    activeIndex,
    scorecard,
    newBallsCount: Math.max(0, liveBalls.length - ballsUpToPoint.length),
  };
}

/** Builds ordered jump-to-wicket and jump-to-over targets across the current cycle. */
export function computeRewindJumpTargets(balls: readonly Ball[]): {
  wickets: RewindJumpTarget[];
  overs: RewindJumpTarget[];
} {
  const wickets: RewindJumpTarget[] = [];
  const overIndexByKey = new Map<string, RewindJumpTarget>();

  for (let i = 0; i < balls.length; i += 1) {
    const ball = balls[i];
    if (!ball) continue;

    if (ball.isWicket) {
      const who = ball.dismissedBatter ?? ball.batter;
      wickets.push({
        index: i,
        seq: ball.seq,
        innings: ball.innings,
        over: ball.over,
        ballInOver: ball.ballInOver,
        label: `I${String(ball.innings)} ${formatRewindBallNumber(ball)} · ${who}`,
      });
    }

    const overKey = `${String(ball.innings)}:${String(ball.over)}`;
    // Point each over shortcut at the latest delivery currently recorded in that over.
    overIndexByKey.set(overKey, {
      index: i,
      seq: ball.seq,
      innings: ball.innings,
      over: ball.over,
      ballInOver: ball.ballInOver,
      label: `Inn ${String(ball.innings)} · Over ${String(ball.over)} (${String(ball.scoreboard.runs)}/${String(ball.scoreboard.wickets)})`,
    });
  }

  return {
    wickets,
    overs: [...overIndexByKey.values()],
  };
}

export function formatRewindBallNumber(ball: Pick<Ball, 'over' | 'ballInOver'>): string {
  const overPrefix = Math.max(0, ball.over - 1);
  return `${String(overPrefix)}.${String(ball.ballInOver)}`;
}

export function formatRewindPointLabel(ball: Ball): string {
  return `Inn ${String(ball.innings)} · ${formatRewindBallNumber(ball)} · #${String(ball.seq)}`;
}

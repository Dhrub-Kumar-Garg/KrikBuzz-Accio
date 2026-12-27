import {
  classifyOverBucket,
  type Ball,
  type BatterLine,
  type Innings,
  type PredictionBucket,
  type PublicUser,
} from '@krikbuzz/shared';

export function formatBallLabel(ball: Pick<Ball, 'over' | 'ballInOver'>): string {
  const completedOvers = Math.max(0, ball.over - 1);
  return `${String(completedOvers)}.${String(ball.ballInOver)}`;
}

export function formatBallOutcomeChip(
  ball: Pick<Ball, 'runsOffBat' | 'extras' | 'extraType' | 'isWicket'>,
): string {
  if (ball.isWicket) {
    return 'W';
  }
  switch (ball.extraType) {
    case 'wide':
      return ball.extras > 1 ? `${String(ball.extras)}WD` : 'WD';
    case 'noball': {
      const total = ball.runsOffBat + ball.extras;
      return total > 1 ? `${String(total)}NB` : 'NB';
    }
    case 'bye':
      return `${String(ball.extras)}B`;
    case 'legbye':
      return `${String(ball.extras)}LB`;
    case 'none':
      return String(ball.runsOffBat);
  }
}

export function formatBallOutcomeAriaLabel(ball: Ball): string {
  if (ball.isWicket) {
    const typeLabel = ball.wicketType ? ball.wicketType.replace('_', ' ') : 'wicket';
    return `Wicket: ${ball.dismissedBatter ?? ball.batter} ${typeLabel}`;
  }
  if (ball.extraType === 'wide') {
    return `Wide, ${String(ball.totalRuns)} extra run${ball.totalRuns === 1 ? '' : 's'}`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball, ${String(ball.totalRuns)} total run${ball.totalRuns === 1 ? '' : 's'}`;
  }
  if (ball.extraType === 'bye') {
    return `${String(ball.extras)} bye${ball.extras === 1 ? '' : 's'}`;
  }
  if (ball.extraType === 'legbye') {
    return `${String(ball.extras)} leg bye${ball.extras === 1 ? '' : 's'}`;
  }
  if (ball.runsOffBat === 0) return 'Dot ball';
  if (ball.runsOffBat === 4) return 'Four runs';
  if (ball.runsOffBat === 6) return 'Six runs';
  return `${String(ball.runsOffBat)} run${ball.runsOffBat === 1 ? '' : 's'}`;
}

export function formatChipAriaLabel(chip: string): string {
  const normalized = chip.trim().toUpperCase();
  if (normalized === 'W' || normalized.endsWith('W')) return 'Wicket';
  if (normalized === '0' || normalized === '•') return 'Dot ball';
  if (normalized === '4') return 'Four runs';
  if (normalized === '6') return 'Six runs';
  if (normalized.includes('WD')) return `Wide ${chip}`;
  if (normalized.includes('NB')) return `No ball ${chip}`;
  if (normalized.endsWith('LB')) return `Leg bye ${chip}`;
  if (normalized.endsWith('B')) return `Bye ${chip}`;
  return `${chip} run${chip === '1' ? '' : 's'}`;
}

export function formatBallSummaryLine(ball: Ball): string {
  const action = ball.isWicket
    ? `OUT! ${ball.dismissedBatter ?? ball.batter} (${ball.wicketType ? ball.wicketType.replace('_', ' ') : 'wicket'})`
    : ball.extraType === 'wide'
      ? `wide, ${String(ball.totalRuns)} run${ball.totalRuns === 1 ? '' : 's'}`
      : ball.extraType === 'noball'
        ? `no-ball, ${String(ball.totalRuns)} run${ball.totalRuns === 1 ? '' : 's'}`
        : ball.extraType === 'bye'
          ? `${String(ball.extras)} bye${ball.extras === 1 ? '' : 's'}`
          : ball.extraType === 'legbye'
            ? `${String(ball.extras)} leg bye${ball.extras === 1 ? '' : 's'}`
            : ball.runsOffBat === 0
              ? 'no run'
              : ball.runsOffBat === 4
                ? 'FOUR'
                : ball.runsOffBat === 6
                  ? 'SIX'
                  : `${String(ball.runsOffBat)} run${ball.runsOffBat === 1 ? '' : 's'}`;
  return `${ball.bowler} to ${ball.batter}, ${action}.`;
}

export interface OverEndSummary {
  key: string;
  innings: Innings;
  over: number;
  runsInOver: number;
  wicketsInOver: number;
  bucket: PredictionBucket;
  teamRuns: number;
  teamWickets: number;
  lastBallSeq: number;
}

export function computeEndOfOverSummaries(balls: readonly Ball[]): Map<number, OverEndSummary> {
  const byOver = new Map<string, Ball[]>();
  for (const ball of balls) {
    const key = `${String(ball.innings)}:${String(ball.over)}`;
    const group = byOver.get(key) ?? [];
    group.push(ball);
    byOver.set(key, group);
  }

  const endBySeq = new Map<number, OverEndSummary>();
  for (const [key, overBalls] of byOver.entries()) {
    const sorted = [...overBalls].sort((a, b) => a.seq - b.seq);
    const lastBall = sorted[sorted.length - 1];
    if (!lastBall || !lastBall.legalBall || lastBall.ballInOver !== 6) {
      continue;
    }
    let runsInOver = 0;
    let wicketsInOver = 0;
    for (const ball of sorted) {
      runsInOver += ball.totalRuns;
      if (ball.isWicket) {
        wicketsInOver += 1;
      }
    }
    endBySeq.set(lastBall.seq, {
      key,
      innings: lastBall.innings,
      over: lastBall.over,
      runsInOver,
      wicketsInOver,
      bucket: classifyOverBucket(runsInOver),
      teamRuns: lastBall.scoreboard.runs,
      teamWickets: lastBall.scoreboard.wickets,
      lastBallSeq: lastBall.seq,
    });
  }

  return endBySeq;
}

export interface OverMomentumPoint {
  key: string;
  innings: Innings;
  over: number;
  runs: number;
  wickets: number;
  cumulativeRuns: number;
  bucket: PredictionBucket;
}

export function computeOverMomentum(balls: readonly Ball[]): OverMomentumPoint[] {
  const grouped = new Map<
    string,
    { innings: Innings; over: number; runs: number; wickets: number }
  >();
  for (const ball of balls) {
    const key = `${String(ball.innings)}:${String(ball.over)}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.runs += ball.totalRuns;
      if (ball.isWicket) existing.wickets += 1;
    } else {
      grouped.set(key, {
        innings: ball.innings,
        over: ball.over,
        runs: ball.totalRuns,
        wickets: ball.isWicket ? 1 : 0,
      });
    }
  }

  const ordered = [...grouped.entries()]
    .map(([key, value]) => ({ key, ...value }))
    .sort((a, b) => (a.innings !== b.innings ? a.innings - b.innings : a.over - b.over));

  const cumulativeByInnings = new Map<Innings, number>();
  return ordered.map((item) => {
    const nextCum = (cumulativeByInnings.get(item.innings) ?? 0) + item.runs;
    cumulativeByInnings.set(item.innings, nextCum);
    return {
      ...item,
      cumulativeRuns: nextCum,
      bucket: classifyOverBucket(item.runs),
    };
  });
}

export function formatScorecardDismissal(batter: BatterLine): string {
  if (!batter.out || !batter.dismissal) {
    return 'not out';
  }
  const bowler = batter.dismissedBy ? ` ${batter.dismissedBy}` : '';
  switch (batter.dismissal) {
    case 'bowled':
      return `b${bowler}`;
    case 'caught':
      return `caught (b${bowler})`;
    case 'lbw':
      return `lbw b${bowler}`;
    case 'stumped':
      return `stumped (b${bowler})`;
    case 'run_out':
      return 'run out';
    case 'hit_wicket':
      return `hit wicket b${bowler}`;
  }
}

export function canBowlNextBall(user: PublicUser | null): boolean {
  return user?.role === 'admin';
}

export function computeCommentaryFeedView(
  balls: readonly Ball[],
  frozenMaxSeq: number | null,
): { visibleBallsNewestFirst: Ball[]; newBallsCount: number; maxSeq: number } {
  const maxSeq = balls.reduce((max, b) => Math.max(max, b.seq), 0);
  if (frozenMaxSeq === null) {
    return {
      visibleBallsNewestFirst: [...balls].sort((a, b) => b.seq - a.seq),
      newBallsCount: 0,
      maxSeq,
    };
  }
  const visible = balls.filter((b) => b.seq <= frozenMaxSeq).sort((a, b) => b.seq - a.seq);
  const newBallsCount = balls.filter((b) => b.seq > frozenMaxSeq).length;
  return {
    visibleBallsNewestFirst: visible,
    newBallsCount,
    maxSeq,
  };
}

export function formatRunRate(value: number): string {
  return value.toFixed(2);
}

export function formatTeamShortName(
  teamName: string,
  teamAName: string,
  teamAShort: string,
  teamBShort: string,
): string {
  return teamName === teamAName ? teamAShort : teamBShort;
}

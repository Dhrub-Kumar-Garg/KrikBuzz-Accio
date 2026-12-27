import type { Ball, MatchScorecard } from '@krikbuzz/shared';
import { formatBallLabel } from './matchFormat';

export const QUICK_WICKETS_MAX_GAP_BALLS = 6;
export const BIG_OVER_MIN_RUNS = 15;
export const PARTNERSHIP_STEP_RUNS = 50;

export type MatchNoteKind =
  'quick_wickets' | 'fifty' | 'hundred' | 'big_over' | 'partnership_50' | 'innings_result';

export interface MatchNote {
  id: string;
  kind: MatchNoteKind;
  innings: number;
  seq: number;
  headline: string;
  detail: string;
  ballSeqs: number[];
}

export interface GenerateMatchNotesInput {
  balls: readonly Ball[];
  scorecard?: MatchScorecard | null;
}

interface IndexedWicket {
  ball: Ball;
  legalBallIndex: number;
}

function getLatestCycleBalls(balls: readonly Ball[]): Ball[] {
  if (balls.length === 0) {
    return [];
  }
  const latestCycle = balls[balls.length - 1]?.cycle ?? null;
  if (latestCycle === null) {
    return [...balls];
  }
  return balls.filter((ball) => ball.cycle === latestCycle).sort((a, b) => a.seq - b.seq);
}

function groupByInnings(balls: readonly Ball[]): Map<number, Ball[]> {
  const map = new Map<number, Ball[]>();
  for (const ball of balls) {
    const existing = map.get(ball.innings);
    if (existing) {
      existing.push(ball);
    } else {
      map.set(ball.innings, [ball]);
    }
  }
  return map;
}

function formatNameList(names: readonly string[]): string {
  if (names.length === 0) return 'Unknown batter';
  if (names.length === 1) return names[0] ?? 'Unknown batter';
  if (names.length === 2) return `${names[0] ?? ''} and ${names[1] ?? ''}`;
  const head = names.slice(0, -1).join(', ');
  return `${head}, and ${names[names.length - 1] ?? ''}`;
}

function collectQuickWicketNotes(innings: number, inningsBalls: readonly Ball[]): MatchNote[] {
  const wickets: IndexedWicket[] = [];
  let legalBallIndex = 0;

  for (const ball of inningsBalls) {
    if (ball.legalBall) {
      legalBallIndex += 1;
    }
    if (ball.isWicket) {
      wickets.push({ ball, legalBallIndex });
    }
  }

  const notes: MatchNote[] = [];
  let cluster: IndexedWicket[] = [];

  const flushCluster = (): void => {
    if (cluster.length < 2) {
      cluster = [];
      return;
    }
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    if (!first || !last) {
      cluster = [];
      return;
    }
    const names = cluster.map((item) => item.ball.dismissedBatter ?? item.ball.batter);
    const spanBalls = Math.max(cluster.length, last.legalBallIndex - first.legalBallIndex + 1);
    const ballSeqs = cluster.map((item) => item.ball.seq);
    const headline =
      cluster.length === 2
        ? `2 wickets in quick succession: ${formatNameList(names)}`
        : `${String(cluster.length)} wickets in ${String(spanBalls)} balls`;

    const overRange =
      first.ball.over === last.ball.over && first.ball.ballInOver === last.ball.ballInOver
        ? formatBallLabel(first.ball)
        : `${formatBallLabel(first.ball)}–${formatBallLabel(last.ball)}`;

    notes.push({
      id: `quick-wickets-${String(innings)}-${String(first.ball.seq)}-${String(last.ball.seq)}`,
      kind: 'quick_wickets',
      innings,
      seq: last.ball.seq,
      headline,
      detail: `Inn ${String(innings)} · ${overRange} · ${formatNameList(names)} · ${String(last.ball.scoreboard.runs)}/${String(last.ball.scoreboard.wickets)}`,
      ballSeqs,
    });
    cluster = [];
  };

  for (const wicket of wickets) {
    const prev = cluster[cluster.length - 1];
    if (!prev || wicket.legalBallIndex - prev.legalBallIndex <= QUICK_WICKETS_MAX_GAP_BALLS) {
      cluster.push(wicket);
    } else {
      flushCluster();
      cluster = [wicket];
    }
  }
  flushCluster();

  return notes;
}

function collectBatterMilestoneNotes(innings: number, inningsBalls: readonly Ball[]): MatchNote[] {
  const statsByBatter = new Map<string, { runs: number; ballsFaced: number; seqs: number[] }>();
  const notes: MatchNote[] = [];

  for (const ball of inningsBalls) {
    const batter = ball.batter;
    let entry = statsByBatter.get(batter);
    if (!entry) {
      entry = { runs: 0, ballsFaced: 0, seqs: [] };
      statsByBatter.set(batter, entry);
    }

    const before = entry.runs;
    entry.runs += ball.runsOffBat;
    if (ball.extraType !== 'wide') {
      entry.ballsFaced += 1;
    }
    entry.seqs.push(ball.seq);

    if (before < 50 && entry.runs >= 50) {
      notes.push({
        id: `fifty-${String(innings)}-${String(ball.seq)}`,
        kind: 'fifty',
        innings,
        seq: ball.seq,
        headline: `${batter} reaches 50 (${String(entry.runs)} off ${String(entry.ballsFaced)}b)`,
        detail: `Inn ${String(innings)} · ${formatBallLabel(ball)} · Score ${String(ball.scoreboard.runs)}/${String(ball.scoreboard.wickets)}`,
        ballSeqs: [...entry.seqs],
      });
    }

    if (before < 100 && entry.runs >= 100) {
      notes.push({
        id: `hundred-${String(innings)}-${String(ball.seq)}`,
        kind: 'hundred',
        innings,
        seq: ball.seq,
        headline: `${batter} scores 100 (${String(entry.runs)} off ${String(entry.ballsFaced)}b)`,
        detail: `Inn ${String(innings)} · ${formatBallLabel(ball)} · Score ${String(ball.scoreboard.runs)}/${String(ball.scoreboard.wickets)}`,
        ballSeqs: [...entry.seqs],
      });
    }
  }

  return notes;
}

function collectBigOverNotes(innings: number, inningsBalls: readonly Ball[]): MatchNote[] {
  const byOver = new Map<number, Ball[]>();
  for (const ball of inningsBalls) {
    const existing = byOver.get(ball.over);
    if (existing) {
      existing.push(ball);
    } else {
      byOver.set(ball.over, [ball]);
    }
  }

  const notes: MatchNote[] = [];
  for (const [over, overBalls] of byOver.entries()) {
    let runs = 0;
    let fours = 0;
    let sixes = 0;
    let wickets = 0;
    const bowlers = new Set<string>();

    for (const ball of overBalls) {
      runs += ball.totalRuns;
      if (ball.runsOffBat === 4) fours += 1;
      if (ball.runsOffBat === 6) sixes += 1;
      if (ball.isWicket) wickets += 1;
      bowlers.add(ball.bowler);
    }

    if (runs < BIG_OVER_MIN_RUNS) {
      continue;
    }

    const lastBall = overBalls[overBalls.length - 1];
    if (!lastBall) continue;

    const bowlerList = Array.from(bowlers);
    const bowlerLabel = bowlerList.length === 1 ? ` off ${bowlerList[0] ?? ''}` : '';
    const detailParts = [`Inn ${String(innings)}`, `Over ${String(over)}`];
    if (fours > 0) detailParts.push(`${String(fours)}×4`);
    if (sixes > 0) detailParts.push(`${String(sixes)}×6`);
    if (wickets > 0) detailParts.push(`${String(wickets)} wkt${wickets === 1 ? '' : 's'}`);
    detailParts.push(`${String(lastBall.scoreboard.runs)}/${String(lastBall.scoreboard.wickets)}`);

    notes.push({
      id: `big-over-${String(innings)}-${String(over)}`,
      kind: 'big_over',
      innings,
      seq: lastBall.seq,
      headline: `Big over: ${String(runs)} runs in Over ${String(over)}${bowlerLabel}`,
      detail: detailParts.join(' · '),
      ballSeqs: overBalls.map((ball) => ball.seq),
    });
  }

  return notes;
}

function collectPartnershipNotes(innings: number, inningsBalls: readonly Ball[]): MatchNote[] {
  const notes: MatchNote[] = [];
  let standRuns = 0;
  let standLegalBalls = 0;
  let nextThreshold = PARTNERSHIP_STEP_RUNS;
  let standSeqs: number[] = [];
  let standBatters = new Set<string>();

  for (const ball of inningsBalls) {
    standBatters.add(ball.batter);
    if (ball.nonStriker) {
      standBatters.add(ball.nonStriker);
    }
    standRuns += ball.totalRuns;
    if (ball.legalBall) {
      standLegalBalls += 1;
    }
    standSeqs.push(ball.seq);

    while (standRuns >= nextThreshold) {
      const batters = Array.from(standBatters).slice(0, 2);
      const pairLabel =
        batters.length === 2
          ? `${batters[0] ?? ''} & ${batters[1] ?? ''}`
          : (batters[0] ?? ball.batter);

      notes.push({
        id: `partnership-${String(innings)}-${String(nextThreshold)}-${String(ball.seq)}`,
        kind: 'partnership_50',
        innings,
        seq: ball.seq,
        headline: `${String(nextThreshold)}-run partnership: ${pairLabel}`,
        detail: `Inn ${String(innings)} · ${String(standRuns)} runs off ${String(standLegalBalls)} legal ball${standLegalBalls === 1 ? '' : 's'} · ${formatBallLabel(ball)}`,
        ballSeqs: [...standSeqs],
      });
      nextThreshold += PARTNERSHIP_STEP_RUNS;
    }

    if (ball.isWicket) {
      standRuns = 0;
      standLegalBalls = 0;
      nextThreshold = PARTNERSHIP_STEP_RUNS;
      standSeqs = [];
      standBatters = new Set<string>();
    }
  }

  return notes;
}

function collectInningsResultNotes(
  byInnings: Map<number, Ball[]>,
  scorecard: MatchScorecard | null | undefined,
): MatchNote[] {
  if (!scorecard) {
    return [];
  }
  const notes: MatchNote[] = [];

  for (const innScore of scorecard.innings) {
    if (!innScore.isComplete) {
      continue;
    }
    const innBalls = byInnings.get(innScore.innings) ?? [];
    const lastBall = innBalls[innBalls.length - 1];
    if (!lastBall) {
      continue;
    }

    const isMatchFinal = innScore.innings === 2 && scorecard.result !== null;
    const headline = isMatchFinal
      ? `Match result: ${scorecard.result?.summary ?? ''}`
      : `Innings ${String(innScore.innings)} complete: ${innScore.battingTeam} ${String(innScore.runs)}/${String(innScore.wickets)} (${innScore.overs})`;
    const detail =
      innScore.innings === 1
        ? `Target ${String(innScore.runs + 1)} for ${innScore.bowlingTeam}`
        : `${innScore.battingTeam} ${String(innScore.runs)}/${String(innScore.wickets)} (${innScore.overs}) vs ${innScore.bowlingTeam}`;

    notes.push({
      id: `innings-result-${String(innScore.innings)}-${String(lastBall.seq)}`,
      kind: 'innings_result',
      innings: innScore.innings,
      seq: lastBall.seq,
      headline,
      detail,
      ballSeqs: [lastBall.seq],
    });
  }

  return notes;
}

/**
 * Generates grounded, template-based match headlines strictly from stored deliveries
 * (plus optional authoritative scorecard for innings results). No LLM calls.
 */
export function generateMatchNotes({
  balls,
  scorecard = null,
}: GenerateMatchNotesInput): MatchNote[] {
  const cycleBalls = getLatestCycleBalls(balls);
  if (cycleBalls.length === 0) {
    return [];
  }

  const byInnings = groupByInnings(cycleBalls);
  const notes: MatchNote[] = [];

  for (const [innings, inningsBalls] of byInnings.entries()) {
    notes.push(...collectQuickWicketNotes(innings, inningsBalls));
    notes.push(...collectBatterMilestoneNotes(innings, inningsBalls));
    notes.push(...collectBigOverNotes(innings, inningsBalls));
    notes.push(...collectPartnershipNotes(innings, inningsBalls));
  }

  notes.push(...collectInningsResultNotes(byInnings, scorecard));

  return notes.sort((a, b) => {
    if (b.seq !== a.seq) return b.seq - a.seq;
    return a.id.localeCompare(b.id);
  });
}

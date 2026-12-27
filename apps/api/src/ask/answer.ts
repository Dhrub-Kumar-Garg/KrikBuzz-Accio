import {
  computeMatchScorecard,
  formatBallSymbol,
  type AskIntent,
  type AskResponse,
  type Innings,
  type InningsScorecard,
  type MatchRoster,
  type ScorecardBall,
} from '@krikbuzz/shared';
import { matchRosterPlayer } from './intent.js';

export const MAX_ASK_EVIDENCE = 25;

function capEvidence(seqs: readonly number[]): { evidence: number[]; moreNote: string } {
  const uniqueSorted = [...new Set(seqs)].sort((a, b) => a - b);
  if (uniqueSorted.length <= MAX_ASK_EVIDENCE) {
    return { evidence: uniqueSorted, moreNote: '' };
  }
  return {
    evidence: uniqueSorted.slice(0, MAX_ASK_EVIDENCE),
    moreNote: ` (Showing first ${String(MAX_ASK_EVIDENCE)} of ${String(uniqueSorted.length)} supporting balls.)`,
  };
}

function formatList(items: readonly string[]): string {
  if (items.length <= 1) {
    return items[0] ?? '';
  }
  if (items.length === 2) {
    return `${items[0] ?? ''} and ${items[1] ?? ''}`;
  }
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1] ?? ''}`;
}

function selectInningsScorecard(
  inningsList: readonly InningsScorecard[],
  requested: Innings | null | undefined,
): InningsScorecard | null {
  if (requested === 1 || requested === 2) {
    return inningsList.find((entry) => entry.innings === requested) ?? null;
  }
  return inningsList[inningsList.length - 1] ?? null;
}

const REFUSAL_ANSWER =
  'I can only answer factual questions about the current match cycle (score, run rate, target, batters, bowlers, wickets, boundaries, extras, overs, or partnership). I cannot answer predictions, outside trivia, or unsupported requests.';

/**
 * Computes an exact, deterministic answer strictly from the current cycle's balls and roster.
 * Pure TypeScript templates write every word of the response — the LLM never writes answer text.
 */
export function buildAskAnswer(
  intent: AskIntent,
  roster: MatchRoster,
  cycleBalls: readonly ScorecardBall[],
  maxOvers: number,
): AskResponse {
  if (intent.intent === 'unsupported') {
    return { answer: REFUSAL_ANSWER, evidence: [] };
  }

  const scorecard = computeMatchScorecard(roster, cycleBalls, { maxOvers });
  const activeInnings = selectInningsScorecard(scorecard.innings, intent.innings);

  if (intent.intent === 'score') {
    if (cycleBalls.length === 0 || !activeInnings) {
      return { answer: 'No balls have been bowled yet in the current cycle.', evidence: [] };
    }
    const relevantSeqs = cycleBalls
      .filter((b) => b.innings === activeInnings.innings)
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(relevantSeqs);
    const targetText =
      activeInnings.target !== null ? `, target ${String(activeInnings.target)}` : '';
    return {
      answer: `${activeInnings.battingTeam} are ${String(activeInnings.runs)}/${String(activeInnings.wickets)} in ${activeInnings.overs} overs (innings ${String(activeInnings.innings)}, run rate ${String(activeInnings.runRate)}${targetText}).${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'run_rate') {
    if (!activeInnings || activeInnings.legalBalls === 0) {
      return {
        answer:
          'No legal balls have been bowled yet in the current cycle, so run rate is unavailable.',
        evidence: [],
      };
    }
    const relevantSeqs = cycleBalls
      .filter((b) => b.innings === activeInnings.innings)
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(relevantSeqs);
    const rrrSuffix =
      activeInnings.requiredRuns !== null &&
      activeInnings.requiredRunRate !== null &&
      !activeInnings.isComplete
        ? ` Required run rate is ${String(activeInnings.requiredRunRate)} (${String(activeInnings.requiredRuns)} needed).`
        : '';
    return {
      answer: `${activeInnings.battingTeam} have a current run rate of ${String(activeInnings.runRate)} (${String(activeInnings.runs)}/${String(activeInnings.wickets)} in ${activeInnings.overs} overs).${rrrSuffix}${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'target') {
    const innings2 = scorecard.innings[1];
    if (!innings2 || innings2.target === null) {
      return {
        answer: 'No target has been set yet because innings 1 has not finished.',
        evidence: [],
      };
    }
    const inn2Seqs = cycleBalls.filter((b) => b.innings === 2).map((b) => b.seq);
    const fallbackInn1Seqs = cycleBalls.filter((b) => b.innings === 1).map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(inn2Seqs.length > 0 ? inn2Seqs : fallbackInn1Seqs);

    if (innings2.isComplete) {
      return {
        answer: `The target was ${String(innings2.target)}. ${scorecard.result?.summary ?? `${innings2.battingTeam} finished on ${String(innings2.runs)}/${String(innings2.wickets)}.`}${moreNote}`,
        evidence,
      };
    }
    const rrrText =
      innings2.requiredRunRate !== null
        ? `, required run rate ${String(innings2.requiredRunRate)}`
        : '';
    return {
      answer: `${innings2.battingTeam} are chasing a target of ${String(innings2.target)} and need ${String(innings2.requiredRuns ?? 0)} more run(s)${rrrText}.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'top_scorer') {
    const scopeInnings = intent.innings
      ? activeInnings
        ? [activeInnings]
        : []
      : scorecard.innings;
    const batterLines = scopeInnings.flatMap((inn) =>
      inn.batters.map((b) => ({ innings: inn.innings, ...b })),
    );
    const highest = Math.max(0, ...batterLines.map((b) => b.runs));
    if (highest === 0) {
      return { answer: 'No batters have scored any runs yet in the current cycle.', evidence: [] };
    }
    const leaders = batterLines.filter((b) => b.runs === highest);
    const leaderNames = new Set(leaders.map((l) => `${String(l.innings)}:${l.name}`));
    const evidenceSeqs = cycleBalls
      .filter((b) => b.runsBat > 0 && leaderNames.has(`${String(b.innings)}:${b.batter}`))
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(evidenceSeqs);
    const formatted = leaders.map(
      (l) => `${l.name} (${String(l.runs)} off ${String(l.balls)} balls)`,
    );
    const prefix = leaders.length > 1 ? 'Tied top scorers' : 'Top scorer';
    return {
      answer: `${prefix}: ${formatList(formatted)}.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'batter_runs') {
    if (!intent.playerName) {
      return { answer: 'Please name a player from this match roster.', evidence: [] };
    }
    const match = matchRosterPlayer(intent.playerName, roster);
    if (match.status === 'unknown') {
      return {
        answer: `I cannot answer that because "${match.query}" is not in this match's roster.`,
        evidence: [],
      };
    }
    if (match.status === 'ambiguous') {
      return {
        answer: `"${match.query}" matches multiple players in this match: ${formatList(match.matches)}. Please specify the full name.`,
        evidence: [],
      };
    }
    const found = scorecard.innings
      .flatMap((inn) => inn.batters)
      .find((b) => b.name === match.name);
    if (!found) {
      return { answer: `${match.name} has not batted yet in the current cycle.`, evidence: [] };
    }
    const evidenceSeqs = cycleBalls
      .filter((b) => b.batter === match.name && b.extraType !== 'wide')
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(evidenceSeqs);
    const statusText = found.out ? ` (out: ${found.dismissal ?? 'dismissed'})` : ' (not out)';
    return {
      answer: `${match.name} has scored ${String(found.runs)} run${found.runs === 1 ? '' : 's'} off ${String(found.balls)} ball${found.balls === 1 ? '' : 's'} (${String(found.fours)} fours, ${String(found.sixes)} sixes, SR ${String(found.strikeRate)})${statusText}.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'bowler_wickets') {
    if (!intent.playerName) {
      return { answer: 'Please name a bowler from this match roster.', evidence: [] };
    }
    const match = matchRosterPlayer(intent.playerName, roster);
    if (match.status === 'unknown') {
      return {
        answer: `I cannot answer that because "${match.query}" is not in this match's roster.`,
        evidence: [],
      };
    }
    if (match.status === 'ambiguous') {
      return {
        answer: `"${match.query}" matches multiple players in this match: ${formatList(match.matches)}. Please specify the full name.`,
        evidence: [],
      };
    }
    const found = scorecard.innings
      .flatMap((inn) => inn.bowlers)
      .find((b) => b.name === match.name);
    if (!found) {
      return { answer: `${match.name} has not bowled yet in the current cycle.`, evidence: [] };
    }
    const evidenceSeqs = cycleBalls.filter((b) => b.bowler === match.name).map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(evidenceSeqs);
    return {
      answer: `${match.name} has taken ${String(found.wickets)} wicket${found.wickets === 1 ? '' : 's'} for ${String(found.runs)} run${found.runs === 1 ? '' : 's'} in ${found.overs} overs (${String(found.maidens)} maidens, economy ${String(found.economy)}).${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'best_bowler') {
    const scopeInnings = intent.innings
      ? activeInnings
        ? [activeInnings]
        : []
      : scorecard.innings;
    const bowlerLines = scopeInnings.flatMap((inn) =>
      inn.bowlers.map((b) => ({ innings: inn.innings, ...b })),
    );
    const maxWickets = Math.max(0, ...bowlerLines.map((b) => b.wickets));
    if (maxWickets === 0) {
      return {
        answer: 'No bowler wickets have been taken yet in the current cycle.',
        evidence: [],
      };
    }
    const topWicketTakers = bowlerLines.filter((b) => b.wickets === maxWickets);
    const minRuns = Math.min(...topWicketTakers.map((b) => b.runs));
    const best = topWicketTakers.filter((b) => b.runs === minRuns);
    const bestSet = new Set(best.map((b) => `${String(b.innings)}:${b.name}`));
    const evidenceSeqs = cycleBalls
      .filter(
        (b) =>
          b.wicketType !== null &&
          b.wicketType !== 'run_out' &&
          bestSet.has(`${String(b.innings)}:${b.bowler}`),
      )
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(evidenceSeqs);
    const formatted = best.map(
      (b) => `${b.name} (${String(b.wickets)}/${String(b.runs)} in ${b.overs} ov)`,
    );
    const prefix = best.length > 1 ? 'Tied best bowlers' : 'Best bowler';
    return {
      answer: `${prefix}: ${formatList(formatted)}.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'last_wicket') {
    const scopeInnings = intent.innings
      ? activeInnings
        ? [activeInnings]
        : []
      : scorecard.innings;
    const allFow = scopeInnings.flatMap((inn) =>
      inn.fallOfWickets.map((fow) => ({ innings: inn.innings, ...fow })),
    );
    const latest = allFow[allFow.length - 1];
    if (!latest) {
      return { answer: 'No wickets have fallen yet in the current cycle.', evidence: [] };
    }
    return {
      answer: `Last wicket (innings ${String(latest.innings)}): ${latest.batter} (${latest.wicketType}, bowler ${latest.bowler}) at ${String(latest.runs)}/${String(latest.wicketNumber)} in ${latest.overs} overs.`,
      evidence: [latest.seq],
    };
  }

  if (intent.intent === 'boundaries') {
    const scopeBalls = intent.innings
      ? cycleBalls.filter((b) => b.innings === intent.innings)
      : cycleBalls;
    if (scopeBalls.length === 0) {
      return { answer: 'No balls have been bowled yet in the current cycle.', evidence: [] };
    }
    const boundaryBalls = scopeBalls.filter((b) => b.runsBat === 4 || b.runsBat === 6);
    const fours = boundaryBalls.filter((b) => b.runsBat === 4).length;
    const sixes = boundaryBalls.filter((b) => b.runsBat === 6).length;
    const { evidence, moreNote } = capEvidence(boundaryBalls.map((b) => b.seq));
    const scopeText = intent.innings
      ? ` in innings ${String(intent.innings)}`
      : ' in the current cycle';
    return {
      answer: `There have been ${String(fours + sixes)} boundaries${scopeText}: ${String(fours)} fours and ${String(sixes)} sixes.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'over_summary') {
    if (cycleBalls.length === 0 || !activeInnings) {
      return { answer: 'No balls have been bowled yet in the current cycle.', evidence: [] };
    }
    const latestInningsBall = [...cycleBalls]
      .reverse()
      .find((b) => b.innings === activeInnings.innings);
    const targetOver = intent.over ?? latestInningsBall?.over ?? 1;
    const overBalls = cycleBalls.filter(
      (b) => b.innings === activeInnings.innings && b.over === targetOver,
    );
    if (overBalls.length === 0) {
      return {
        answer: `No balls have been bowled yet in innings ${String(activeInnings.innings)} over ${String(targetOver)}.`,
        evidence: [],
      };
    }
    const totalRuns = overBalls.reduce((sum, b) => sum + b.runsBat + b.extras, 0);
    const wickets = overBalls.filter((b) => b.wicketType !== null).length;
    const bowler = overBalls[0]?.bowler ?? 'Unknown';
    const symbols = overBalls.map((b) => formatBallSymbol(b));
    const { evidence, moreNote } = capEvidence(overBalls.map((b) => b.seq));
    return {
      answer: `Innings ${String(activeInnings.innings)}, over ${String(targetOver)} (${bowler}): ${String(totalRuns)} run${totalRuns === 1 ? '' : 's'}, ${String(wickets)} wicket${wickets === 1 ? '' : 's'} [${symbols.join(', ')}].${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'current_batters') {
    if (cycleBalls.length === 0 || !activeInnings) {
      return {
        answer:
          'No batters are at the crease yet because no balls have been bowled in the current cycle.',
        evidence: [],
      };
    }
    if (scorecard.result !== null) {
      return {
        answer: `The current match cycle is complete: ${scorecard.result.summary}.`,
        evidence: [],
      };
    }
    const names = [activeInnings.currentStriker, activeInnings.currentNonStriker].filter(
      (n): n is string => n !== null,
    );
    if (names.length === 0) {
      return {
        answer: 'No active batters are currently at the crease.',
        evidence: [],
      };
    }
    const formatted = names.map((name) => {
      const line = activeInnings.batters.find((b) => b.name === name);
      if (!line) {
        return `${name} (0 off 0)`;
      }
      const star = name === activeInnings.currentStriker ? '*' : '';
      return `${name}${star} (${String(line.runs)} off ${String(line.balls)})`;
    });
    const evidenceSeqs = cycleBalls
      .filter((b) => b.innings === activeInnings.innings && names.includes(b.batter))
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(evidenceSeqs);
    return {
      answer: `Current batters: ${formatList(formatted)}.${moreNote}`,
      evidence,
    };
  }

  if (intent.intent === 'extras') {
    if (cycleBalls.length === 0 || !activeInnings) {
      return { answer: 'No balls have been bowled yet in the current cycle.', evidence: [] };
    }
    const ex = activeInnings.extras;
    const extraSeqs = cycleBalls
      .filter((b) => b.innings === activeInnings.innings && b.extras > 0)
      .map((b) => b.seq);
    const { evidence, moreNote } = capEvidence(extraSeqs);
    return {
      answer: `Extras in innings ${String(activeInnings.innings)}: ${String(ex.total)} (wides ${String(ex.wides)}, no-balls ${String(ex.noballs)}, byes ${String(ex.byes)}, leg-byes ${String(ex.legbyes)}).${moreNote}`,
      evidence,
    };
  }

  // intent.intent === 'partnership'
  if (cycleBalls.length === 0 || !activeInnings) {
    return {
      answer: 'No partnership yet because no balls have been bowled in the current cycle.',
      evidence: [],
    };
  }
  const innBalls = cycleBalls.filter((b) => b.innings === activeInnings.innings);
  let startIndex = 0;
  for (let i = innBalls.length - 1; i >= 0; i -= 1) {
    if (innBalls[i]?.wicketType !== null) {
      startIndex = i + 1;
      break;
    }
  }
  const standBalls = innBalls.slice(startIndex);
  if (standBalls.length === 0) {
    return {
      answer: `A wicket just fell in innings ${String(activeInnings.innings)}, so the new partnership has 0 runs from 0 balls.`,
      evidence: [],
    };
  }
  const standRuns = standBalls.reduce((sum, b) => sum + b.runsBat + b.extras, 0);
  const standLegalBalls = standBalls.filter((b) => b.isLegal).length;
  const pairNames = [activeInnings.currentStriker, activeInnings.currentNonStriker].filter(
    (n): n is string => n !== null,
  );
  const pairLabel =
    pairNames.length === 2 ? ` between ${pairNames[0] ?? ''} and ${pairNames[1] ?? ''}` : '';
  const { evidence, moreNote } = capEvidence(standBalls.map((b) => b.seq));
  return {
    answer: `Current partnership${pairLabel} in innings ${String(activeInnings.innings)}: ${String(standRuns)} run${standRuns === 1 ? '' : 's'} off ${String(standLegalBalls)} legal ball${standLegalBalls === 1 ? '' : 's'}.${moreNote}`,
    evidence,
  };
}

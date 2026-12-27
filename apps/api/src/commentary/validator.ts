import type { ScorecardExtraType, ScorecardWicketType } from '@krikbuzz/shared';

export const MAX_COMMENTARY_LENGTH = 160;

export interface CommentaryBallFact {
  seq: number;
  innings: 1 | 2;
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

export interface CommentaryValidationContext {
  ball: CommentaryBallFact;
  allPlayerNames: readonly string[];
  allTeamNames: readonly string[];
}

export type CommentaryRejectionReason =
  'empty' | 'too_long' | 'multiline' | 'unsupported_number' | 'forbidden_name' | 'forbidden_claim';

export type CommentaryValidationResult =
  { ok: true; line: string } | { ok: false; reason: CommentaryRejectionReason; detail: string };

const CARDINAL_WORD_VALUES: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  fours: 4,
  five: 5,
  six: 6,
  sixes: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const ALWAYS_DISALLOWED_NUMBER_WORDS = new Set([
  'hundred',
  'thousand',
  'million',
  'billion',
  'dozen',
  'half',
  'quarter',
  'once',
  'twice',
  'thrice',
  'double',
  'triple',
  'pair',
  'ton',
  'century',
  'fifer',
  'hattrick',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
  'twentieth',
]);

const FORBIDDEN_PHRASE_PATTERNS: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\bhat[\s-]*trick\b/i, label: 'hat-trick' },
  { pattern: /\bhalf[\s-]*century\b/i, label: 'half-century' },
  { pattern: /\bfive[\s-]*for\b/i, label: 'five-for' },
  { pattern: /\bgolden\s+duck\b/i, label: 'golden duck' },
  { pattern: /\bking\s+pair\b/i, label: 'king pair' },
  { pattern: /\b\d+(?:st|nd|rd|th)\b/i, label: 'ordinal' },
  {
    pattern:
      /\b(?:total|totals|score|scoreboard|tally|target|chase|chasing|required|run\s+rate|economy|strike\s+rate|partnership|wickets?\s+in\s+hand|all\s+out|need|needs|needed|lead|leading|trail|trailing)\b/i,
    label: 'match total or chase claim',
  },
  {
    pattern:
      /\b(?:milestone|record|records|career|maiden|duck|personal\s+best|best\s+figures|debut|unbeaten|not\s+out)\b/i,
    label: 'milestone claim',
  },
  {
    pattern:
      /\b(?:form|streak|again|another|previous|earlier|last\s+ball|last\s+over|next\s+ball|next\s+over|so\s+far|season|tournament|series|history|historically|always|usually|often|never|back[\s-]*to[\s-]*back|consecutive|in\s+a\s+row|lately|recently|momentum|collapse|fightback|turning\s+point|already|tonight|today)\b/i,
    label: 'form or history claim',
  },
];

function tokenizeNameParts(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((part) => part.length >= 3);
}

function getSupportedNumbers(ball: CommentaryBallFact): Set<number> {
  const supported = new Set<number>();
  if (ball.runsBat > 0) {
    supported.add(ball.runsBat);
  }
  if (ball.extras > 0) {
    supported.add(ball.extras);
  }
  const totalRuns = ball.runsBat + ball.extras;
  if (totalRuns > 0 || (ball.isLegal && ball.runsBat === 0 && ball.extras === 0)) {
    supported.add(totalRuns);
  }
  return supported;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(textLower: string, phrase: string): boolean {
  const escaped = escapeRegExp(phrase.trim().toLowerCase());
  if (!escaped) {
    return false;
  }
  return new RegExp(`\\b${escaped}\\b`, 'i').test(textLower);
}

/**
 * Validates one line of AI commentary strictly against the current ball's facts.
 * Rejects >160 chars, multiline output, unsupported numbers/number words, uninvolved
 * player/team names (including unknown mid-sentence proper nouns), and total/milestone/form/history claims.
 */
export function validateCommentaryLine(
  rawLine: string,
  context: CommentaryValidationContext,
): CommentaryValidationResult {
  const line = rawLine.trim();
  if (line.length === 0) {
    return { ok: false, reason: 'empty', detail: 'Commentary is empty' };
  }
  if (line.length > MAX_COMMENTARY_LENGTH) {
    return {
      ok: false,
      reason: 'too_long',
      detail: `Length ${String(line.length)} exceeds ${String(MAX_COMMENTARY_LENGTH)} characters`,
    };
  }
  if (/[\r\n]/.test(line)) {
    return { ok: false, reason: 'multiline', detail: 'Commentary must be a single line' };
  }

  for (const { pattern, label } of FORBIDDEN_PHRASE_PATTERNS) {
    if (pattern.test(line)) {
      const reason: CommentaryRejectionReason =
        label === 'ordinal' ||
        label === 'hat-trick' ||
        label === 'half-century' ||
        label === 'five-for'
          ? 'unsupported_number'
          : 'forbidden_claim';
      return { ok: false, reason, detail: `Contains disallowed ${label}` };
    }
  }

  const supportedNumbers = getSupportedNumbers(context.ball);

  // Check numeric digits (decimals are always rejected to block run rates/averages).
  const digitMatches = line.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const match of digitMatches) {
    if (match.includes('.')) {
      return { ok: false, reason: 'unsupported_number', detail: `Decimal "${match}" not allowed` };
    }
    const num = Number(match);
    if (!supportedNumbers.has(num)) {
      return {
        ok: false,
        reason: 'unsupported_number',
        detail: `Number "${match}" is not supported by this ball`,
      };
    }
  }

  // Check cardinal/ordinal/quantity words.
  const lowerWords = line.toLowerCase().match(/[a-z]+/g) ?? [];
  for (const word of lowerWords) {
    if (ALWAYS_DISALLOWED_NUMBER_WORDS.has(word)) {
      return {
        ok: false,
        reason: 'unsupported_number',
        detail: `Word "${word}" is not allowed`,
      };
    }
    if (word === 'single' && !supportedNumbers.has(1)) {
      return { ok: false, reason: 'unsupported_number', detail: '"single" not supported' };
    }
    if (word === 'couple' && !supportedNumbers.has(2)) {
      return { ok: false, reason: 'unsupported_number', detail: '"couple" not supported' };
    }
    if (word === 'boundary' && context.ball.runsBat !== 4 && context.ball.extras !== 4) {
      return { ok: false, reason: 'unsupported_number', detail: '"boundary" not supported' };
    }
    if (word === 'maximum' && context.ball.runsBat !== 6) {
      return { ok: false, reason: 'unsupported_number', detail: '"maximum" not supported' };
    }
    if (
      word === 'dot' &&
      !(context.ball.isLegal && context.ball.runsBat === 0 && context.ball.extras === 0)
    ) {
      return { ok: false, reason: 'unsupported_number', detail: '"dot" not supported' };
    }
    const mappedValue = CARDINAL_WORD_VALUES[word];
    if (mappedValue !== undefined && !supportedNumbers.has(mappedValue)) {
      return {
        ok: false,
        reason: 'unsupported_number',
        detail: `Number word "${word}" is not supported by this ball`,
      };
    }
  }

  const lowerLine = line.toLowerCase();
  const allowedPlayers = new Set(
    [context.ball.batter, context.ball.bowler, context.ball.nonStriker, context.ball.playerOut]
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      .map((name) => name.trim().toLowerCase()),
  );
  const allowedTeams = new Set([
    context.ball.battingTeam.trim().toLowerCase(),
    context.ball.bowlingTeam.trim().toLowerCase(),
  ]);

  const allowedNameTokens = new Set<string>();
  for (const name of [...allowedPlayers, ...allowedTeams]) {
    for (const part of tokenizeNameParts(name)) {
      allowedNameTokens.add(part);
    }
  }

  // Reject any roster player not involved on this ball (full name or distinctive name token).
  for (const player of context.allPlayerNames) {
    const normalized = player.trim().toLowerCase();
    if (!normalized || allowedPlayers.has(normalized)) {
      continue;
    }
    if (containsWholePhrase(lowerLine, normalized)) {
      return {
        ok: false,
        reason: 'forbidden_name',
        detail: `Player "${player}" is not on this ball`,
      };
    }
    for (const part of tokenizeNameParts(normalized)) {
      if (!allowedNameTokens.has(part) && containsWholePhrase(lowerLine, part)) {
        return {
          ok: false,
          reason: 'forbidden_name',
          detail: `Player name "${part}" is not on this ball`,
        };
      }
    }
  }

  // Reject any team not playing on this ball.
  for (const team of context.allTeamNames) {
    const normalized = team.trim().toLowerCase();
    if (!normalized || allowedTeams.has(normalized)) {
      continue;
    }
    if (containsWholePhrase(lowerLine, normalized)) {
      return {
        ok: false,
        reason: 'forbidden_name',
        detail: `Team "${team}" is not on this ball`,
      };
    }
  }

  // Reject unknown mid-sentence capitalized proper nouns (e.g., hallucinated "Kohli", "Bumrah", "CSK").
  const wordsWithPos = line.match(/[A-Za-z]+/g) ?? [];
  for (let idx = 1; idx < wordsWithPos.length; idx += 1) {
    const word = wordsWithPos[idx];
    if (!word) continue;
    const isCapitalized = /^[A-Z]/.test(word);
    if (!isCapitalized) continue;
    const tokenLower = word.toLowerCase();
    if (allowedNameTokens.has(tokenLower)) continue;
    // Allow sentence start right after punctuation (. ! ?).
    const escaped = escapeRegExp(word);
    const precededBySentenceEnd = new RegExp(`[.!?]\\s+${escaped}\\b`).test(line);
    if (!precededBySentenceEnd) {
      return {
        ok: false,
        reason: 'forbidden_name',
        detail: `Unexpected proper noun "${word}"`,
      };
    }
  }

  return { ok: true, line };
}

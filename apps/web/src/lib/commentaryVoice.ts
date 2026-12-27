import type { Ball } from '@krikbuzz/shared';
import type { ConnectionState } from '../components/ui/Badge';
import { formatBallSummaryLine } from './matchFormat';
import type { VoiceLanguageCode } from './speech';

export const COMMENTARY_VOICE_WAIT_MS = 1800;
export const COMMENTARY_VOICE_RATE = 1.05;

export interface CommentaryVoiceTrackerState {
  initialized: boolean;
  seenSeq: number;
  lastCycle: number | null;
  pendingSeq: number | null;
  spokenSeqs: ReadonlySet<number>;
  wasBlocked: boolean;
}

export interface CommentaryVoiceEvalContext {
  voiceEnabled: boolean;
  voiceLang?: VoiceLanguageCode;
  lowDataMode: boolean;
  snapshotLoaded: boolean;
  connectionState: ConnectionState;
  isShowingCachedData: boolean;
  isRewinding: boolean;
  awayCaptureActive: boolean;
  cycle: number | null;
  balls: readonly Ball[];
}

export type CommentaryVoiceAction =
  { type: 'none' } | { type: 'wait'; seq: number } | { type: 'speak'; seq: number; text: string };

export function createInitialCommentaryVoiceState(): CommentaryVoiceTrackerState {
  return {
    initialized: false,
    seenSeq: 0,
    lastCycle: null,
    pendingSeq: null,
    spokenSeqs: new Set<number>(),
    wasBlocked: false,
  };
}

function formatHindiWicketType(wicketType: Ball['wicketType']): string {
  switch (wicketType) {
    case 'bowled':
      return 'बोल्ड';
    case 'caught':
      return 'कैच आउट';
    case 'lbw':
      return 'एलबीडब्ल्यू';
    case 'run_out':
      return 'रन आउट';
    case 'stumped':
      return 'स्टंप आउट';
    default:
      return 'आउट';
  }
}

function buildHindiCommentaryText(ball: Ball): string {
  if (ball.isWicket) {
    const outBatter = ball.dismissedBatter ?? ball.batter;
    const mode = formatHindiWicketType(ball.wicketType);
    return `विकेट! ${outBatter} ${mode}। गेंदबाज ${ball.bowler}। स्कोर ${String(ball.scoreboard.runs)} पर ${String(ball.scoreboard.wickets)} विकेट।`;
  }

  if (ball.extraType === 'wide') {
    const extraLabel = ball.totalRuns > 1 ? `${String(ball.totalRuns)} अतिरिक्त रन` : '1 अतिरिक्त रन';
    return `वाइड गेंद। ${extraLabel}।`;
  }

  if (ball.extraType === 'noball') {
    const shot = ball.runsOffBat === 6 ? ' छक्का!' : ball.runsOffBat === 4 ? ' चौका!' : '';
    return `नो बॉल!${shot} ${String(ball.totalRuns)} रन मिले।`;
  }

  if (ball.extraType === 'bye') {
    return `बाई के ${String(ball.extras)} रन।`;
  }

  if (ball.extraType === 'legbye') {
    return `लेग बाई के ${String(ball.extras)} रन।`;
  }

  if (ball.runsOffBat === 6) {
    return `छक्का! ${ball.batter} ने ${ball.bowler} की गेंद पर शानदार छक्का लगाया।`;
  }

  if (ball.runsOffBat === 4) {
    return `चौका! ${ball.batter} के बल्ले से बेहतरीन चौका।`;
  }

  if (ball.runsOffBat === 0) {
    return `डॉट बॉल। ${ball.bowler} की अच्छी गेंद, ${ball.batter} को कोई रन नहीं।`;
  }

  if (ball.runsOffBat === 1) {
    return `${ball.batter} ने 1 रन लिया।`;
  }

  return `${ball.batter} ने ${String(ball.runsOffBat)} रन लिए।`;
}

export function buildSpokenCommentaryText(ball: Ball, lang: VoiceLanguageCode = 'en-IN'): string {
  if (lang === 'hi-IN') {
    return buildHindiCommentaryText(ball);
  }
  const line = ball.commentary?.trim();
  const baseText = line && line.length > 0 ? line : formatBallSummaryLine(ball);
  if (ball.isWicket) {
    return `Wicket. ${baseText}`;
  }
  if (ball.runsOffBat === 6) {
    return `Six! ${baseText}`;
  }
  if (ball.runsOffBat === 4) {
    return `Four! ${baseText}`;
  }
  return baseText;
}

function recordSpokenSeq(spoken: ReadonlySet<number>, seq: number): Set<number> {
  const next = new Set(spoken);
  next.add(seq);
  if (next.size > 100) {
    const oldest = next.values().next().value;
    if (oldest !== undefined) {
      next.delete(oldest);
    }
  }
  return next;
}

/**
 * Marks the latest visible ball as already heard (used when toggling Voice mode ON
 * after reading the current ball immediately on click).
 */
export function markBallSeenForVoice(
  prev: CommentaryVoiceTrackerState,
  balls: readonly Ball[],
  cycle: number | null,
): CommentaryVoiceTrackerState {
  const latestBall = balls.length > 0 ? balls[balls.length - 1] : undefined;
  const maxSeq = latestBall?.seq ?? prev.seenSeq;
  return {
    ...prev,
    initialized: true,
    seenSeq: Math.max(prev.seenSeq, maxSeq),
    lastCycle: cycle ?? prev.lastCycle,
    pendingSeq: null,
    spokenSeqs: latestBall ? recordSpokenSeq(prev.spokenSeqs, latestBall.seq) : prev.spokenSeqs,
    wasBlocked: false,
  };
}

/**
 * State machine for spoken live commentary:
 * - Never speaks on initial load, reconnect replay, away capture, rewind, or low-data mode.
 * - With TV sync, pass the delayed `balls` view so each line is read as it appears.
 * - In English, waits briefly if AI commentary hasn't arrived yet.
 * - In Hindi, speaks grounded Devanagari commentary immediately from the ball data.
 */
export function evaluateCommentaryVoiceStep(
  prev: CommentaryVoiceTrackerState,
  ctx: CommentaryVoiceEvalContext,
): { nextState: CommentaryVoiceTrackerState; action: CommentaryVoiceAction } {
  const voiceLang: VoiceLanguageCode = ctx.voiceLang ?? 'en-IN';
  const latestBall = ctx.balls.length > 0 ? ctx.balls[ctx.balls.length - 1] : undefined;
  const maxSeq = latestBall?.seq ?? prev.seenSeq;

  const isHardBlocked =
    !ctx.voiceEnabled ||
    ctx.lowDataMode ||
    !ctx.snapshotLoaded ||
    ctx.isShowingCachedData ||
    ctx.connectionState !== 'live' ||
    ctx.isRewinding ||
    ctx.awayCaptureActive;

  if (isHardBlocked) {
    return {
      nextState: {
        ...prev,
        initialized: ctx.snapshotLoaded ? true : prev.initialized,
        seenSeq: ctx.snapshotLoaded ? Math.max(prev.seenSeq, maxSeq) : prev.seenSeq,
        lastCycle: ctx.cycle ?? prev.lastCycle,
        pendingSeq: null,
        wasBlocked: true,
      },
      action: { type: 'none' },
    };
  }

  if (!prev.initialized || prev.wasBlocked) {
    return {
      nextState: {
        ...prev,
        initialized: true,
        seenSeq: Math.max(prev.seenSeq, maxSeq),
        lastCycle: ctx.cycle,
        pendingSeq: null,
        wasBlocked: false,
      },
      action: { type: 'none' },
    };
  }

  if (!latestBall) {
    return {
      nextState: {
        ...prev,
        lastCycle: ctx.cycle,
      },
      action: { type: 'none' },
    };
  }

  // If we were waiting on the latest live ball for its AI commentary patch, check if it arrived.
  if (
    prev.pendingSeq === latestBall.seq &&
    !prev.spokenSeqs.has(latestBall.seq) &&
    (voiceLang === 'hi-IN' ||
      (latestBall.commentary !== null && latestBall.commentary.trim().length > 0))
  ) {
    return {
      nextState: {
        ...prev,
        pendingSeq: null,
        lastCycle: ctx.cycle,
        spokenSeqs: recordSpokenSeq(prev.spokenSeqs, latestBall.seq),
      },
      action: {
        type: 'speak',
        seq: latestBall.seq,
        text: buildSpokenCommentaryText(latestBall, voiceLang),
      },
    };
  }

  if (latestBall.seq <= prev.seenSeq || prev.spokenSeqs.has(latestBall.seq)) {
    return {
      nextState: {
        ...prev,
        lastCycle: ctx.cycle,
      },
      action: { type: 'none' },
    };
  }

  const newBalls = ctx.balls.filter((b) => b.seq > prev.seenSeq);
  const isCycleRollover =
    prev.lastCycle !== null && ctx.cycle !== null && ctx.cycle > prev.lastCycle;
  const isSingleLiveAdvance =
    newBalls.length === 1 && (latestBall.seq === prev.seenSeq + 1 || isCycleRollover);

  if (!isSingleLiveAdvance) {
    return {
      nextState: {
        ...prev,
        seenSeq: latestBall.seq,
        lastCycle: ctx.cycle,
        pendingSeq: null,
      },
      action: { type: 'none' },
    };
  }

  const hasCommentary =
    voiceLang === 'hi-IN' ||
    (latestBall.commentary !== null && latestBall.commentary.trim().length > 0);
  if (hasCommentary) {
    return {
      nextState: {
        ...prev,
        seenSeq: latestBall.seq,
        lastCycle: ctx.cycle,
        pendingSeq: null,
        spokenSeqs: recordSpokenSeq(prev.spokenSeqs, latestBall.seq),
      },
      action: {
        type: 'speak',
        seq: latestBall.seq,
        text: buildSpokenCommentaryText(latestBall, voiceLang),
      },
    };
  }

  return {
    nextState: {
      ...prev,
      seenSeq: latestBall.seq,
      lastCycle: ctx.cycle,
      pendingSeq: latestBall.seq,
    },
    action: { type: 'wait', seq: latestBall.seq },
  };
}

/**
 * Resolves a timed-out pending ball by speaking its deterministic summary line once.
 */
export function resolvePendingCommentaryVoice(
  prev: CommentaryVoiceTrackerState,
  balls: readonly Ball[],
  seq: number,
  lang: VoiceLanguageCode = 'en-IN',
): { nextState: CommentaryVoiceTrackerState; action: CommentaryVoiceAction } {
  if (prev.pendingSeq !== seq || prev.spokenSeqs.has(seq)) {
    return { nextState: prev, action: { type: 'none' } };
  }
  const ball = balls.find((item) => item.seq === seq);
  if (!ball) {
    return {
      nextState: { ...prev, pendingSeq: null },
      action: { type: 'none' },
    };
  }
  return {
    nextState: {
      ...prev,
      pendingSeq: null,
      spokenSeqs: recordSpokenSeq(prev.spokenSeqs, seq),
    },
    action: {
      type: 'speak',
      seq,
      text: buildSpokenCommentaryText(ball, lang),
    },
  };
}

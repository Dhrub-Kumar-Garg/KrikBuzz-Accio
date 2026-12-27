import type { Ball } from '@krikbuzz/shared';
import type { ConnectionState } from '../components/ui/Badge';

export const CELEBRATION_DURATION_MS = 1400;

export type CelebrationKind = 'four' | 'six' | 'wicket' | 'fifty' | 'hundred';

export interface CelebrationEvent {
  seq: number;
  kind: CelebrationKind;
  label: string;
  batterName: string | null;
  useConfetti: boolean;
  useFlash: boolean;
}

export interface CelebrationTrackerState {
  initialized: boolean;
  seenSeq: number;
  lastCycle: number | null;
  celebratedSeqs: ReadonlySet<number>;
  wasBlocked: boolean;
}

export interface CelebrationEvalContext {
  snapshotLoaded: boolean;
  connectionState: ConnectionState;
  isShowingCachedData: boolean;
  isRewinding: boolean;
  awayCaptureActive: boolean;
  effectsEnabled: boolean;
  lowDataMode: boolean;
  prefersReducedMotion: boolean;
  cycle: number | null;
  balls: readonly Ball[];
}

export function createInitialCelebrationState(): CelebrationTrackerState {
  return {
    initialized: false,
    seenSeq: 0,
    lastCycle: null,
    celebratedSeqs: new Set<number>(),
    wasBlocked: false,
  };
}

/**
 * Computes batter runs in the ball's innings before and after `targetBall`.
 */
function computeBatterRunsCrossing(
  balls: readonly Ball[],
  targetBall: Ball,
): { before: number; after: number } {
  let before = 0;
  for (const ball of balls) {
    if (
      ball.cycle === targetBall.cycle &&
      ball.innings === targetBall.innings &&
      ball.batter === targetBall.batter &&
      ball.seq < targetBall.seq
    ) {
      before += ball.runsOffBat;
    }
  }
  return {
    before,
    after: before + targetBall.runsOffBat,
  };
}

export function classifyBallCelebration(
  balls: readonly Ball[],
  ball: Ball,
  prefersReducedMotion: boolean,
): CelebrationEvent | null {
  const { before, after } = computeBatterRunsCrossing(balls, ball);

  if (before < 100 && after >= 100) {
    return {
      seq: ball.seq,
      kind: 'hundred',
      label: `100 · ${ball.batter}`,
      batterName: ball.batter,
      useConfetti: !prefersReducedMotion,
      useFlash: false,
    };
  }

  if (before < 50 && after >= 50) {
    return {
      seq: ball.seq,
      kind: 'fifty',
      label: `50 · ${ball.batter}`,
      batterName: ball.batter,
      useConfetti: !prefersReducedMotion,
      useFlash: false,
    };
  }

  if (ball.isWicket) {
    const outBatter = ball.dismissedBatter ?? ball.batter;
    return {
      seq: ball.seq,
      kind: 'wicket',
      label: `WICKET · ${outBatter}`,
      batterName: outBatter,
      useConfetti: false,
      useFlash: !prefersReducedMotion,
    };
  }

  if (ball.runsOffBat === 6) {
    return {
      seq: ball.seq,
      kind: 'six',
      label: 'SIX',
      batterName: ball.batter,
      useConfetti: !prefersReducedMotion,
      useFlash: false,
    };
  }

  if (ball.runsOffBat === 4) {
    return {
      seq: ball.seq,
      kind: 'four',
      label: 'FOUR',
      batterName: ball.batter,
      useConfetti: !prefersReducedMotion,
      useFlash: false,
    };
  }

  return null;
}

/**
 * Pure trigger state machine enforcing:
 * - Only fires for new live balls, once per `seq`.
 * - Never fires on first load, reconnect replay, gap jumps, or rewind.
 * - With TV sync, pass the delayed `balls` view so the event fires when the delayed ball appears.
 * - Respects `effectsEnabled`, `lowDataMode`, and `prefersReducedMotion`.
 */
export function evaluateCelebrationStep(
  prev: CelebrationTrackerState,
  ctx: CelebrationEvalContext,
): { nextState: CelebrationTrackerState; event: CelebrationEvent | null } {
  const latestBall = ctx.balls.length > 0 ? ctx.balls[ctx.balls.length - 1] : undefined;
  const maxSeq = latestBall?.seq ?? prev.seenSeq;

  const isHardBlocked =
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
        wasBlocked: true,
      },
      event: null,
    };
  }

  if (!prev.initialized) {
    return {
      nextState: {
        ...prev,
        initialized: true,
        seenSeq: maxSeq,
        lastCycle: ctx.cycle,
        wasBlocked: false,
      },
      event: null,
    };
  }

  // After returning from offline/replay/rewind, silently align seenSeq without firing missed balls.
  if (prev.wasBlocked) {
    return {
      nextState: {
        ...prev,
        seenSeq: Math.max(prev.seenSeq, maxSeq),
        lastCycle: ctx.cycle,
        wasBlocked: false,
      },
      event: null,
    };
  }

  if (!latestBall) {
    return {
      nextState: {
        ...prev,
        lastCycle: ctx.cycle,
      },
      event: null,
    };
  }

  if (latestBall.seq <= prev.seenSeq || prev.celebratedSeqs.has(latestBall.seq)) {
    return {
      nextState: {
        ...prev,
        lastCycle: ctx.cycle,
      },
      event: null,
    };
  }

  const newBalls = ctx.balls.filter((b) => b.seq > prev.seenSeq);
  const isCycleRollover =
    prev.lastCycle !== null && ctx.cycle !== null && ctx.cycle > prev.lastCycle;
  const isSingleLiveAdvance =
    newBalls.length === 1 && (latestBall.seq === prev.seenSeq + 1 || isCycleRollover);

  const nextSeenSeq = latestBall.seq;
  if (!isSingleLiveAdvance || !ctx.effectsEnabled || ctx.lowDataMode) {
    return {
      nextState: {
        ...prev,
        seenSeq: nextSeenSeq,
        lastCycle: ctx.cycle,
      },
      event: null,
    };
  }

  const event = classifyBallCelebration(ctx.balls, latestBall, ctx.prefersReducedMotion);
  const nextCelebrated = new Set(prev.celebratedSeqs);
  if (event) {
    nextCelebrated.add(event.seq);
    if (nextCelebrated.size > 100) {
      const oldest = nextCelebrated.values().next().value;
      if (oldest !== undefined) {
        nextCelebrated.delete(oldest);
      }
    }
  }

  return {
    nextState: {
      ...prev,
      seenSeq: nextSeenSeq,
      lastCycle: ctx.cycle,
      celebratedSeqs: nextCelebrated,
    },
    event,
  };
}

import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import {
  createInitialCelebrationState,
  evaluateCelebrationStep,
  type CelebrationEvalContext,
} from '../lib/celebrations';
import {
  EFFECTS_STORAGE_KEY,
  readEffectsPreference,
  writeEffectsPreference,
  type KeyValueStorage,
} from '../lib/preferences';

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq'>): Ball {
  const runsOffBat = overrides.runsOffBat ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: ((overrides.seq - 1) % 6) + 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Tejas Reddy',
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
      runs: runsOffBat,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 6,
      target: null,
    },
    ...overrides,
  };
}

function baseCtx(overrides: Partial<CelebrationEvalContext> = {}): CelebrationEvalContext {
  return {
    snapshotLoaded: true,
    connectionState: 'live',
    isShowingCachedData: false,
    isRewinding: false,
    awayCaptureActive: false,
    effectsEnabled: true,
    lowDataMode: false,
    prefersReducedMotion: false,
    cycle: 1,
    balls: [],
    ...overrides,
  };
}

function makeMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('celebration preferences', () => {
  it('defaults effects to ON and persists explicit toggle choices', () => {
    const storage = makeMemoryStorage();
    expect(readEffectsPreference(storage)).toBe(true);
    writeEffectsPreference(false, storage);
    expect(storage.getItem(EFFECTS_STORAGE_KEY)).toBe('false');
    expect(readEffectsPreference(storage)).toBe(false);
    writeEffectsPreference(true, storage);
    expect(readEffectsPreference(storage)).toBe(true);
  });
});

describe('scoreboard celebration trigger rules', () => {
  it('never fires on first load, then fires once per seq for four, six, and wicket (no confetti on wicket)', () => {
    const init = evaluateCelebrationStep(
      createInitialCelebrationState(),
      baseCtx({ balls: [makeBall({ seq: 10, runsOffBat: 6 })] }),
    );
    expect(init.event).toBeNull();
    expect(init.nextState.seenSeq).toBe(10);

    // Ball 11: FOUR
    const balls11 = [makeBall({ seq: 10, runsOffBat: 6 }), makeBall({ seq: 11, runsOffBat: 4 })];
    const stepFour = evaluateCelebrationStep(init.nextState, baseCtx({ balls: balls11 }));
    expect(stepFour.event?.kind).toBe('four');
    expect(stepFour.event?.label).toBe('FOUR');
    expect(stepFour.event?.useConfetti).toBe(true);

    // Re-evaluating the same seq does NOT fire twice
    const repeat = evaluateCelebrationStep(stepFour.nextState, baseCtx({ balls: balls11 }));
    expect(repeat.event).toBeNull();

    // Ball 12: SIX
    const balls12 = [...balls11, makeBall({ seq: 12, runsOffBat: 6 })];
    const stepSix = evaluateCelebrationStep(repeat.nextState, baseCtx({ balls: balls12 }));
    expect(stepSix.event?.kind).toBe('six');
    expect(stepSix.event?.label).toBe('SIX');
    expect(stepSix.event?.useConfetti).toBe(true);

    // Ball 13: WICKET (red flash + label, NO confetti)
    const balls13 = [
      ...balls12,
      makeBall({
        seq: 13,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Aarav Kulkarni',
      }),
    ];
    const stepWicket = evaluateCelebrationStep(stepSix.nextState, baseCtx({ balls: balls13 }));
    expect(stepWicket.event?.kind).toBe('wicket');
    expect(stepWicket.event?.label).toBe('WICKET · Aarav Kulkarni');
    expect(stepWicket.event?.useConfetti).toBe(false);
    expect(stepWicket.event?.useFlash).toBe(true);
  });

  it('triggers gold milestone bursts for 50 and 100 with batter name (taking priority over boundary)', () => {
    const startBalls = [makeBall({ seq: 1, runsOffBat: 48 })];
    const init = evaluateCelebrationStep(
      createInitialCelebrationState(),
      baseCtx({ balls: startBalls }),
    );

    const fiftyBalls = [...startBalls, makeBall({ seq: 2, runsOffBat: 4 })];
    const fifty = evaluateCelebrationStep(init.nextState, baseCtx({ balls: fiftyBalls }));
    expect(fifty.event?.kind).toBe('fifty');
    expect(fifty.event?.label).toBe('50 · Aarav Kulkarni');
    expect(fifty.event?.useConfetti).toBe(true);

    const ninetyEightBalls = [...fiftyBalls, makeBall({ seq: 3, runsOffBat: 46 })];
    const step98 = evaluateCelebrationStep(fifty.nextState, baseCtx({ balls: ninetyEightBalls }));
    expect(step98.event).toBeNull();

    const hundredBalls = [...ninetyEightBalls, makeBall({ seq: 4, runsOffBat: 6 })];
    const hundred = evaluateCelebrationStep(step98.nextState, baseCtx({ balls: hundredBalls }));
    expect(hundred.event?.kind).toBe('hundred');
    expect(hundred.event?.label).toBe('100 · Aarav Kulkarni');
    expect(hundred.event?.useConfetti).toBe(true);
  });

  it('never fires during reconnect replay, multi-ball jumps, or rewind, and resyncs silently on exit', () => {
    const init = evaluateCelebrationStep(
      createInitialCelebrationState(),
      baseCtx({ balls: [makeBall({ seq: 5, runsOffBat: 1 })] }),
    );

    // Multi-ball jump (replay) is skipped silently
    const jump = evaluateCelebrationStep(
      init.nextState,
      baseCtx({
        balls: [
          makeBall({ seq: 5, runsOffBat: 1 }),
          makeBall({ seq: 6, runsOffBat: 4 }),
          makeBall({ seq: 7, runsOffBat: 6 }),
        ],
      }),
    );
    expect(jump.event).toBeNull();
    expect(jump.nextState.seenSeq).toBe(7);

    // Away capture active blocks celebrations
    const away = evaluateCelebrationStep(
      jump.nextState,
      baseCtx({
        awayCaptureActive: true,
        balls: [makeBall({ seq: 8, runsOffBat: 6 })],
      }),
    );
    expect(away.event).toBeNull();
    expect(away.nextState.wasBlocked).toBe(true);

    // First render after leaving away capture silently syncs without firing missed ball
    const afterAway = evaluateCelebrationStep(
      away.nextState,
      baseCtx({ balls: [makeBall({ seq: 9, runsOffBat: 6 })] }),
    );
    expect(afterAway.event).toBeNull();
    expect(afterAway.nextState.wasBlocked).toBe(false);
    expect(afterAway.nextState.seenSeq).toBe(9);

    // Rewind blocks celebrations
    const rewound = evaluateCelebrationStep(
      afterAway.nextState,
      baseCtx({
        isRewinding: true,
        balls: [makeBall({ seq: 10, runsOffBat: 4 })],
      }),
    );
    expect(rewound.event).toBeNull();

    // Resuming live after rewind resyncs silently, then next live ball fires normally
    const resumed = evaluateCelebrationStep(
      rewound.nextState,
      baseCtx({ balls: [makeBall({ seq: 10, runsOffBat: 4 })] }),
    );
    expect(resumed.event).toBeNull();

    const nextLive = evaluateCelebrationStep(
      resumed.nextState,
      baseCtx({ balls: [makeBall({ seq: 11, runsOffBat: 4 })] }),
    );
    expect(nextLive.event?.kind).toBe('four');
  });

  it('respects prefers-reduced-motion (label only), effects toggle off, and low-data mode', () => {
    const init = evaluateCelebrationStep(
      createInitialCelebrationState(),
      baseCtx({ balls: [makeBall({ seq: 1, runsOffBat: 0 })] }),
    );

    const reduced = evaluateCelebrationStep(
      init.nextState,
      baseCtx({
        prefersReducedMotion: true,
        balls: [makeBall({ seq: 2, runsOffBat: 6 })],
      }),
    );
    expect(reduced.event?.kind).toBe('six');
    expect(reduced.event?.label).toBe('SIX');
    expect(reduced.event?.useConfetti).toBe(false);
    expect(reduced.event?.useFlash).toBe(false);

    const effectsOff = evaluateCelebrationStep(
      reduced.nextState,
      baseCtx({
        effectsEnabled: false,
        balls: [makeBall({ seq: 3, runsOffBat: 6 })],
      }),
    );
    expect(effectsOff.event).toBeNull();

    const lowData = evaluateCelebrationStep(
      effectsOff.nextState,
      baseCtx({
        lowDataMode: true,
        balls: [makeBall({ seq: 4, runsOffBat: 6 })],
      }),
    );
    expect(lowData.event).toBeNull();
  });

  it('fires with TV sync only when the delayed ball actually enters the view', () => {
    // At t=0 delayed view shows seq 10
    const init = evaluateCelebrationStep(
      createInitialCelebrationState(),
      baseCtx({ balls: [makeBall({ seq: 10, runsOffBat: 1 })] }),
    );
    // Live socket already received seq 11, but delayed view still shows seq 10 -> no fire yet
    const stillDelayed = evaluateCelebrationStep(
      init.nextState,
      baseCtx({ balls: [makeBall({ seq: 10, runsOffBat: 1 })] }),
    );
    expect(stillDelayed.event).toBeNull();

    // Delayed buffer advances to seq 11 -> fires now!
    const delayedArrived = evaluateCelebrationStep(
      stillDelayed.nextState,
      baseCtx({
        balls: [makeBall({ seq: 10, runsOffBat: 1 }), makeBall({ seq: 11, runsOffBat: 4 })],
      }),
    );
    expect(delayedArrived.event?.kind).toBe('four');
    expect(delayedArrived.event?.seq).toBe(11);
  });
});

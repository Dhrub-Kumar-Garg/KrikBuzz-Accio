import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import {
  buildSpokenCommentaryText,
  createInitialCommentaryVoiceState,
  evaluateCommentaryVoiceStep,
  markBallSeenForVoice,
  resolvePendingCommentaryVoice,
  type CommentaryVoiceEvalContext,
} from '../lib/commentaryVoice';
import {
  readVoiceLangPreference,
  VOICE_LANG_STORAGE_KEY,
  writeVoiceLangPreference,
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

function baseCtx(overrides: Partial<CommentaryVoiceEvalContext> = {}): CommentaryVoiceEvalContext {
  return {
    voiceEnabled: true,
    lowDataMode: false,
    snapshotLoaded: true,
    connectionState: 'live',
    isShowingCachedData: false,
    isRewinding: false,
    awayCaptureActive: false,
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

describe('commentary voice preferences and text', () => {
  it('defaults commentary voice language to en-IN and persists hi-IN', () => {
    const storage = makeMemoryStorage();
    expect(readVoiceLangPreference(storage)).toBe('en-IN');
    writeVoiceLangPreference('hi-IN', storage);
    expect(storage.getItem(VOICE_LANG_STORAGE_KEY)).toBe('hi-IN');
    expect(readVoiceLangPreference(storage)).toBe('hi-IN');
  });

  it('prefixes spoken commentary cleanly for wickets, sixes, and fours', () => {
    expect(
      buildSpokenCommentaryText(
        makeBall({ seq: 1, runsOffBat: 4, commentary: 'Cracked through extra cover.' }),
      ),
    ).toBe('Four! Cracked through extra cover.');
    expect(
      buildSpokenCommentaryText(
        makeBall({ seq: 2, runsOffBat: 6, commentary: 'Launched over deep midwicket.' }),
      ),
    ).toBe('Six! Launched over deep midwicket.');
    expect(
      buildSpokenCommentaryText(
        makeBall({ seq: 3, isWicket: true, wicketType: 'bowled', commentary: 'Timber!' }),
      ),
    ).toBe('Wicket. Timber!');
  });

  it('builds grounded Devanagari Hindi commentary from ball data', () => {
    expect(buildSpokenCommentaryText(makeBall({ seq: 1, runsOffBat: 4 }), 'hi-IN')).toContain(
      'चौका!',
    );
    expect(buildSpokenCommentaryText(makeBall({ seq: 2, runsOffBat: 6 }), 'hi-IN')).toContain(
      'छक्का!',
    );
    expect(
      buildSpokenCommentaryText(
        makeBall({
          seq: 3,
          isWicket: true,
          wicketType: 'bowled',
          scoreboard: {
            innings: 1,
            runs: 42,
            wickets: 2,
            legalBalls: 18,
            overs: '3.0',
            runRate: 14,
            target: null,
          },
        }),
        'hi-IN',
      ),
    ).toContain('विकेट!');
    expect(
      buildSpokenCommentaryText(
        makeBall({ seq: 4, extraType: 'wide', extras: 1, totalRuns: 1, legalBall: false }),
        'hi-IN',
      ),
    ).toContain('वाइड गेंद');
  });
});

describe('commentary voice trigger state machine', () => {
  it('speaks Hindi commentary immediately without waiting for English AI patch', () => {
    const start = markBallSeenForVoice(
      createInitialCommentaryVoiceState(),
      [makeBall({ seq: 10, commentary: 'Initial.' })],
      1,
    );
    const b11 = makeBall({ seq: 11, runsOffBat: 6, commentary: null });
    const result = evaluateCommentaryVoiceStep(
      start,
      baseCtx({ voiceLang: 'hi-IN', balls: [b11] }),
    );
    expect(result.action.type).toBe('speak');
    if (result.action.type === 'speak') {
      expect(result.action.text).toContain('छक्का!');
    }
  });
  it('stays silent on first load, then waits for AI commentary patch and speaks once', () => {
    const b10 = makeBall({ seq: 10, commentary: 'Good length dot.' });
    const init = evaluateCommentaryVoiceStep(
      createInitialCommentaryVoiceState(),
      baseCtx({ balls: [b10] }),
    );
    expect(init.action).toEqual({ type: 'none' });

    // New live ball arrives without commentary yet -> wait
    const b11Raw = makeBall({ seq: 11, runsOffBat: 6, commentary: null });
    const waiting = evaluateCommentaryVoiceStep(init.nextState, baseCtx({ balls: [b10, b11Raw] }));
    expect(waiting.action).toEqual({ type: 'wait', seq: 11 });

    // AI commentary patch arrives -> speak immediately and mark seq 11 spoken
    const b11Patched = makeBall({
      seq: 11,
      runsOffBat: 6,
      commentary: 'Sailed clean over long-on.',
    });
    const spoken = evaluateCommentaryVoiceStep(
      waiting.nextState,
      baseCtx({ balls: [b10, b11Patched] }),
    );
    expect(spoken.action).toEqual({
      type: 'speak',
      seq: 11,
      text: 'Six! Sailed clean over long-on.',
    });

    // Re-evaluating same seq never double-speaks
    const repeat = evaluateCommentaryVoiceStep(
      spoken.nextState,
      baseCtx({ balls: [b10, b11Patched] }),
    );
    expect(repeat.action).toEqual({ type: 'none' });
  });

  it('falls back to summary line if commentary patch times out', () => {
    const start = markBallSeenForVoice(
      createInitialCommentaryVoiceState(),
      [makeBall({ seq: 20, commentary: 'Initial.' })],
      1,
    );
    const b21 = makeBall({ seq: 21, runsOffBat: 1, commentary: null });
    const waiting = evaluateCommentaryVoiceStep(start, baseCtx({ balls: [b21] }));
    expect(waiting.action).toEqual({ type: 'wait', seq: 21 });

    const fallback = resolvePendingCommentaryVoice(waiting.nextState, [b21], 21);
    expect(fallback.action.type).toBe('speak');
    if (fallback.action.type === 'speak') {
      expect(fallback.action.seq).toBe(21);
      expect(fallback.action.text.length).toBeGreaterThan(0);
    }

    // Late patch does not speak twice
    const latePatch = evaluateCommentaryVoiceStep(
      fallback.nextState,
      baseCtx({ balls: [makeBall({ seq: 21, runsOffBat: 1, commentary: 'Late AI line.' })] }),
    );
    expect(latePatch.action).toEqual({ type: 'none' });
  });

  it('stays silent when disabled, in low-data mode, rewinding, away, or jumping multiple balls', () => {
    const start = markBallSeenForVoice(
      createInitialCommentaryVoiceState(),
      [makeBall({ seq: 1, commentary: 'Start.' })],
      1,
    );
    const b2 = makeBall({ seq: 2, commentary: 'Two.' });

    expect(
      evaluateCommentaryVoiceStep(start, baseCtx({ voiceEnabled: false, balls: [b2] })).action,
    ).toEqual({ type: 'none' });
    expect(
      evaluateCommentaryVoiceStep(start, baseCtx({ lowDataMode: true, balls: [b2] })).action,
    ).toEqual({ type: 'none' });
    expect(
      evaluateCommentaryVoiceStep(start, baseCtx({ isRewinding: true, balls: [b2] })).action,
    ).toEqual({ type: 'none' });
    expect(
      evaluateCommentaryVoiceStep(start, baseCtx({ awayCaptureActive: true, balls: [b2] })).action,
    ).toEqual({ type: 'none' });

    const multiJump = evaluateCommentaryVoiceStep(
      start,
      baseCtx({ balls: [b2, makeBall({ seq: 3, commentary: 'Three.' })] }),
    );
    expect(multiJump.action).toEqual({ type: 'none' });
    expect(multiJump.nextState.seenSeq).toBe(3);
  });
});

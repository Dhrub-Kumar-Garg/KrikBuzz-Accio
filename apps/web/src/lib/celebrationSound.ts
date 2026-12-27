import type { CelebrationKind } from './celebrations';

export interface SoundToneStep {
  frequencyHz: number;
  startOffsetSec: number;
  durationSec: number;
  gain: number;
  type: OscillatorType;
}

export interface SoundImpactStep {
  startOffsetSec: number;
  durationSec: number;
  gain: number;
  filterFreqHz: number;
}

export interface CelebrationSoundPlan {
  tones: readonly SoundToneStep[];
  impacts: readonly SoundImpactStep[];
}

export interface AudioParamLike {
  setValueAtTime(value: number, startTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  frequency: AudioParamLike;
  Q?: AudioParamLike;
}

export interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  state: AudioContextState;
  currentTime: number;
  sampleRate: number;
  destination: AudioNodeLike;
  resume(): Promise<void>;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
}

export const MASTER_SOUND_GAIN = 0.22;

const SOUND_PLANS: Readonly<Record<CelebrationKind, CelebrationSoundPlan>> = {
  four: {
    impacts: [{ startOffsetSec: 0, durationSec: 0.045, gain: 0.45, filterFreqHz: 1800 }],
    tones: [
      {
        frequencyHz: 587.33,
        startOffsetSec: 0.03,
        durationSec: 0.14,
        gain: 0.42,
        type: 'triangle',
      },
      { frequencyHz: 880, startOffsetSec: 0.12, durationSec: 0.22, gain: 0.48, type: 'triangle' },
    ],
  },
  six: {
    impacts: [{ startOffsetSec: 0, durationSec: 0.06, gain: 0.55, filterFreqHz: 1400 }],
    tones: [
      { frequencyHz: 523.25, startOffsetSec: 0.02, durationSec: 0.18, gain: 0.4, type: 'triangle' },
      { frequencyHz: 659.25, startOffsetSec: 0.1, durationSec: 0.2, gain: 0.42, type: 'triangle' },
      {
        frequencyHz: 783.99,
        startOffsetSec: 0.18,
        durationSec: 0.24,
        gain: 0.44,
        type: 'triangle',
      },
      { frequencyHz: 1046.5, startOffsetSec: 0.27, durationSec: 0.36, gain: 0.5, type: 'sine' },
    ],
  },
  wicket: {
    impacts: [
      { startOffsetSec: 0, durationSec: 0.055, gain: 0.65, filterFreqHz: 950 },
      { startOffsetSec: 0.065, durationSec: 0.045, gain: 0.42, filterFreqHz: 1350 },
    ],
    tones: [
      {
        frequencyHz: 329.63,
        startOffsetSec: 0.05,
        durationSec: 0.18,
        gain: 0.42,
        type: 'sawtooth',
      },
      {
        frequencyHz: 233.08,
        startOffsetSec: 0.17,
        durationSec: 0.28,
        gain: 0.46,
        type: 'sawtooth',
      },
    ],
  },
  fifty: {
    impacts: [],
    tones: [
      { frequencyHz: 392.0, startOffsetSec: 0, durationSec: 0.2, gain: 0.38, type: 'triangle' },
      { frequencyHz: 493.88, startOffsetSec: 0.1, durationSec: 0.22, gain: 0.4, type: 'triangle' },
      { frequencyHz: 587.33, startOffsetSec: 0.2, durationSec: 0.26, gain: 0.42, type: 'triangle' },
      { frequencyHz: 783.99, startOffsetSec: 0.31, durationSec: 0.42, gain: 0.48, type: 'sine' },
    ],
  },
  hundred: {
    impacts: [{ startOffsetSec: 0, durationSec: 0.05, gain: 0.4, filterFreqHz: 1600 }],
    tones: [
      { frequencyHz: 523.25, startOffsetSec: 0, durationSec: 0.22, gain: 0.4, type: 'triangle' },
      { frequencyHz: 659.25, startOffsetSec: 0.1, durationSec: 0.24, gain: 0.42, type: 'triangle' },
      { frequencyHz: 783.99, startOffsetSec: 0.2, durationSec: 0.26, gain: 0.44, type: 'triangle' },
      {
        frequencyHz: 987.77,
        startOffsetSec: 0.31,
        durationSec: 0.28,
        gain: 0.42,
        type: 'triangle',
      },
      { frequencyHz: 1046.5, startOffsetSec: 0.42, durationSec: 0.48, gain: 0.52, type: 'sine' },
    ],
  },
};

export function getSoundPlan(kind: CelebrationKind): CelebrationSoundPlan {
  return SOUND_PLANS[kind];
}

let cachedContext: AudioContextLike | null = null;

function createBrowserAudioContext(): AudioContextLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (typeof Ctor !== 'function') {
    return null;
  }
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function getOrCreateContext(): AudioContextLike | null {
  if (cachedContext) {
    return cachedContext;
  }
  cachedContext = createBrowserAudioContext();
  return cachedContext;
}

/**
 * Unlocks the lazy Web Audio context after a user gesture so subsequent live
 * celebrations can play cleanly under browser autoplay policies.
 */
export function unlockCelebrationAudio(ctxOverride?: AudioContextLike | null): void {
  const ctx = ctxOverride === undefined ? getOrCreateContext() : ctxOverride;
  if (ctx?.state !== 'suspended') {
    return;
  }
  void ctx.resume().catch(() => {
    // Autoplay may remain blocked until another user gesture.
  });
}

function scheduleNoiseImpact(
  ctx: AudioContextLike,
  master: GainNodeLike,
  step: SoundImpactStep,
  baseTime: number,
): void {
  const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * step.durationSec));
  const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < sampleCount; i += 1) {
    const decay = 1 - i / sampleCount;
    channel[i] = (Math.random() * 2 - 1) * decay;
  }

  const source = ctx.createBufferSource();
  source.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(step.filterFreqHz, baseTime + step.startOffsetSec);

  const gain = ctx.createGain();
  const startAt = baseTime + step.startOffsetSec;
  const endAt = startAt + step.durationSec;
  gain.gain.setValueAtTime(Math.max(0.0001, step.gain), startAt);
  gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(master);

  source.start(startAt);
  source.stop(endAt + 0.02);
}

function scheduleTone(
  ctx: AudioContextLike,
  master: GainNodeLike,
  step: SoundToneStep,
  baseTime: number,
): void {
  const osc = ctx.createOscillator();
  osc.type = step.type;
  const startAt = baseTime + step.startOffsetSec;
  const endAt = startAt + step.durationSec;
  osc.frequency.setValueAtTime(step.frequencyHz, startAt);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, step.gain), startAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

  osc.connect(gain);
  gain.connect(master);

  osc.start(startAt);
  osc.stop(endAt + 0.02);
}

/**
 * Synthesizes a subtle celebration sound effect using Web Audio API.
 * Returns true if audio was scheduled, false when unavailable or blocked by autoplay.
 */
export function playCelebrationSound(
  kind: CelebrationKind,
  ctxOverride?: AudioContextLike | null,
): boolean {
  const ctx = ctxOverride === undefined ? getOrCreateContext() : ctxOverride;
  if (!ctx) {
    return false;
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Skip sound silently if autoplay blocks resume.
    });
    return false;
  }
  if (ctx.state !== 'running') {
    return false;
  }

  try {
    const plan = getSoundPlan(kind);
    const baseTime = ctx.currentTime + 0.005;
    const master = ctx.createGain();
    master.gain.setValueAtTime(MASTER_SOUND_GAIN, baseTime);
    master.connect(ctx.destination);

    for (const impact of plan.impacts) {
      scheduleNoiseImpact(ctx, master, impact, baseTime);
    }
    for (const tone of plan.tones) {
      scheduleTone(ctx, master, tone, baseTime);
    }
    return true;
  } catch {
    return false;
  }
}

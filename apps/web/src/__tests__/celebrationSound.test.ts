import { describe, expect, it, vi } from 'vitest';
import {
  getSoundPlan,
  playCelebrationSound,
  unlockCelebrationAudio,
  type AudioContextLike,
  type AudioNodeLike,
} from '../lib/celebrationSound';

function makeFakeAudioContext(state: AudioContextState = 'running') {
  const resume = vi.fn(() => Promise.resolve());
  const oscStarts = vi.fn();
  const bufferStarts = vi.fn();
  const createdOscillators: { type: OscillatorType }[] = [];

  const noopNode: AudioNodeLike = {
    connect: vi.fn((dest: AudioNodeLike) => dest),
  };

  const ctx: AudioContextLike = {
    state,
    currentTime: 10,
    sampleRate: 44100,
    destination: noopNode,
    resume,
    createOscillator: () => {
      const node = {
        type: 'sine' as OscillatorType,
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(() => node),
        start: oscStarts,
        stop: vi.fn(),
      };
      createdOscillators.push(node);
      return node;
    },
    createGain: () => {
      const node = {
        gain: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(() => node),
      };
      return node;
    },
    createBiquadFilter: () => {
      const node = {
        type: 'bandpass' as BiquadFilterType,
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(() => node),
      };
      return node;
    },
    createBuffer: (_channels, length) => {
      const data = new Float32Array(length);
      return {
        getChannelData: () => data,
      };
    },
    createBufferSource: () => {
      const node = {
        buffer: null,
        connect: vi.fn(() => node),
        start: bufferStarts,
        stop: vi.fn(),
      };
      return node;
    },
  };

  return { ctx, resume, oscStarts, bufferStarts, createdOscillators };
}

describe('celebration sound effects', () => {
  it('defines distinct Web Audio plans for four, six, wicket, fifty, and hundred', () => {
    expect(getSoundPlan('four').tones.length).toBeGreaterThanOrEqual(2);
    expect(getSoundPlan('six').tones.length).toBeGreaterThan(getSoundPlan('four').tones.length);
    expect(getSoundPlan('wicket').impacts.length).toBeGreaterThanOrEqual(2);
    expect(getSoundPlan('fifty').tones.length).toBeGreaterThanOrEqual(4);
    expect(getSoundPlan('hundred').tones.length).toBeGreaterThan(
      getSoundPlan('fifty').tones.length,
    );
  });

  it('safely returns false when AudioContext is missing or suspended', () => {
    expect(playCelebrationSound('four', null)).toBe(false);

    const suspended = makeFakeAudioContext('suspended');
    expect(playCelebrationSound('six', suspended.ctx)).toBe(false);
    expect(suspended.resume).toHaveBeenCalledTimes(1);
    expect(suspended.oscStarts).not.toHaveBeenCalled();

    unlockCelebrationAudio(suspended.ctx);
    expect(suspended.resume).toHaveBeenCalledTimes(2);
  });

  it('schedules tones and impacts when AudioContext is running', () => {
    const running = makeFakeAudioContext('running');
    expect(playCelebrationSound('wicket', running.ctx)).toBe(true);
    expect(running.oscStarts).toHaveBeenCalledTimes(getSoundPlan('wicket').tones.length);
    expect(running.bufferStarts).toHaveBeenCalledTimes(getSoundPlan('wicket').impacts.length);
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  createWakeLockController,
  isWakeLockSupported,
  type WakeLockApiLike,
  type WakeLockSentinelLike,
} from '../lib/wakeLock';

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  private readonly listeners = new Set<() => void>();

  release(): Promise<void> {
    if (!this.released) {
      this.released = true;
      for (const listener of [...this.listeners]) {
        listener();
      }
    }
    return Promise.resolve();
  }

  addEventListener(_type: 'release', listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'release', listener: () => void): void {
    this.listeners.delete(listener);
  }
}

describe('Screen Wake Lock helper', () => {
  it('detects Wake Lock support accurately', () => {
    expect(isWakeLockSupported(undefined)).toBe(false);
    expect(isWakeLockSupported({})).toBe(false);
    expect(
      isWakeLockSupported({
        wakeLock: { request: () => Promise.resolve(new FakeSentinel()) },
      }),
    ).toBe(true);
  });

  it('acquires, releases, and reacquires when the tab becomes visible again', async () => {
    const sentinels: FakeSentinel[] = [];
    const request = vi.fn(() => {
      const s = new FakeSentinel();
      sentinels.push(s);
      return Promise.resolve(s);
    });
    const api: WakeLockApiLike = { request };
    const states: boolean[] = [];

    const controller = createWakeLockController({
      getWakeLock: () => api,
      onChange: (active) => {
        states.push(active);
      },
    });

    expect(await controller.enable()).toBe(true);
    expect(controller.isActive).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);

    // Simulate OS releasing wake lock when tab hides.
    await sentinels[0]?.release();
    expect(controller.isActive).toBe(false);
    expect(controller.isDesired).toBe(true);

    // Hidden visibility change should not reacquire.
    expect(await controller.handleVisibilityChange('hidden')).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);

    // Returning visible reacquires automatically.
    expect(await controller.handleVisibilityChange('visible')).toBe(true);
    expect(controller.isActive).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);

    // Disabling releases and prevents future reacquisition.
    await controller.disable();
    expect(controller.isActive).toBe(false);
    expect(controller.isDesired).toBe(false);
    expect(await controller.handleVisibilityChange('visible')).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    expect(states).toContain(true);
    expect(states).toContain(false);
  });
});

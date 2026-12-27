import type { AdvanceBallResult } from './engine.js';
import type { LeaderLock } from './redisLock.js';

export const DEFAULT_SIMULATOR_INTERVAL_MS = 2_500;
export const DEFAULT_MIN_BALL_GAP_MS = 2_000;
export const DEFAULT_LOCK_TTL_MS = 10_000;

export interface SimulatorRunnerOptions {
  matchId: string;
  intervalMs: number;
  minGapMs?: number;
  lock: LeaderLock;
  advance: (matchId: string, minGapMs: number) => Promise<AdvanceBallResult>;
  onBall?: (result: Extract<AdvanceBallResult, { skipped: false }>) => void | Promise<void>;
  onError?: (error: unknown) => void;
}

/**
 * Interval driver for the always-live `demo` match.
 * Only executes `advance` while holding the Redis leader lock, enforces a minimum
 * gap since the last ball to prevent double speed during failover, and never pauses
 * between overs, innings, or cycles.
 */
export class SimulatorRunner {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private hasLock = false;
  private tickInFlight: Promise<void> | null = null;

  private readonly minGapMs: number;

  constructor(private readonly options: SimulatorRunnerOptions) {
    this.minGapMs = options.minGapMs ?? DEFAULT_MIN_BALL_GAP_MS;
  }

  isLeader(): boolean {
    return this.running && this.hasLock;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.timer = setInterval(() => {
      void this.runTick();
    }, this.options.intervalMs);
    this.timer.unref();
    void this.runTick();
  }

  /** Runs a single leader-checked simulation tick (also exposed for deterministic tests). */
  async runTick(): Promise<void> {
    if (this.tickInFlight !== null) {
      return;
    }

    const work = this.executeTick();
    this.tickInFlight = work;
    try {
      await work;
    } finally {
      this.tickInFlight = null;
    }
  }

  private async executeTick(): Promise<void> {
    try {
      if (!this.hasLock) {
        this.hasLock = await this.options.lock.acquire();
        if (!this.hasLock) {
          return;
        }
      } else {
        const renewed = await this.options.lock.renew();
        if (!renewed) {
          this.hasLock = false;
          return;
        }
      }

      const result = await this.options.advance(this.options.matchId, this.minGapMs);
      if (!result.skipped && this.options.onBall) {
        await this.options.onBall(result);
      }
    } catch (error) {
      if (this.options.onError) {
        this.options.onError(error);
      } else {
        console.error('Simulator tick error:', error);
      }
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.tickInFlight !== null) {
      await this.tickInFlight;
    }
    if (this.hasLock) {
      this.hasLock = false;
      try {
        await this.options.lock.release();
      } catch (error) {
        if (this.options.onError) {
          this.options.onError(error);
        } else {
          console.warn('Failed to release simulator lock:', error);
        }
      }
    }
  }
}

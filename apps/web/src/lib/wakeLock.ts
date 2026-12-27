export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockNavigatorLike {
  wakeLock?: WakeLockApiLike;
}

export function isWakeLockSupported(
  nav: WakeLockNavigatorLike | undefined = typeof navigator === 'undefined' ? undefined : navigator,
): boolean {
  return Boolean(nav?.wakeLock && typeof nav.wakeLock.request === 'function');
}

export interface WakeLockController {
  readonly isActive: boolean;
  readonly isDesired: boolean;
  enable(): Promise<boolean>;
  disable(): Promise<void>;
  handleVisibilityChange(visibilityState: DocumentVisibilityState): Promise<boolean>;
  dispose(): Promise<void>;
}

/**
 * Manages a Screen Wake Lock sentinel and automatically reacquires it
 * when the document becomes visible again while enabled.
 */
export function createWakeLockController(options: {
  getWakeLock: () => WakeLockApiLike | null;
  onChange?: (active: boolean) => void;
  onError?: (message: string) => void;
}): WakeLockController {
  let desired = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let releaseListener: (() => void) | null = null;
  let disposed = false;

  const detachListener = (target: WakeLockSentinelLike | null): void => {
    if (target && releaseListener) {
      target.removeEventListener('release', releaseListener);
    }
    releaseListener = null;
  };

  const shouldAbort = (): boolean => disposed || !desired;

  const acquire = async (): Promise<boolean> => {
    if (shouldAbort()) {
      return false;
    }
    const api = options.getWakeLock();
    if (!api) {
      options.onError?.('Screen Wake Lock is not supported in this browser.');
      return false;
    }
    if (sentinel && !sentinel.released) {
      return true;
    }
    try {
      const next = await api.request('screen');
      if (shouldAbort()) {
        await next.release().catch(() => undefined);
        return false;
      }
      detachListener(sentinel);
      sentinel = next;
      const listener = (): void => {
        if (sentinel === next) {
          sentinel = null;
          releaseListener = null;
          options.onChange?.(false);
        }
      };
      releaseListener = listener;
      next.addEventListener('release', listener);
      options.onChange?.(true);
      return true;
    } catch {
      sentinel = null;
      releaseListener = null;
      options.onChange?.(false);
      options.onError?.('Could not keep screen awake.');
      return false;
    }
  };

  const releaseCurrent = async (): Promise<void> => {
    const active = sentinel;
    sentinel = null;
    detachListener(active);
    if (active && !active.released) {
      await active.release().catch(() => undefined);
    }
    options.onChange?.(false);
  };

  return {
    get isActive() {
      return sentinel !== null && !sentinel.released;
    },
    get isDesired() {
      return desired;
    },
    async enable(): Promise<boolean> {
      desired = true;
      return acquire();
    },
    async disable(): Promise<void> {
      desired = false;
      await releaseCurrent();
    },
    async handleVisibilityChange(visibilityState: DocumentVisibilityState): Promise<boolean> {
      if (visibilityState === 'visible' && desired && (!sentinel || sentinel.released)) {
        return acquire();
      }
      return sentinel !== null && !sentinel.released;
    },
    async dispose(): Promise<void> {
      disposed = true;
      desired = false;
      await releaseCurrent();
    },
  };
}

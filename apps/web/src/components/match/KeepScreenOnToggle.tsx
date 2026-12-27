'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import {
  createWakeLockController,
  isWakeLockSupported,
  type WakeLockApiLike,
  type WakeLockController,
  type WakeLockNavigatorLike,
} from '@/lib/wakeLock';

/**
 * Screen Wake Lock toggle.
 * Hidden automatically where unsupported, and reacquires the lock when the tab becomes visible.
 */
export function KeepScreenOnToggle() {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<WakeLockController | null>(null);

  useEffect(() => {
    const nav = navigator as WakeLockNavigatorLike;
    if (!isWakeLockSupported(nav)) {
      setSupported(false);
      return;
    }
    setSupported(true);

    const controller = createWakeLockController({
      getWakeLock: (): WakeLockApiLike | null => nav.wakeLock ?? null,
      onChange: (nextActive) => {
        setActive(nextActive);
      },
      onError: (msg) => {
        setError(msg);
      },
    });
    controllerRef.current = controller;

    const onVisibilityChange = (): void => {
      void controller.handleVisibilityChange(document.visibilityState);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controllerRef.current = null;
      void controller.dispose();
    };
  }, []);

  if (!supported) {
    return null;
  }

  const handleToggle = (): void => {
    const controller = controllerRef.current;
    if (!controller) return;
    setError(null);
    if (enabled) {
      setEnabled(false);
      void controller.disable();
    } else {
      setEnabled(true);
      void controller.enable().then((ok) => {
        if (!ok) {
          setEnabled(false);
        }
      });
    }
  };

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
      <Button
        variant={enabled && active ? 'primary' : 'secondary'}
        size="sm"
        aria-pressed={enabled}
        onClick={handleToggle}
      >
        {enabled && active ? 'Screen on: ON' : 'Keep screen on'}
      </Button>
      {error ? (
        <span role="alert" style={{ fontSize: '11px', color: 'var(--red-text)' }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

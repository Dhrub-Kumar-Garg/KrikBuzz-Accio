'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';

/**
 * Registers `/sw.js` in production and displays a non-intrusive update banner
 * when a new service worker version is waiting to activate.
 */
export function ServiceWorkerManager() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    const enabled =
      process.env.NODE_ENV === 'production' || process.env['NEXT_PUBLIC_ENABLE_SW'] === 'true';
    if (!enabled) {
      return;
    }

    let registration: ServiceWorkerRegistration | null = null;
    let active = true;

    const watchInstalling = (worker: ServiceWorker | null): void => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller && active) {
          setWaitingWorker(worker);
          setDismissed(false);
        }
      });
    };

    const onControllerChange = (): void => {
      if (reloadingRef.current) return;
      reloadingRef.current = true;
      window.location.reload();
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible' && registration) {
        void registration.update().catch(() => undefined);
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('visibilitychange', onVisibilityChange);

    void navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (!active) return;
        registration = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          setWaitingWorker(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          watchInstalling(reg.installing);
        });
      })
      .catch(() => {
        // Service worker unavailable (e.g. insecure non-localhost HTTP).
      });

    return () => {
      active = false;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  if (!waitingWorker || dismissed) {
    return null;
  }

  return (
    <div className="kb-sw-banner" role="region" aria-label="App update available">
      <span>A new version of Krikbuzz Live is ready.</span>
      <div className="kb-away-banner-actions">
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            waitingWorker.postMessage({ type: 'SKIP_WAITING' });
          }}
        >
          Update now
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setDismissed(true);
          }}
        >
          Later
        </Button>
      </div>
    </div>
  );
}

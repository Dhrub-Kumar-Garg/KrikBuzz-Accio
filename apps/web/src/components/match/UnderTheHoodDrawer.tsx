'use client';

import { useEffect, useRef, useState } from 'react';
import type { StatsResponse } from '@krikbuzz/shared';
import { Button } from '@/components/ui';
import { getApiBaseUrl } from '@/lib/env';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

export function UnderTheHoodDrawer() {
  const {
    connectionState,
    liveLastSeq,
    lastDeliveryDelayMs,
    simulatingOfflineUntilMs,
    simulateLostNetwork,
  } = useMatch();
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [countdownSec, setCountdownSec] = useState<number>(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      const focusTimer = window.setTimeout(() => {
        closeBtnRef.current?.focus();
      }, 0);
      return () => {
        window.clearTimeout(focusTimer);
      };
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus();
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;

    const loadStats = async (): Promise<void> => {
      try {
        const res = await api.getStats();
        if (active) setStats(res);
      } catch {
        if (active) setStats(null);
      }
    };

    const calibrateClock = async (): Promise<void> => {
      try {
        const t0 = Date.now();
        const res = await fetch(`${getApiBaseUrl()}/api/health`, { cache: 'no-store' });
        const t1 = Date.now();
        const header = res.headers.get('x-server-time-ms');
        if (header && /^\d+$/.test(header.trim())) {
          const offset = Number(header.trim()) - (t0 + t1) / 2;
          if (active) setClockOffsetMs(Math.round(offset));
        }
      } catch {
        // Leave offset at 0 if health header is unreachable.
      }
    };

    void calibrateClock();
    void loadStats();
    const timer = window.setInterval(() => {
      void loadStats();
    }, 5000);

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, api]);

  useEffect(() => {
    if (simulatingOfflineUntilMs === null) {
      setCountdownSec(0);
      return;
    }
    const update = (): void => {
      const rem = Math.max(0, Math.ceil((simulatingOfflineUntilMs - Date.now()) / 1000));
      setCountdownSec(rem);
    };
    update();
    const timer = window.setInterval(update, 250);
    return () => {
      window.clearInterval(timer);
    };
  }, [simulatingOfflineUntilMs]);

  const delayDisplay =
    lastDeliveryDelayMs === null
      ? '—'
      : `${String(Math.max(0, Math.round(lastDeliveryDelayMs + clockOffsetMs)))} ms`;

  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls="kb-hood-drawer"
        onClick={() => {
          setOpen((prev) => !prev);
        }}
      >
        Under the hood
      </Button>

      {open ? (
        <aside
          id="kb-hood-drawer"
          className="kb-hood-drawer"
          role="dialog"
          aria-modal="false"
          aria-labelledby="kb-hood-title"
        >
          <div className="kb-modal-head">
            <h2 id="kb-hood-title" className="kb-section-title">
              Under the hood
            </h2>
            <Button
              ref={closeBtnRef}
              variant="ghost"
              size="sm"
              aria-label="Close diagnostics drawer"
              onClick={() => {
                setOpen(false);
              }}
            >
              Close
            </Button>
          </div>

          <div className="kb-hood-grid">
            <div>
              <span className="kb-hood-label">Connection</span>
              <span className="kb-hood-value">{connectionState}</span>
            </div>
            <div>
              <span className="kb-hood-label">Last seq</span>
              <span className="kb-hood-value">{liveLastSeq}</span>
            </div>
            <div>
              <span className="kb-hood-label">Delivery delay</span>
              <span className="kb-hood-value">{delayDisplay}</span>
            </div>
            <div>
              <span className="kb-hood-label">Connected fans</span>
              <span className="kb-hood-value">{stats ? stats.connectedClients : '—'}</span>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <span className="kb-hood-label">Serving instance</span>
              <span className="kb-hood-value">{stats ? stats.instanceId : '—'}</span>
            </div>
          </div>

          <Button
            variant="danger"
            size="sm"
            disabled={simulatingOfflineUntilMs !== null}
            onClick={() => {
              simulateLostNetwork(10_000);
            }}
          >
            {simulatingOfflineUntilMs !== null
              ? `Reconnecting in ${String(countdownSec)}s...`
              : 'Simulate lost network (10s)'}
          </Button>
        </aside>
      ) : null}
    </>
  );
}

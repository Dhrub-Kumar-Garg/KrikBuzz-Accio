'use client';

import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui';
import { getApiBaseUrl } from '@/lib/env';
import { useAuth } from '@/providers/AuthProvider';

const publicKeyResponseSchema = z.object({
  enabled: z.boolean(),
  publicKey: z.string().nullable(),
});

const statusResponseSchema = z.object({
  subscribed: z.boolean(),
  count: z.number().int().nonnegative(),
});

const testResponseSchema = z.object({
  sent: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});

function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

/**
 * Strictly opt-in by button click only — never requests Notification permission on page load.
 */
export function PushAlertsButton() {
  const { user, token, openAuthDialog } = useAuth();
  const [supported, setSupported] = useState(true);
  const [vapidKey, setVapidKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apiBase = getApiBaseUrl();

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setSupported(false);
      return;
    }

    let active = true;
    void fetch(`${apiBase}/api/push/public-key`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (!active || json === null) return;
        const parsed = publicKeyResponseSchema.safeParse(json);
        if (parsed.success && parsed.data.enabled && parsed.data.publicKey) {
          setVapidKey(parsed.data.publicKey);
        } else {
          setVapidKey(null);
        }
      })
      .catch(() => {
        if (active) setVapidKey(null);
      });

    return () => {
      active = false;
    };
  }, [apiBase]);

  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!token || !supported) {
      setSubscribed(false);
      return;
    }
    try {
      const res = await fetch(`${apiBase}/api/push/status`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const parsed = statusResponseSchema.safeParse((await res.json()) as unknown);
      if (parsed.success) {
        setSubscribed(parsed.data.subscribed);
      }
    } catch {
      // Leave current state on transient failure.
    }
  }, [apiBase, token, supported]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleEnable = async (): Promise<void> => {
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    if (!vapidKey) {
      setError('Push alerts are not configured on this server.');
      return;
    }

    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setError('Notification permission denied.');
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        }));

      const json = subscription.toJSON();
      const p256dh = json.keys?.['p256dh'];
      const auth = json.keys?.['auth'];
      if (!json.endpoint || !p256dh || !auth) {
        setError('Browser did not return valid push keys.');
        return;
      }

      const res = await fetch(`${apiBase}/api/push/subscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: { p256dh, auth },
        }),
      });
      if (!res.ok) {
        setError(`Failed to save alert subscription (HTTP ${String(res.status)}).`);
        return;
      }
      setSubscribed(true);
      setFeedback('Wicket alerts enabled.');
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : '';
      if (/push service error/i.test(raw)) {
        setError(
          'Push service unavailable in this browser or network (common in Brave unless Google Push is enabled, Incognito, or blocked DNS/VPN). Try Google Chrome.',
        );
      } else {
        setError(raw.length > 0 ? raw : 'Unable to enable push alerts.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnsubscribe = async (): Promise<void> => {
    if (!token) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      const endpoint = sub?.endpoint ?? null;
      if (sub) {
        await sub.unsubscribe().catch(() => false);
      }
      if (endpoint) {
        await fetch(`${apiBase}/api/push/subscribe`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ endpoint }),
        });
      }
      setSubscribed(false);
      setFeedback('Wicket alerts disabled.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to unsubscribe.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async (): Promise<void> => {
    if (!token) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/push/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setError(`Test alert failed (HTTP ${String(res.status)}).`);
        return;
      }
      const parsed = testResponseSchema.safeParse((await res.json()) as unknown);
      if (parsed.success) {
        setFeedback(`Test sent: ${String(parsed.data.sent)} delivered.`);
        if (parsed.data.removed > 0 && parsed.data.sent === 0) {
          setSubscribed(false);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to send test alert.');
    } finally {
      setBusy(false);
    }
  };

  if (!supported) {
    return <span className="kb-section-meta">Wicket alerts unsupported in this browser</span>;
  }

  if (!vapidKey) {
    return null;
  }

  return (
    <div
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}
      role="group"
      aria-label="Wicket push alerts"
    >
      {subscribed && user ? (
        <>
          <Button
            variant="secondary"
            size="sm"
            loading={busy}
            onClick={() => {
              void handleSendTest();
            }}
          >
            Send test
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void handleUnsubscribe();
            }}
          >
            Unsubscribe
          </Button>
        </>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          loading={busy}
          onClick={() => {
            void handleEnable();
          }}
        >
          Wicket alerts
        </Button>
      )}
      {feedback ? (
        <span style={{ fontSize: '11px', color: 'var(--green-text)', fontWeight: 600 }}>
          {feedback}
        </span>
      ) : null}
      {error ? (
        <span role="alert" style={{ fontSize: '11px', color: 'var(--red-text)' }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

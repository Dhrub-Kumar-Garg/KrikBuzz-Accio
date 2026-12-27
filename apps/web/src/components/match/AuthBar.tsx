'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { Badge, Button, ErrorNotice, Input, Tabs, type TabItem } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth, type AuthDialogMode } from '@/providers/AuthProvider';

const AUTH_TABS: readonly TabItem[] = [
  { id: 'login', label: 'Log in' },
  { id: 'signup', label: 'Sign up' },
];

export function AuthBar() {
  const {
    status,
    user,
    authDialogOpen,
    authDialogMode,
    openAuthDialog,
    closeAuthDialog,
    login,
    signup,
    logout,
  } = useAuth();
  const [mode, setMode] = useState<AuthDialogMode>(authDialogMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (authDialogOpen) {
      setMode(authDialogMode);
      setError(null);
      wasOpenRef.current = true;
      const focusTimer = window.setTimeout(() => {
        const firstInput = dialogRef.current?.querySelector<HTMLInputElement>('input');
        firstInput?.focus();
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
  }, [authDialogOpen, authDialogMode]);

  useEffect(() => {
    if (!authDialogOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAuthDialog();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [authDialogOpen, closeAuthDialog]);

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [
      ...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex="0"]',
      ),
    ];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'login') {
        await login({ email: email.trim(), password });
      } else {
        await signup({ name: name.trim(), email: email.trim(), password });
      }
      setPassword('');
      closeAuthDialog();
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Authentication failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mc-topbar-actions">
      {status === 'authenticated' && user ? (
        <>
          <span style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
            <strong style={{ color: 'var(--ink)' }}>{user.name}</strong>
          </span>
          {user.role === 'admin' ? <Badge tone="solid-green">Admin</Badge> : null}
          <Button variant="secondary" size="sm" onClick={logout}>
            Log out
          </Button>
        </>
      ) : (
        <Button
          ref={triggerRef}
          variant="secondary"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={authDialogOpen}
          onClick={() => {
            openAuthDialog('login');
          }}
        >
          Sign in
        </Button>
      )}

      {authDialogOpen ? (
        <div
          className="kb-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeAuthDialog();
            }
          }}
        >
          <div
            ref={dialogRef}
            className="kb-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kb-auth-dialog-title"
            onKeyDown={handleDialogKeyDown}
          >
            <div className="kb-modal-head">
              <h2 id="kb-auth-dialog-title" className="kb-modal-title">
                {mode === 'login' ? 'Log in to Krikbuzz Live' : 'Create a fan account'}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Close sign in dialog"
                onClick={closeAuthDialog}
              >
                Close
              </Button>
            </div>

            <Tabs
              idPrefix="auth-modal"
              items={AUTH_TABS}
              activeId={mode}
              onChange={(nextId) => {
                const nextMode: AuthDialogMode = nextId === 'signup' ? 'signup' : 'login';
                setMode(nextMode);
                setError(null);
              }}
              ariaLabel="Authentication mode"
            />

            <form
              id={`auth-modal-panel-${mode}`}
              role="tabpanel"
              aria-labelledby={`auth-modal-tab-${mode}`}
              onSubmit={(event) => {
                void handleSubmit(event);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
            >
              {mode === 'signup' ? (
                <Input
                  id="kb-auth-name"
                  label="Name"
                  autoComplete="name"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                />
              ) : null}
              <Input
                id="kb-auth-email"
                label="Email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                }}
              />
              <Input
                id="kb-auth-password"
                label="Password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={8}
                required
                {...(mode === 'signup' ? { hint: 'Minimum 8 characters.' } : {})}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
              {error ? <ErrorNotice title="Authentication error" message={error} /> : null}
              <Button type="submit" variant="primary" size="md" loading={submitting}>
                {mode === 'login' ? 'Log in' : 'Create account'}
              </Button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

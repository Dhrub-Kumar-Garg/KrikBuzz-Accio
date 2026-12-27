'use client';

import { useState, type SyntheticEvent } from 'react';
import { Badge, Button, ErrorNotice, Input } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';

export function AuthBar() {
  const { status, user, login, signup, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setOpen(false);
      setPassword('');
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

  if (status === 'authenticated' && user) {
    return (
      <div className="mc-topbar-actions">
        <span style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
          <strong style={{ color: 'var(--ink)' }}>{user.name}</strong>
        </span>
        {user.role === 'admin' ? <Badge tone="solid-green">Admin</Badge> : null}
        <Button variant="secondary" size="sm" onClick={logout}>
          Log out
        </Button>
      </div>
    );
  }

  return (
    <div className="kb-auth-anchor">
      <div className="mc-topbar-actions">
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={open}
          onClick={() => {
            setOpen((prev) => !prev);
            setError(null);
          }}
        >
          {open ? 'Close' : 'Sign in'}
        </Button>
      </div>

      {open ? (
        <div className="kb-auth-drawer" role="dialog" aria-label="Account sign in">
          <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}>
            <Button
              variant={mode === 'login' ? 'primary' : 'ghost'}
              size="sm"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              Log in
            </Button>
            <Button
              variant={mode === 'signup' ? 'primary' : 'ghost'}
              size="sm"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
            >
              Sign up
            </Button>
          </div>

          <form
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
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
            {error ? <ErrorNotice title="Auth error" message={error} /> : null}
            <Button type="submit" variant="primary" size="sm" loading={submitting}>
              {mode === 'login' ? 'Log in' : 'Create account'}
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

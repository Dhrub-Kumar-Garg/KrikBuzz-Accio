import type { ReactNode } from 'react';

export type BadgeTone =
  | 'neutral'
  | 'live'
  | 'connecting'
  | 'reconnecting'
  | 'offline'
  | 'danger'
  | 'solid-green'
  | 'solid-red';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function Badge({ tone = 'neutral', dot = false, children, className }: BadgeProps) {
  const classes = ['kb-badge', tone !== 'neutral' ? `kb-badge--${tone}` : '', className]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes}>
      {dot ? <span className="kb-status-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

const CONNECTION_LABELS: Record<ConnectionState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

export interface ConnectionIndicatorProps {
  state: ConnectionState;
  label?: string;
}

export function ConnectionIndicator({ state, label }: ConnectionIndicatorProps) {
  return (
    <span role="status" aria-live="polite">
      <Badge tone={state} dot>
        {label ?? CONNECTION_LABELS[state]}
      </Badge>
    </span>
  );
}

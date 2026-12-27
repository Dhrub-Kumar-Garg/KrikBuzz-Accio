import type { ReactNode } from 'react';

export interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="kb-empty">
      <p className="kb-empty-title">{title}</p>
      <p className="kb-empty-body">{description}</p>
      {action ? <div style={{ marginTop: 'var(--space-3)' }}>{action}</div> : null}
    </div>
  );
}

export interface ErrorNoticeProps {
  title: string;
  message: string;
  action?: ReactNode;
}

export function ErrorNotice({ title, message, action }: ErrorNoticeProps) {
  return (
    <div className="kb-error" role="alert">
      <div>
        <p className="kb-error-title">{title}</p>
        <p className="kb-error-body">{message}</p>
      </div>
      {action}
    </div>
  );
}

export interface SkeletonProps {
  width?: string;
  height?: string;
  ariaLabel?: string;
}

export function Skeleton({ width = '100%', height = '16px', ariaLabel }: SkeletonProps) {
  return (
    <>
      {ariaLabel ? <span className="sr-only">{ariaLabel}</span> : null}
      <span className="kb-skeleton" style={{ width, height }} aria-hidden="true" />
    </>
  );
}

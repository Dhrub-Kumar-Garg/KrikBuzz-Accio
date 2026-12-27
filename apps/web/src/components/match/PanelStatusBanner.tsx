'use client';

import { Button, ErrorNotice } from '@/components/ui';
import { formatOfflineUpdatedLabel } from '@/lib/offlineCache';
import { useMatch } from '@/providers/MatchProvider';

export interface PanelStatusBannerProps {
  /** Optional panel-specific error message (e.g. failed fetch or submit). */
  panelError?: string | null;
  onRetry?: () => void;
  showConnectionBanner?: boolean;
}

/**
 * Shared reconnecting/offline and error-with-retry states across match panels.
 */
export function PanelStatusBanner({
  panelError = null,
  onRetry,
  showConnectionBanner = true,
}: PanelStatusBannerProps) {
  const { connectionState, isShowingCachedData, cachedAtIso, lastError, retryConnection } =
    useMatch();
  const handleRetry = onRetry ?? retryConnection;
  const offlineOrCached = isShowingCachedData || connectionState === 'offline';

  return (
    <>
      {showConnectionBanner && (offlineOrCached || connectionState === 'reconnecting') ? (
        <div
          className="kb-tv-sync-notice"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-2)',
          }}
        >
          <span>
            {offlineOrCached
              ? `${formatOfflineUpdatedLabel(cachedAtIso)}. Cached data is not live.`
              : 'Reconnecting to live stream…'}
            {!offlineOrCached && lastError ? ` ${lastError}.` : ''}
          </span>
          <Button variant="secondary" size="sm" onClick={handleRetry}>
            Retry
          </Button>
        </div>
      ) : null}

      {panelError ? (
        <ErrorNotice
          title="Unable to update"
          message={panelError}
          action={
            <Button variant="secondary" size="sm" onClick={handleRetry}>
              Retry
            </Button>
          }
        />
      ) : null}
    </>
  );
}

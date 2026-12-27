'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  PREDICTION_BUCKET_ORDER,
  type Innings,
  type Prediction,
  type PredictionBucket,
  type PredictionDistributionResponse,
} from '@krikbuzz/shared';
import { Button, ErrorNotice, SectionHeader, Skeleton } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { computeFanCallSplit } from '@/lib/insightsHelpers';
import { computeCyclePredictionPoints, derivePredictionDisplayStatus } from '@/lib/panelHelpers';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

function computeNextPredictableOver(
  currentInnings: Innings,
  currentOver: number,
  totalOvers: number,
  hasBallInCurrentOver: boolean,
): { innings: Innings; over: number } | null {
  if (!hasBallInCurrentOver) {
    return { innings: currentInnings, over: currentOver };
  }
  if (currentOver < totalOvers) {
    return { innings: currentInnings, over: currentOver + 1 };
  }
  if (currentInnings === 1) {
    return { innings: 2, over: 1 };
  }
  return null;
}

export function PredictionsPanel() {
  const {
    match,
    balls,
    snapshotLoaded,
    lastOverScored,
    tvDelaySeconds,
    setTvDelaySeconds,
    isRewinding,
    exitRewind,
  } = useMatch();
  const { user, token, api, openAuthDialog } = useAuth();
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [loadingMine, setLoadingMine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [distribution, setDistribution] = useState<PredictionDistributionResponse | null>(null);
  const segmentRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isTvDelayed = tvDelaySeconds > 0;
  const isPredictionPaused = isTvDelayed || isRewinding;

  const hasBallInCurrentOver = useMemo(() => {
    if (!match) return false;
    return balls.some((b) => b.innings === match.currentInnings && b.over === match.currentOver);
  }, [balls, match]);

  const targetOver = useMemo(() => {
    if (!match) return null;
    return computeNextPredictableOver(
      match.currentInnings,
      match.currentOver,
      match.totalOvers,
      hasBallInCurrentOver,
    );
  }, [match, hasBallInCurrentOver]);

  const loadMine = useCallback(async (): Promise<void> => {
    if (!match || !token) {
      setMyPredictions([]);
      setHistoryError(null);
      setLoadingMine(false);
      return;
    }
    try {
      setLoadingMine(true);
      setHistoryError(null);
      const res = await api.getMyPredictions(match.id, { token });
      setMyPredictions(
        res.predictions
          .filter((p) => p.cycle === match.cycle)
          .sort((a, b) => (a.innings !== b.innings ? b.innings - a.innings : b.over - a.over)),
      );
    } catch (err: unknown) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to load predictions.');
    } finally {
      setLoadingMine(false);
    }
  }, [api, match, token]);

  const loadDistribution = useCallback(async (): Promise<void> => {
    if (!match || !hasBallInCurrentOver) return;
    try {
      const res = await api.getPredictionDistribution(match.id, {
        innings: match.currentInnings,
        over: match.currentOver,
      });
      setDistribution(res);
    } catch {
      // Server returns 403 until over is locked.
    }
  }, [api, match, hasBallInCurrentOver]);

  useEffect(() => {
    void loadMine();
  }, [loadMine, lastOverScored?.over, match?.cycle]);

  useEffect(() => {
    void loadDistribution();
  }, [loadDistribution, lastOverScored?.over, match?.currentOver, hasBallInCurrentOver]);

  const existingForTarget = useMemo(() => {
    if (!targetOver) return null;
    return (
      myPredictions.find((p) => p.innings === targetOver.innings && p.over === targetOver.over) ??
      null
    );
  }, [myPredictions, targetOver]);

  const totalCyclePoints = useMemo(
    () => computeCyclePredictionPoints(myPredictions),
    [myPredictions],
  );

  const fanCallSplit = useMemo(() => computeFanCallSplit(distribution), [distribution]);

  const handleSegmentKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>): void => {
    const count = PREDICTION_BUCKET_ORDER.length;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIdx = (index + 1) % count;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIdx = (index - 1 + count) % count;
    }
    if (nextIdx === null) return;
    const nextBucket = PREDICTION_BUCKET_ORDER[nextIdx];
    if (!nextBucket) return;
    event.preventDefault();
    setSelectedBucket(nextBucket);
    segmentRefs.current[nextIdx]?.focus();
  };

  const handleSubmit = async (): Promise<void> => {
    if (!match || !targetOver || isPredictionPaused) return;
    if (!user || !token) {
      openAuthDialog('login');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await api.createPrediction(
        match.id,
        {
          innings: targetOver.innings,
          over: targetOver.over,
          bucket: selectedBucket,
        },
        { token },
      );
      setNotice(
        `Saved ${selectedBucket} for Inn ${String(targetOver.innings)}, Over ${String(targetOver.over)}.`,
      );
      await loadMine();
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to submit prediction.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!snapshotLoaded || !match) {
    return (
      <section
        className="kb-panel"
        aria-label="Over predictions"
        aria-busy="true"
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
      >
        <SectionHeader title="Predictions" action={<Skeleton width="52px" height="18px" />} />
        <PanelStatusBanner panelError={historyError} onRetry={() => void loadMine()} />
        <span className="sr-only">Loading predictions</span>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-2)',
          }}
        >
          <Skeleton width="48%" height="20px" />
          <Skeleton width="32%" height="14px" />
        </div>
        <Skeleton width="100%" height="36px" />
        <Skeleton width="100%" height="32px" />
        <div
          style={{
            borderTop: 'var(--hairline)',
            paddingTop: 'var(--space-2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
          }}
        >
          <Skeleton width="40%" height="14px" />
          <Skeleton width="85%" height="12px" />
        </div>
      </section>
    );
  }

  const activePickStatus = existingForTarget
    ? derivePredictionDisplayStatus(existingForTarget, balls)
    : targetOver
      ? 'open'
      : 'locked';

  return (
    <section
      className="kb-panel"
      aria-label="Over predictions"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader
        title="Predictions"
        action={
          <span className={`kb-pred-status kb-pred-status--${activePickStatus}`}>
            {activePickStatus}
          </span>
        }
      />
      <PanelStatusBanner panelError={historyError} onRetry={() => void loadMine()} />

      {isRewinding ? (
        <div className="kb-tv-sync-notice">
          Predictions are disabled while rewound so picks cannot trail live play.{' '}
          <button
            type="button"
            className="kb-chip-btn"
            style={{ marginLeft: '4px' }}
            onClick={exitRewind}
          >
            Back to live
          </button>
        </div>
      ) : isTvDelayed ? (
        <div className="kb-tv-sync-notice">
          Predictions are disabled while TV sync delay ({tvDelaySeconds}s) is active so picks cannot
          trail live play.{' '}
          <button
            type="button"
            className="kb-chip-btn"
            style={{ marginLeft: '4px' }}
            onClick={() => {
              setTvDelaySeconds(0);
            }}
          >
            Switch to Live
          </button>
        </div>
      ) : null}

      {!targetOver ? (
        <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
          All overs in this cycle are closed for prediction.
        </p>
      ) : (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
            }}
          >
            <span className="font-mono" style={{ fontSize: '16px', fontWeight: 700 }}>
              Inn {targetOver.innings} · Over {targetOver.over}
            </span>
            <span style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
              Exact 10 · Adjacent 3
            </span>
          </div>

          <div
            className="kb-segmented"
            role="radiogroup"
            aria-label={`Run bucket for innings ${String(targetOver.innings)} over ${String(targetOver.over)}`}
          >
            {PREDICTION_BUCKET_ORDER.map((bucket, idx) => {
              const selected = (existingForTarget?.bucket ?? selectedBucket) === bucket;
              return (
                <button
                  key={bucket}
                  ref={(el) => {
                    segmentRefs.current[idx] = el;
                  }}
                  type="button"
                  role="radio"
                  className="kb-segment"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  disabled={existingForTarget !== null || submitting || isPredictionPaused}
                  onClick={() => {
                    setSelectedBucket(bucket);
                  }}
                  onKeyDown={(event) => {
                    handleSegmentKeyDown(idx, event);
                  }}
                >
                  {bucket}
                </button>
              );
            })}
          </div>

          {existingForTarget ? (
            <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
              Your pick: <strong className="font-mono">{existingForTarget.bucket}</strong> (
              {activePickStatus})
            </p>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={isPredictionPaused}
              onClick={() => {
                void handleSubmit();
              }}
            >
              {isRewinding
                ? 'Disabled (Rewind active)'
                : isTvDelayed
                  ? `Disabled (${String(tvDelaySeconds)}s delay)`
                  : user
                    ? `Predict ${selectedBucket}`
                    : 'Sign in to predict'}
            </Button>
          )}
        </>
      )}

      {notice ? (
        <p style={{ fontSize: '12px', color: 'var(--green-text)', fontWeight: 600 }}>{notice}</p>
      ) : null}
      {error ? (
        <ErrorNotice
          title="Prediction error"
          message={error}
          action={
            <Button variant="secondary" size="sm" onClick={() => void handleSubmit()}>
              Retry
            </Button>
          }
        />
      ) : null}

      <div
        style={{
          borderTop: 'var(--hairline)',
          paddingTop: 'var(--space-2)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-1)',
        }}
        role="region"
        aria-label="Fan call prediction split"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="kb-stat-label">
            Fan call
            {distribution && hasBallInCurrentOver
              ? ` · Over ${String(distribution.over)} (${String(distribution.total)})`
              : ''}
          </span>
          <span
            className={`kb-pred-status kb-pred-status--${hasBallInCurrentOver ? 'locked' : 'open'}`}
          >
            {hasBallInCurrentOver ? 'locked' : 'pending'}
          </span>
        </div>

        {!hasBallInCurrentOver ? (
          <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
            Prediction split is revealed once the first ball of the over locks picks.
          </p>
        ) : distribution && distribution.total > 0 ? (
          fanCallSplit.map((item) => (
            <div key={item.bucket} className="kb-dist-row">
              <span>{item.bucket}</span>
              <div className="kb-dist-track" aria-hidden="true">
                <div className="kb-dist-fill" style={{ width: `${String(item.pct)}%` }} />
              </div>
              <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{item.pct}%</span>
            </div>
          ))
        ) : (
          <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
            No fan predictions were placed for this over.
          </p>
        )}
      </div>

      {user ? (
        <div
          style={{
            borderTop: 'var(--hairline)',
            paddingTop: 'var(--space-2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
            <span className="kb-stat-label">Points history</span>
            <span
              className="font-mono"
              style={{ fontSize: '12px', fontWeight: 700, color: 'var(--green-text)' }}
            >
              {totalCyclePoints} pts
            </span>
          </div>
          {loadingMine && myPredictions.length === 0 ? (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
              aria-busy="true"
            >
              <span className="sr-only">Loading prediction history</span>
              <Skeleton width="100%" height="18px" />
              <Skeleton width="80%" height="18px" />
            </div>
          ) : myPredictions.length === 0 ? (
            <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
              No predictions submitted in this cycle yet.
            </p>
          ) : (
            <div className="kb-table-wrap">
              <table className="kb-table kb-table--compact">
                <caption className="sr-only">Your prediction history for this cycle</caption>
                <thead>
                  <tr>
                    <th scope="col">Inn.Ov</th>
                    <th scope="col">Pick</th>
                    <th scope="col">Actual</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="is-num">
                      Pts
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {myPredictions.map((pred) => {
                    const displayStatus = derivePredictionDisplayStatus(pred, balls);
                    return (
                      <tr key={pred.id}>
                        <td className="font-mono">
                          {pred.innings}.{pred.over}
                        </td>
                        <td className="font-mono">{pred.bucket}</td>
                        <td className="font-mono">{pred.actualBucket ?? '—'}</td>
                        <td>
                          <span className={`kb-pred-status kb-pred-status--${displayStatus}`}>
                            {displayStatus}
                          </span>
                        </td>
                        <td
                          className="is-num"
                          style={{
                            fontWeight: 700,
                            color:
                              pred.status === 'scored' && (pred.points ?? 0) > 0
                                ? 'var(--green-text)'
                                : undefined,
                          }}
                        >
                          {pred.status === 'scored'
                            ? `+${String(pred.points ?? 0)}`
                            : pred.status === 'void'
                              ? '0'
                              : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

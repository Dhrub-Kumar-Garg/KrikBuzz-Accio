'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PREDICTION_BUCKET_ORDER,
  type Innings,
  type Prediction,
  type PredictionBucket,
  type PredictionDistributionResponse,
} from '@krikbuzz/shared';
import { Badge, Button, ErrorNotice, SectionHeader } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';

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
  const { match, balls, lastOverScored } = useMatch();
  const { user, token, api } = useAuth();
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [distribution, setDistribution] = useState<PredictionDistributionResponse | null>(null);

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
      return;
    }
    try {
      const res = await api.getMyPredictions(match.id, { token });
      setMyPredictions(res.predictions.filter((p) => p.cycle === match.cycle));
    } catch {
      // Keep previous list on transient error.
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
      // Distribution returns 403 until over is locked.
    }
  }, [api, match, hasBallInCurrentOver]);

  useEffect(() => {
    void loadMine();
  }, [loadMine, lastOverScored?.over, match?.cycle]);

  useEffect(() => {
    void loadDistribution();
  }, [loadDistribution, lastOverScored?.over, match?.currentOver]);

  const existingForTarget = useMemo(() => {
    if (!targetOver) return null;
    return (
      myPredictions.find((p) => p.innings === targetOver.innings && p.over === targetOver.over) ??
      null
    );
  }, [myPredictions, targetOver]);

  const handleSubmit = async (): Promise<void> => {
    if (!match || !targetOver) return;
    if (!user || !token) {
      setError('Sign in to lock a prediction.');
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
        `Locked ${selectedBucket} for Innings ${String(targetOver.innings)}, Over ${String(targetOver.over)}.`,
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

  return (
    <section
      className="kb-panel"
      aria-label="Over predictions"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader
        title="Predictions"
        meta={
          targetOver
            ? `Inn ${String(targetOver.innings)} · Over ${String(targetOver.over)}`
            : 'Locked'
        }
      />

      {!targetOver ? (
        <p style={{ fontSize: '13px', color: 'var(--ink-secondary)' }}>
          All overs in this cycle are closed for prediction.
        </p>
      ) : (
        <>
          <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
            Predict total runs in Innings {targetOver.innings}, Over {targetOver.over}. Exact: 10
            pts, adjacent: 3 pts.
          </p>

          <div className="kb-bucket-grid" role="group" aria-label="Prediction run buckets">
            {PREDICTION_BUCKET_ORDER.map((bucket) => {
              const active = (existingForTarget?.bucket ?? selectedBucket) === bucket;
              return (
                <Button
                  key={bucket}
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={existingForTarget !== null || submitting}
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedBucket(bucket);
                  }}
                >
                  {bucket}
                </Button>
              );
            })}
          </div>

          {existingForTarget ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-2)',
              }}
            >
              <span style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                Your pick: <strong className="font-mono">{existingForTarget.bucket}</strong>
              </span>
              <Badge tone="live">{existingForTarget.status}</Badge>
            </div>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              onClick={() => {
                void handleSubmit();
              }}
            >
              {user ? 'Lock prediction' : 'Sign in to predict'}
            </Button>
          )}
        </>
      )}

      {notice ? (
        <p role="status" style={{ fontSize: '12px', color: 'var(--green-text)', fontWeight: 600 }}>
          {notice}
        </p>
      ) : null}
      {error ? <ErrorNotice title="Prediction error" message={error} /> : null}

      {distribution && distribution.total > 0 ? (
        <div style={{ borderTop: 'var(--hairline)', paddingTop: 'var(--space-2)' }}>
          <p className="kb-stat-label" style={{ marginBottom: 'var(--space-1)' }}>
            Over {distribution.over} crowd picks ({distribution.total})
          </p>
          <div className="kb-bucket-grid">
            {PREDICTION_BUCKET_ORDER.map((bucket) => (
              <div key={bucket} className="font-mono" style={{ fontSize: '12px' }}>
                {bucket}: <strong>{distribution.counts[bucket]}</strong>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {lastOverScored ? (
        <p
          style={{
            fontSize: '12px',
            color: 'var(--ink-secondary)',
            borderTop: 'var(--hairline)',
            paddingTop: 'var(--space-2)',
          }}
        >
          Last scored: Inn {lastOverScored.innings}, Over {lastOverScored.over} (
          <span className="font-mono">{lastOverScored.totalRuns}</span> runs
          {lastOverScored.actualBucket ? `, ${lastOverScored.actualBucket}` : ', void'})
        </p>
      ) : null}
    </section>
  );
}

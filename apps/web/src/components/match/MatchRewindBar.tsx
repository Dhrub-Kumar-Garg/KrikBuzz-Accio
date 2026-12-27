'use client';

import { useMemo } from 'react';
import { Button } from '@/components/ui';
import { computeRewindJumpTargets, formatRewindPointLabel } from '@/lib/rewindHelpers';
import { useMatch } from '@/providers/MatchProvider';

/**
 * Editorial match-rewind scrubber over the current cycle.
 * Keeps the WebSocket receiving live while recomputing scoreboard, scorecard, and feed up to `rewindSeq`.
 */
export function MatchRewindBar() {
  const {
    liveBalls,
    isRewinding,
    rewindSeq,
    newBallsWhileRewound,
    setRewindSeq,
    exitRewind,
    snapshotLoaded,
  } = useMatch();

  const targets = useMemo(() => computeRewindJumpTargets(liveBalls), [liveBalls]);
  const maxIndex = Math.max(0, liveBalls.length - 1);
  const activeIndex = useMemo(() => {
    if (!isRewinding || rewindSeq === null) {
      return maxIndex;
    }
    const idx = liveBalls.findIndex((b) => b.seq === rewindSeq);
    return idx >= 0 ? idx : maxIndex;
  }, [isRewinding, rewindSeq, liveBalls, maxIndex]);

  if (!snapshotLoaded || liveBalls.length < 2) {
    return null;
  }

  const activeBall = liveBalls[activeIndex] ?? liveBalls[maxIndex];
  const selectedOverSeq = targets.overs.find((item) => item.seq === activeBall?.seq)?.seq ?? '';
  const selectedWicketSeq = targets.wickets.find((item) => item.seq === activeBall?.seq)?.seq ?? '';

  const handleSliderChange = (nextIndex: number): void => {
    if (nextIndex >= maxIndex) {
      exitRewind();
      return;
    }
    const chosen = liveBalls[nextIndex];
    if (chosen) {
      setRewindSeq(chosen.seq);
    }
  };

  return (
    <section
      className={isRewinding ? 'kb-rewind-bar kb-rewind-bar--active' : 'kb-rewind-bar'}
      aria-label="Match rewind"
    >
      <div className="kb-rewind-head">
        <div className="kb-rewind-meta">
          <span className={isRewinding ? 'kb-rewind-badge' : 'kb-stat-label'}>
            {isRewinding ? 'Rewind' : 'Match rewind'}
          </span>
          {activeBall ? (
            <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
              {formatRewindPointLabel(activeBall)}
              {isRewinding && newBallsWhileRewound > 0
                ? ` · +${String(newBallsWhileRewound)} live`
                : ''}
            </span>
          ) : null}
        </div>

        {isRewinding ? (
          <Button variant="primary" size="sm" onClick={exitRewind}>
            Back to live
            {newBallsWhileRewound > 0 ? ` (${String(newBallsWhileRewound)})` : ''}
          </Button>
        ) : (
          <span className="font-mono" style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
            Ball {String(liveBalls.length)} / {String(liveBalls.length)}
          </span>
        )}
      </div>

      <div className="kb-rewind-slider-wrap">
        <label htmlFor="kb-rewind-slider" className="sr-only">
          Rewind delivery slider
        </label>
        <input
          id="kb-rewind-slider"
          type="range"
          min={0}
          max={maxIndex}
          step={1}
          value={activeIndex}
          className="kb-rewind-slider"
          aria-valuetext={
            activeBall
              ? `${isRewinding ? 'Rewind: ' : 'Live: '}${formatRewindPointLabel(activeBall)}`
              : undefined
          }
          onChange={(event) => {
            handleSliderChange(Number(event.target.value));
          }}
        />
      </div>

      <div className="kb-rewind-controls">
        <div className="kb-rewind-select-group">
          <label htmlFor="kb-rewind-over" className="kb-stat-label">
            Jump to over
          </label>
          <select
            id="kb-rewind-over"
            className="kb-rewind-select"
            value={selectedOverSeq === '' ? '' : String(selectedOverSeq)}
            onChange={(event) => {
              const raw = event.target.value;
              if (!raw) return;
              const seq = Number(raw);
              if (Number.isFinite(seq)) {
                setRewindSeq(seq);
              }
            }}
          >
            <option value="">Select over…</option>
            {targets.overs.map((item) => (
              <option key={item.seq} value={String(item.seq)}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="kb-rewind-select-group">
          <label htmlFor="kb-rewind-wicket" className="kb-stat-label">
            Jump to wicket
          </label>
          <select
            id="kb-rewind-wicket"
            className="kb-rewind-select"
            disabled={targets.wickets.length === 0}
            value={selectedWicketSeq === '' ? '' : String(selectedWicketSeq)}
            onChange={(event) => {
              const raw = event.target.value;
              if (!raw) return;
              const seq = Number(raw);
              if (Number.isFinite(seq)) {
                setRewindSeq(seq);
              }
            }}
          >
            <option value="">
              {targets.wickets.length === 0 ? 'No wickets yet' : 'Select wicket…'}
            </option>
            {targets.wickets.map((item) => (
              <option key={item.seq} value={String(item.seq)}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </section>
  );
}

'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, EmptyState, OutcomeChip, SectionHeader, Skeleton } from '@/components/ui';
import {
  computeCommentaryFeedView,
  computeEndOfOverSummaries,
  formatBallLabel,
  formatBallOutcomeAriaLabel,
  formatBallOutcomeChip,
  formatBallSummaryLine,
} from '@/lib/matchFormat';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

export interface CommentaryPanelProps {
  highlightSeq?: number | null;
}

export function CommentaryPanel({ highlightSeq = null }: CommentaryPanelProps) {
  const { balls, summaries, tvDelaySeconds, isRewinding, lowDataMode, snapshotLoaded, lastError } =
    useMatch();
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const [frozenMaxSeq, setFrozenMaxSeq] = useState<number | null>(null);
  const latestMaxSeqRef = useRef<number>(0);

  const endOfOverBySeq = useMemo(() => computeEndOfOverSummaries(balls), [balls]);
  const feedView = useMemo(
    () => computeCommentaryFeedView(balls, frozenMaxSeq),
    [balls, frozenMaxSeq],
  );
  latestMaxSeqRef.current = feedView.maxSeq;

  useEffect(() => {
    const sentinel = topSentinelRef.current;
    if (!sentinel || typeof window === 'undefined') {
      return;
    }

    const onScroll = (): void => {
      const rect = sentinel.getBoundingClientRect();
      const scrolledPastTop = rect.top < 0;
      if (scrolledPastTop) {
        setFrozenMaxSeq((prev) => prev ?? latestMaxSeqRef.current);
      } else {
        setFrozenMaxSeq(null);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    if (highlightSeq === null) return;
    setFrozenMaxSeq(null);
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => {
      const target = feedRef.current?.querySelector<HTMLElement>(
        `[data-ball-seq="${String(highlightSeq)}"]`,
      );
      target?.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
    }, 60);
    return () => {
      window.clearTimeout(timer);
    };
  }, [highlightSeq]);

  const handleRevealNewBalls = (): void => {
    setFrozenMaxSeq(null);
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    topSentinelRef.current?.scrollIntoView({
      behavior: reducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const orderedSummaries = useMemo(
    () => [...summaries].sort((a, b) => b.innings - a.innings),
    [summaries],
  );

  const metaSuffix = isRewinding
    ? ' · Rewind'
    : tvDelaySeconds > 0
      ? ` · Delayed ${String(tvDelaySeconds)}s`
      : '';

  return (
    <section
      aria-label="Ball-by-ball commentary"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <div ref={topSentinelRef} aria-hidden="true" />
      <SectionHeader
        title="Commentary"
        meta={`${String(balls.length)} ball${balls.length === 1 ? '' : 's'} · newest first${metaSuffix}`}
      />
      <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />

      {feedView.newBallsCount > 0 ? (
        <div className="kb-new-balls-bar">
          <Button variant="primary" size="sm" onClick={handleRevealNewBalls}>
            {feedView.newBallsCount} new ball{feedView.newBallsCount === 1 ? '' : 's'}
          </Button>
        </div>
      ) : null}

      {!lowDataMode
        ? orderedSummaries.map((summary) => (
            <article
              key={`${String(summary.cycle)}:${String(summary.innings)}`}
              className="kb-summary-block"
              aria-label={`Innings ${String(summary.innings)} summary`}
            >
              <div className="kb-summary-title">
                <span>Innings {summary.innings} Summary</span>
                <Badge tone={summary.source === 'ai' ? 'live' : 'neutral'}>
                  {summary.source === 'ai' ? 'AI' : 'Template'}
                </Badge>
              </div>
              <p style={{ fontSize: '13px', color: 'var(--ink)' }}>{summary.summary}</p>
              <ul className="kb-summary-list">
                {summary.highlights.map((highlight, idx) => (
                  <li key={`${String(summary.innings)}-h-${String(idx)}`}>{highlight}</li>
                ))}
              </ul>
            </article>
          ))
        : null}

      {!snapshotLoaded && balls.length === 0 ? (
        <div
          className="kb-panel"
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          aria-busy="true"
        >
          <span className="sr-only">Loading commentary</span>
          <Skeleton width="40%" height="14px" />
          <Skeleton width="100%" height="18px" />
          <Skeleton width="88%" height="18px" />
        </div>
      ) : feedView.visibleBallsNewestFirst.length === 0 ? (
        <EmptyState
          title="No deliveries yet in this cycle"
          description="Commentary entries appear here as soon as the next ball is bowled."
        />
      ) : (
        <div ref={feedRef} className="kb-comm-list" role="feed" aria-label="Live ball feed">
          {feedView.visibleBallsNewestFirst.map((ball) => {
            const overEnd = endOfOverBySeq.get(ball.seq);
            const chip = formatBallOutcomeChip(ball);
            const isBoundary = !ball.isWicket && (ball.runsOffBat === 4 || ball.runsOffBat === 6);
            const isHighlighted = highlightSeq === ball.seq;
            const rowClasses = [
              'kb-comm-row',
              ball.isWicket ? 'kb-comm-row--wicket' : '',
              isBoundary ? 'kb-comm-row--boundary' : '',
              isHighlighted ? 'kb-comm-row--highlight' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <Fragment key={ball.seq}>
                {!lowDataMode && overEnd ? (
                  <div
                    className="kb-over-rule"
                    role="separator"
                    aria-label={`End of over ${String(overEnd.over)}`}
                  >
                    <span>
                      END OF OVER {overEnd.over} · {overEnd.runsInOver} run
                      {overEnd.runsInOver === 1 ? '' : 's'}
                      {overEnd.wicketsInOver > 0
                        ? `, ${String(overEnd.wicketsInOver)} wkt${overEnd.wicketsInOver === 1 ? '' : 's'}`
                        : ''}
                    </span>
                    <span>
                      Innings {overEnd.innings} · {overEnd.teamRuns}/{overEnd.teamWickets} · Bucket{' '}
                      {overEnd.bucket}
                    </span>
                  </div>
                ) : null}

                <article className={rowClasses} data-ball-seq={ball.seq}>
                  <span className="kb-comm-over">{formatBallLabel(ball)}</span>
                  <OutcomeChip
                    label={chip}
                    tone={
                      ball.isWicket
                        ? 'wicket'
                        : isBoundary
                          ? 'boundary'
                          : ball.extraType !== 'none'
                            ? 'extra'
                            : ball.runsOffBat === 0
                              ? 'dot'
                              : 'run'
                    }
                    ariaLabel={formatBallOutcomeAriaLabel(ball)}
                  />
                  <div>
                    <p className="kb-comm-text">
                      {lowDataMode
                        ? formatBallSummaryLine(ball)
                        : (ball.commentary ?? formatBallSummaryLine(ball))}
                    </p>
                    {!lowDataMode ? (
                      <div className="kb-comm-meta">
                        {ball.isWicket ? (
                          <strong style={{ color: 'var(--red-text)' }}>
                            WICKET · {ball.dismissedBatter ?? ball.batter}
                          </strong>
                        ) : null}
                        <span>
                          {ball.batter} / {ball.bowler}
                        </span>
                        <span>
                          {ball.scoreboard.runs}/{ball.scoreboard.wickets}
                        </span>
                        <span>#{ball.seq}</span>
                      </div>
                    ) : null}
                  </div>
                </article>
              </Fragment>
            );
          })}
        </div>
      )}
    </section>
  );
}

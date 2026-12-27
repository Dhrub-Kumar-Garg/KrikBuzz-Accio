'use client';

import { useEffect, useRef, useState } from 'react';
import type { CreateTypes } from 'canvas-confetti';
import { Button, EmptyState, OutcomeChip, Skeleton } from '@/components/ui';
import {
  CELEBRATION_DURATION_MS,
  createInitialCelebrationState,
  evaluateCelebrationStep,
  type CelebrationEvent,
  type CelebrationKind,
} from '@/lib/celebrations';
import { playCelebrationSound, unlockCelebrationAudio } from '@/lib/celebrationSound';
import {
  canBowlNextBall,
  formatChipAriaLabel,
  formatRunRate,
  formatTeamShortName,
} from '@/lib/matchFormat';
import { formatOfflineUpdatedLabel } from '@/lib/offlineCache';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';
import { FlashValue } from './FlashValue';

const STATUS_LABELS = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
} as const;

const BOUNDARY_COLORS = ['#16834A', '#56C988', '#F5F5F0'];
const MILESTONE_COLORS = ['#D4A017', '#F5C542', '#FFF3C4', '#FFFFFF'];

function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function fireBurstForKind(confettiFn: CreateTypes, kind: CelebrationKind): void {
  if (kind === 'four') {
    void confettiFn({
      particleCount: 28,
      spread: 55,
      startVelocity: 24,
      ticks: 65,
      scalar: 0.8,
      origin: { x: 0.5, y: 0.88 },
      colors: BOUNDARY_COLORS,
      disableForReducedMotion: true,
    });
    return;
  }

  if (kind === 'six') {
    void confettiFn({
      particleCount: 28,
      angle: 60,
      spread: 50,
      startVelocity: 30,
      ticks: 70,
      scalar: 0.85,
      origin: { x: 0.04, y: 0.92 },
      colors: BOUNDARY_COLORS,
      disableForReducedMotion: true,
    });
    void confettiFn({
      particleCount: 28,
      angle: 120,
      spread: 50,
      startVelocity: 30,
      ticks: 70,
      scalar: 0.85,
      origin: { x: 0.96, y: 0.92 },
      colors: BOUNDARY_COLORS,
      disableForReducedMotion: true,
    });
    return;
  }

  if (kind === 'fifty' || kind === 'hundred') {
    void confettiFn({
      particleCount: kind === 'hundred' ? 54 : 40,
      spread: 72,
      startVelocity: 28,
      ticks: 75,
      scalar: 0.9,
      origin: { x: 0.5, y: 0.82 },
      colors: MILESTONE_COLORS,
      disableForReducedMotion: true,
    });
  }
}

export function Scoreboard() {
  const {
    match,
    roster,
    scorecard,
    balls,
    snapshotLoaded,
    connectionState,
    isShowingCachedData,
    cachedAtIso,
    lastSeq,
    lastError,
    tvDelaySeconds,
    tvDelayBuffering,
    isRewinding,
    awayCaptureActive,
    newBallsWhileRewound,
    lowDataMode,
    effectsEnabled,
    exitRewind,
    retryConnection,
  } = useMatch();
  const { user, api, token } = useAuth();
  const [bowling, setBowling] = useState(false);
  const [bowlError, setBowlError] = useState<string | null>(null);
  const [showMini, setShowMini] = useState(false);
  const [celebration, setCelebration] = useState<CelebrationEvent | null>(null);
  const boardRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const confettiRef = useRef<CreateTypes | null>(null);
  const trackerRef = useRef(createInitialCelebrationState());
  const clearTimerRef = useRef<number | null>(null);
  const celebrationSeqRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      confettiRef.current?.reset();
      confettiRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (lowDataMode || !effectsEnabled) {
      return;
    }
    const handleUnlock = (): void => {
      unlockCelebrationAudio();
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
    };
  }, [lowDataMode, effectsEnabled]);

  useEffect(() => {
    if (!lowDataMode && effectsEnabled) {
      return;
    }
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    celebrationSeqRef.current = null;
    confettiRef.current?.reset();
    setCelebration(null);
  }, [lowDataMode, effectsEnabled]);

  useEffect(() => {
    const prefersReducedMotion = readPrefersReducedMotion();
    const { nextState, event } = evaluateCelebrationStep(trackerRef.current, {
      snapshotLoaded,
      connectionState,
      isShowingCachedData,
      isRewinding,
      awayCaptureActive,
      effectsEnabled,
      lowDataMode,
      prefersReducedMotion,
      cycle: match?.cycle ?? null,
      balls,
    });
    trackerRef.current = nextState;

    if (!event) {
      return;
    }

    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    confettiRef.current?.reset();
    celebrationSeqRef.current = event.seq;
    setCelebration(event);
    playCelebrationSound(event.kind);

    if (event.useConfetti) {
      const targetSeq = event.seq;
      const targetKind = event.kind;
      void import('canvas-confetti')
        .then((mod) => {
          const canvas = canvasRef.current;
          if (!mountedRef.current || !canvas || celebrationSeqRef.current !== targetSeq) {
            return;
          }
          confettiRef.current ??= mod.default.create(canvas, {
            resize: true,
            useWorker: false,
            disableForReducedMotion: true,
          });
          fireBurstForKind(confettiRef.current, targetKind);
        })
        .catch(() => {
          // Ignore lazy-chunk load errors so the scoreboard stays uninterrupted.
        });
    }

    clearTimerRef.current = window.setTimeout(() => {
      clearTimerRef.current = null;
      if (celebrationSeqRef.current === event.seq) {
        celebrationSeqRef.current = null;
        confettiRef.current?.reset();
        setCelebration(null);
      }
    }, CELEBRATION_DURATION_MS);
  }, [
    balls,
    snapshotLoaded,
    connectionState,
    isShowingCachedData,
    isRewinding,
    awayCaptureActive,
    effectsEnabled,
    lowDataMode,
    match?.cycle,
  ]);

  useEffect(() => {
    const node = boardRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setShowMini(!entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [match?.id]);

  const handleBowlNextBall = async (): Promise<void> => {
    if (!match || !token || bowling) return;
    setBowling(true);
    setBowlError(null);
    try {
      await api.simulateBall(match.id, {}, { token });
    } catch (error: unknown) {
      setBowlError(error instanceof Error ? error.message : 'Could not simulate delivery');
    } finally {
      setBowling(false);
    }
  };

  if (!match || !roster || !scorecard) {
    if (snapshotLoaded) {
      return (
        <section className="kb-scoreboard" aria-label="Scoreboard empty">
          <EmptyState
            title="Match data unavailable"
            description="No scoreboard snapshot was returned for this match."
            action={
              <Button variant="primary" size="sm" onClick={retryConnection}>
                Retry
              </Button>
            }
          />
        </section>
      );
    }
    return (
      <section className="kb-scoreboard" aria-label="Scoreboard loading">
        <div className="kb-sb-head">
          <Skeleton width="90px" height="20px" ariaLabel="Loading status" />
          <Skeleton width="120px" height="16px" />
        </div>
        {lastError ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
            }}
          >
            <p role="alert" style={{ color: '#ffb3b3', fontSize: '12px' }}>
              {lastError}
            </p>
            <Button variant="secondary" size="sm" onClick={retryConnection}>
              Retry
            </Button>
          </div>
        ) : null}
        <Skeleton width="55%" height="24px" />
        <Skeleton width="42%" height="48px" />
        <div className="kb-sb-rates">
          <Skeleton width="80%" height="36px" />
          <Skeleton width="80%" height="36px" />
          <Skeleton width="80%" height="36px" />
          <Skeleton width="80%" height="36px" />
        </div>
      </section>
    );
  }

  const activeInnings =
    scorecard.innings[scorecard.innings.length - 1] ?? scorecard.innings[0] ?? null;
  const battingTeam = activeInnings?.battingTeam ?? match.teamA;
  const bowlingTeam = activeInnings?.bowlingTeam ?? match.teamB;
  const battingShort = formatTeamShortName(
    battingTeam,
    roster.teamA.name,
    roster.teamA.shortName,
    roster.teamB.shortName,
  );
  const runs = activeInnings?.runs ?? match.scoreboard.runs;
  const wickets = activeInnings?.wickets ?? match.scoreboard.wickets;
  const overs = activeInnings?.overs ?? match.scoreboard.overs;
  const runRate = formatRunRate(activeInnings?.runRate ?? match.scoreboard.runRate);
  const target = activeInnings?.target ?? match.scoreboard.target;
  const requiredRuns = activeInnings?.requiredRuns ?? null;
  const requiredRunRate =
    activeInnings?.requiredRunRate !== null && activeInnings?.requiredRunRate !== undefined
      ? formatRunRate(activeInnings.requiredRunRate)
      : null;

  const strikerName = activeInnings?.currentStriker ?? null;
  const nonStrikerName = activeInnings?.currentNonStriker ?? null;
  const bowlerName = activeInnings?.currentBowler ?? null;

  const striker = strikerName
    ? (activeInnings?.batters.find((b) => b.name === strikerName) ?? null)
    : null;
  const nonStriker = nonStrikerName
    ? (activeInnings?.batters.find((b) => b.name === nonStrikerName) ?? null)
    : null;
  const bowler = bowlerName
    ? (activeInnings?.bowlers.find((b) => b.name === bowlerName) ?? null)
    : null;

  const thisOver = activeInnings?.thisOver ?? [];
  const effectiveState = isShowingCachedData ? 'offline' : connectionState;
  const offlineLabel = isRewinding
    ? 'Rewind'
    : effectiveState === 'offline' && cachedAtIso !== null
      ? formatOfflineUpdatedLabel(cachedAtIso)
      : STATUS_LABELS[effectiveState];

  const statusClass = isRewinding
    ? 'kb-sb-status kb-sb-status--rewind'
    : effectiveState === 'live'
      ? 'kb-sb-status kb-sb-status--live'
      : effectiveState === 'offline'
        ? 'kb-sb-status kb-sb-status--offline'
        : 'kb-sb-status';

  const isAdmin = canBowlNextBall(user);
  const scoreboardClassName =
    celebration?.kind === 'wicket' && celebration.useFlash
      ? 'kb-scoreboard kb-scoreboard--wicket-flash'
      : 'kb-scoreboard';

  return (
    <>
      {showMini ? (
        <div className="kb-mini-score" role="region" aria-label="Compact score">
          <span className="kb-mini-score-main">
            {battingShort} <FlashValue value={runs} />/<FlashValue value={wickets} tone="red" /> (
            <FlashValue value={overs} />)
          </span>
          <span className="kb-mini-score-meta">
            CRR <FlashValue value={runRate} /> · {offlineLabel}
          </span>
        </div>
      ) : null}

      <section ref={boardRef} className={scoreboardClassName} aria-label="Live scoreboard">
        <canvas ref={canvasRef} className="kb-sb-confetti" aria-hidden="true" />
        <div className="kb-sb-content">
          <div className="kb-sb-head">
            <div className="kb-sb-head-left">
              <span className={statusClass}>
                <span className="kb-status-dot" aria-hidden="true" />
                {offlineLabel}
              </span>
              {celebration ? (
                <span
                  key={celebration.seq}
                  className={`kb-sb-celebration kb-sb-celebration--${celebration.kind}`}
                  aria-hidden="true"
                >
                  {celebration.label}
                </span>
              ) : null}
              <span className="kb-sb-meta">
                Innings {match.currentInnings} · Cycle {match.cycle} · Seq {lastSeq}
                {isRewinding
                  ? newBallsWhileRewound > 0
                    ? ` · Socket ${STATUS_LABELS[effectiveState]} (+${String(newBallsWhileRewound)} new)`
                    : ` · Socket ${STATUS_LABELS[effectiveState]}`
                  : tvDelaySeconds > 0
                    ? tvDelayBuffering
                      ? ` · Buffering ${String(tvDelaySeconds)}s`
                      : ` · Delayed ${String(tvDelaySeconds)}s`
                    : ''}
              </span>
              {isRewinding ? (
                <Button variant="primary" size="sm" onClick={exitRewind}>
                  Back to live
                </Button>
              ) : effectiveState === 'offline' || effectiveState === 'reconnecting' ? (
                <Button variant="secondary" size="sm" onClick={retryConnection}>
                  Retry
                </Button>
              ) : null}
            </div>

            {isAdmin ? (
              <Button
                variant="primary"
                size="sm"
                loading={bowling}
                onClick={() => {
                  void handleBowlNextBall();
                }}
              >
                Bowl next ball
              </Button>
            ) : null}
          </div>

          {bowlError ? (
            <p role="alert" style={{ color: '#ffb3b3', fontSize: '12px' }}>
              {bowlError}
            </p>
          ) : null}
          {lastError && connectionState !== 'live' ? (
            <p role="alert" style={{ color: '#ffb3b3', fontSize: '12px' }}>
              {lastError}
            </p>
          ) : null}

          <div className="kb-sb-teams">
            <div className="kb-sb-fixture">
              <div className="kb-sb-team-row">
                <span className="kb-sb-batting-team">{battingTeam}</span>
                <span className="kb-sb-vs">vs {bowlingTeam}</span>
              </div>
              {scorecard.result ? (
                <span className="kb-sb-result">{scorecard.result.summary}</span>
              ) : (
                <span className="kb-sb-meta">
                  {match.name} · {match.totalOvers} overs per innings
                </span>
              )}
            </div>

            <div
              className="kb-sb-score-line"
              role="group"
              aria-label={`Score ${String(runs)} for ${String(wickets)} in ${overs} overs`}
            >
              <span className="kb-sb-big-score">
                <FlashValue value={runs} />/<FlashValue value={wickets} tone="red" />
              </span>
              <span className="kb-sb-overs">
                (<FlashValue value={overs} />)
              </span>
            </div>
          </div>

          {!lowDataMode ? (
            <div className="kb-sb-rates">
              <div>
                <span className="kb-sb-rate-label">Overs</span>
                <span className="kb-sb-rate-val">
                  <FlashValue value={overs} />
                </span>
              </div>
              <div>
                <span className="kb-sb-rate-label">Run rate</span>
                <span className="kb-sb-rate-val">
                  <FlashValue value={runRate} />
                </span>
              </div>
              <div>
                <span className="kb-sb-rate-label">Target</span>
                <span className="kb-sb-rate-val">
                  <FlashValue value={target ?? '—'} />
                </span>
              </div>
              <div>
                <span className="kb-sb-rate-label">Req rate</span>
                <span className="kb-sb-rate-val">
                  <FlashValue
                    value={
                      requiredRunRate ?? (requiredRuns !== null ? `${String(requiredRuns)}r` : '—')
                    }
                  />
                </span>
              </div>
            </div>
          ) : null}

          {!lowDataMode ? (
            <div className="kb-sb-crease">
              <div>
                <p className="kb-sb-subhead">Batters</p>
                <div className="kb-sb-player-list">
                  {strikerName ? (
                    <div className="kb-sb-player-row">
                      <span className="kb-sb-player-name kb-sb-player-name--striker">
                        {strikerName} *
                      </span>
                      <span className="kb-sb-player-fig">
                        <FlashValue value={striker?.runs ?? 0} />
                        <span className="kb-sb-player-sub">
                          (<FlashValue value={striker?.balls ?? 0} />)
                        </span>
                      </span>
                    </div>
                  ) : nonStrikerName ? (
                    <span className="kb-sb-meta">
                      {wickets >= 10 || activeInnings?.isComplete
                        ? 'Innings complete'
                        : 'New batter arriving'}
                    </span>
                  ) : (
                    <span className="kb-sb-meta">Waiting for first delivery</span>
                  )}
                  {nonStrikerName ? (
                    <div className="kb-sb-player-row">
                      <span className="kb-sb-player-name">{nonStrikerName}</span>
                      <span className="kb-sb-player-fig">
                        <FlashValue value={nonStriker?.runs ?? 0} />
                        <span className="kb-sb-player-sub">
                          (<FlashValue value={nonStriker?.balls ?? 0} />)
                        </span>
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>

              <div>
                <p className="kb-sb-subhead">Bowler</p>
                <div className="kb-sb-player-list">
                  {bowlerName ? (
                    <div className="kb-sb-player-row">
                      <span className="kb-sb-player-name">{bowlerName}</span>
                      <span className="kb-sb-player-fig">
                        <FlashValue value={bowler?.wickets ?? 0} tone="red" />-
                        <FlashValue value={bowler?.runs ?? 0} />
                        <span className="kb-sb-player-sub">
                          (<FlashValue value={bowler?.overs ?? '0.0'} /> ov · econ{' '}
                          <FlashValue value={formatRunRate(bowler?.economy ?? 0)} />)
                        </span>
                      </span>
                    </div>
                  ) : (
                    <span className="kb-sb-meta">No bowler assigned yet</span>
                  )}
                  {requiredRuns !== null && requiredRuns > 0 ? (
                    <span className="kb-sb-meta">
                      Need <FlashValue value={requiredRuns} /> run{requiredRuns === 1 ? '' : 's'}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          <div className="kb-sb-this-over" role="group" aria-label="Deliveries in current over">
            <span className="kb-sb-rate-label" style={{ marginRight: 'var(--space-1)' }}>
              This over
            </span>
            {thisOver.length === 0 ? (
              <span className="kb-sb-meta">No deliveries yet</span>
            ) : (
              thisOver.map((chip, index) => (
                <OutcomeChip
                  key={`${chip}-${String(index)}`}
                  label={chip}
                  ariaLabel={formatChipAriaLabel(chip)}
                />
              ))
            )}
          </div>
        </div>
      </section>
    </>
  );
}

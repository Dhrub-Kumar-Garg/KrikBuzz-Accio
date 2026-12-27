'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, EmptyState, OutcomeChip, SectionHeader, Skeleton } from '@/components/ui';
import {
  buildSpokenCommentaryText,
  COMMENTARY_VOICE_RATE,
  COMMENTARY_VOICE_WAIT_MS,
  createInitialCommentaryVoiceState,
  evaluateCommentaryVoiceStep,
  markBallSeenForVoice,
  resolvePendingCommentaryVoice,
} from '@/lib/commentaryVoice';
import {
  computeCommentaryFeedView,
  computeEndOfOverSummaries,
  formatBallLabel,
  formatBallOutcomeAriaLabel,
  formatBallOutcomeChip,
  formatBallSummaryLine,
} from '@/lib/matchFormat';
import { readVoiceLangPreference, writeVoiceLangPreference } from '@/lib/preferences';
import {
  getAvailableVoices,
  isSpeechSynthesisSupported,
  selectBestVoice,
  speakText,
  stopSpeaking,
  subscribeToVoicesChanged,
  VOICE_LANGUAGE_OPTIONS,
  type VoiceLanguageCode,
} from '@/lib/speech';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

export interface CommentaryPanelProps {
  highlightSeq?: number | null;
}

export function CommentaryPanel({ highlightSeq = null }: CommentaryPanelProps) {
  const {
    match,
    balls,
    summaries,
    connectionState,
    isShowingCachedData,
    awayCaptureActive,
    tvDelaySeconds,
    isRewinding,
    lowDataMode,
    snapshotLoaded,
    lastError,
  } = useMatch();
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const ballsRef = useRef(balls);
  const voiceTrackerRef = useRef(createInitialCommentaryVoiceState());
  const pendingVoiceTimerRef = useRef<number | null>(null);
  const [frozenMaxSeq, setFrozenMaxSeq] = useState<number | null>(null);
  const latestMaxSeqRef = useRef<number>(0);

  const [ttsSupported, setTtsSupported] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLanguageCode>('en-IN');
  const [speakingSeq, setSpeakingSeq] = useState<number | null>(null);
  const [voicesLoaded, setVoicesLoaded] = useState(false);
  const [hindiVoiceAvailable, setHindiVoiceAvailable] = useState(true);

  const endOfOverBySeq = useMemo(() => computeEndOfOverSummaries(balls), [balls]);
  const feedView = useMemo(
    () => computeCommentaryFeedView(balls, frozenMaxSeq),
    [balls, frozenMaxSeq],
  );
  latestMaxSeqRef.current = feedView.maxSeq;
  ballsRef.current = balls;

  useEffect(() => {
    setTtsSupported(isSpeechSynthesisSupported());
    setVoiceLang(readVoiceLangPreference());
    const refreshVoices = (): void => {
      const voices = getAvailableVoices();
      if (voices.length > 0) {
        setVoicesLoaded(true);
        setHindiVoiceAvailable(selectBestVoice(voices, 'hi-IN') !== null);
      }
    };
    refreshVoices();
    const unsubscribe = subscribeToVoicesChanged(refreshVoices);
    return () => {
      unsubscribe();
      if (pendingVoiceTimerRef.current !== null) {
        window.clearTimeout(pendingVoiceTimerRef.current);
        pendingVoiceTimerRef.current = null;
      }
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    if (!lowDataMode && voiceEnabled) {
      return;
    }
    if (pendingVoiceTimerRef.current !== null) {
      window.clearTimeout(pendingVoiceTimerRef.current);
      pendingVoiceTimerRef.current = null;
    }
    stopSpeaking();
    setSpeakingSeq(null);
    if (lowDataMode && voiceEnabled) {
      setVoiceEnabled(false);
    }
  }, [lowDataMode, voiceEnabled]);

  useEffect(() => {
    const { nextState, action } = evaluateCommentaryVoiceStep(voiceTrackerRef.current, {
      voiceEnabled,
      voiceLang,
      lowDataMode,
      snapshotLoaded,
      connectionState,
      isShowingCachedData,
      isRewinding,
      awayCaptureActive,
      cycle: match?.cycle ?? null,
      balls,
    });
    voiceTrackerRef.current = nextState;

    if (action.type === 'none') {
      if (nextState.pendingSeq === null && pendingVoiceTimerRef.current !== null) {
        window.clearTimeout(pendingVoiceTimerRef.current);
        pendingVoiceTimerRef.current = null;
      }
      return;
    }

    if (action.type === 'speak') {
      if (pendingVoiceTimerRef.current !== null) {
        window.clearTimeout(pendingVoiceTimerRef.current);
        pendingVoiceTimerRef.current = null;
      }
      setSpeakingSeq(action.seq);
      const started = speakText(
        action.text,
        voiceLang,
        () => {
          setSpeakingSeq((prev) => (prev === action.seq ? null : prev));
        },
        { rate: COMMENTARY_VOICE_RATE },
      );
      if (!started) {
        setSpeakingSeq(null);
      }
      return;
    }

    if (pendingVoiceTimerRef.current !== null) {
      window.clearTimeout(pendingVoiceTimerRef.current);
    }
    const targetSeq = action.seq;
    pendingVoiceTimerRef.current = window.setTimeout(() => {
      pendingVoiceTimerRef.current = null;
      const resolved = resolvePendingCommentaryVoice(
        voiceTrackerRef.current,
        ballsRef.current,
        targetSeq,
        voiceLang,
      );
      voiceTrackerRef.current = resolved.nextState;
      if (resolved.action.type === 'speak') {
        const speakSeq = resolved.action.seq;
        setSpeakingSeq(speakSeq);
        const started = speakText(
          resolved.action.text,
          voiceLang,
          () => {
            setSpeakingSeq((prev) => (prev === speakSeq ? null : prev));
          },
          { rate: COMMENTARY_VOICE_RATE },
        );
        if (!started) {
          setSpeakingSeq(null);
        }
      }
    }, COMMENTARY_VOICE_WAIT_MS);
  }, [
    balls,
    voiceEnabled,
    voiceLang,
    lowDataMode,
    snapshotLoaded,
    connectionState,
    isShowingCachedData,
    isRewinding,
    awayCaptureActive,
    match?.cycle,
  ]);

  const handleToggleVoice = (): void => {
    if (voiceEnabled) {
      if (pendingVoiceTimerRef.current !== null) {
        window.clearTimeout(pendingVoiceTimerRef.current);
        pendingVoiceTimerRef.current = null;
      }
      stopSpeaking();
      setSpeakingSeq(null);
      setVoiceEnabled(false);
      return;
    }

    const latestBall = balls.length > 0 ? balls[balls.length - 1] : undefined;
    voiceTrackerRef.current = markBallSeenForVoice(
      voiceTrackerRef.current,
      balls,
      match?.cycle ?? null,
    );
    setVoiceEnabled(true);

    // Speak immediately inside the click gesture so mobile browsers unlock speechSynthesis.
    const introSeq = latestBall?.seq ?? 0;
    const introText = latestBall
      ? buildSpokenCommentaryText(latestBall, voiceLang)
      : voiceLang === 'hi-IN'
        ? 'हिंदी वॉइस कमेंट्री चालू है।'
        : 'Voice commentary enabled.';
    setSpeakingSeq(introSeq);
    const started = speakText(
      introText,
      voiceLang,
      () => {
        setSpeakingSeq((prev) => (prev === introSeq ? null : prev));
      },
      { rate: COMMENTARY_VOICE_RATE },
    );
    if (!started) {
      setSpeakingSeq(null);
    }
  };

  const handleStopSpeaking = (): void => {
    stopSpeaking();
    setSpeakingSeq(null);
  };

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
      {!lowDataMode && ttsSupported ? (
        <div className="kb-comm-toolbar" role="group" aria-label="Commentary voice controls">
          <div className="kb-comm-toolbar-left">
            <Button
              type="button"
              variant={voiceEnabled ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={voiceEnabled}
              onClick={handleToggleVoice}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                {voiceEnabled ? (
                  <>
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </>
                ) : (
                  <>
                    <line x1="22" y1="9" x2="16" y2="15" />
                    <line x1="16" y1="9" x2="22" y2="15" />
                  </>
                )}
              </svg>
              {voiceEnabled ? 'Voice mode: ON' : 'Voice mode'}
            </Button>

            {voiceEnabled ? (
              <>
                <label htmlFor="kb-comm-voice-lang" className="sr-only">
                  Commentary voice language
                </label>
                <select
                  id="kb-comm-voice-lang"
                  className="kb-comm-voice-select"
                  value={voiceLang}
                  onChange={(event) => {
                    const nextLang: VoiceLanguageCode =
                      event.target.value === 'hi-IN' ? 'hi-IN' : 'en-IN';
                    if (pendingVoiceTimerRef.current !== null) {
                      window.clearTimeout(pendingVoiceTimerRef.current);
                      pendingVoiceTimerRef.current = null;
                    }
                    stopSpeaking();
                    setVoiceLang(nextLang);
                    writeVoiceLangPreference(nextLang);
                    const latestBall = balls.length > 0 ? balls[balls.length - 1] : undefined;
                    voiceTrackerRef.current = markBallSeenForVoice(
                      voiceTrackerRef.current,
                      balls,
                      match?.cycle ?? null,
                    );
                    const sampleSeq = latestBall?.seq ?? 0;
                    const sampleText = latestBall
                      ? buildSpokenCommentaryText(latestBall, nextLang)
                      : nextLang === 'hi-IN'
                        ? 'हिंदी वॉइस कमेंट्री चालू है।'
                        : 'Voice commentary enabled.';
                    setSpeakingSeq(sampleSeq);
                    const started = speakText(
                      sampleText,
                      nextLang,
                      () => {
                        setSpeakingSeq((prev) => (prev === sampleSeq ? null : prev));
                      },
                      { rate: COMMENTARY_VOICE_RATE },
                    );
                    if (!started) {
                      setSpeakingSeq(null);
                    }
                  }}
                >
                  {VOICE_LANGUAGE_OPTIONS.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
          </div>

          {voiceEnabled && speakingSeq !== null ? (
            <div className="kb-comm-toolbar-right">
              <span className="kb-section-meta">
                {speakingSeq > 0 ? `Speaking #${String(speakingSeq)}` : 'Speaking'}
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={handleStopSpeaking}>
                Stop
              </Button>
            </div>
          ) : voiceEnabled ? (
            <span className="kb-section-meta">Waiting for next live ball</span>
          ) : null}
        </div>
      ) : null}
      {!lowDataMode &&
      ttsSupported &&
      voiceEnabled &&
      voiceLang === 'hi-IN' &&
      voicesLoaded &&
      !hindiVoiceAvailable ? (
        <p className="kb-chat-inline-err" role="status">
          No Hindi voice found in this browser. Try Google Chrome or install a Hindi speech voice on
          your device.
        </p>
      ) : null}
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

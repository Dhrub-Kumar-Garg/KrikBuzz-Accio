'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Button, Tabs, type TabItem } from '@/components/ui';
import { TV_SYNC_DELAY_OPTIONS } from '@/lib/insightsHelpers';
import { generateMatchNotes } from '@/lib/matchNotes';
import { MatchProvider, useMatch } from '@/providers/MatchProvider';
import { AskPanel } from './AskPanel';
import { AuthBar } from './AuthBar';
import { ChatPanel } from './ChatPanel';
import { CommentaryPanel } from './CommentaryPanel';
import { KeepScreenOnToggle } from './KeepScreenOnToggle';
import { LeaderboardPanel } from './LeaderboardPanel';
import { MatchAnnouncer } from './MatchAnnouncer';
import { MatchNotesPanel } from './MatchNotesPanel';
import { MatchRewindBar } from './MatchRewindBar';
import { MomentumPanel } from './MomentumPanel';
import { PredictionsPanel } from './PredictionsPanel';
import { PushAlertsButton } from './PushAlertsButton';
import { Scoreboard } from './Scoreboard';
import { ScorecardPanel } from './ScorecardPanel';
import { ThemeToggle } from './ThemeToggle';
import { UnderTheHoodDrawer } from './UnderTheHoodDrawer';

const LEFT_TABS: readonly TabItem[] = [
  { id: 'commentary', label: 'Commentary' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'momentum', label: 'Momentum' },
  { id: 'notes', label: 'Notes' },
];

const RIGHT_TABS: readonly TabItem[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
  { id: 'leaderboard', label: 'Leaderboard' },
];

const MOBILE_TABS: readonly TabItem[] = [
  { id: 'commentary', label: 'Commentary' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'momentum', label: 'Momentum' },
  { id: 'notes', label: 'Notes' },
  { id: 'predictions', label: 'Predictions' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
  { id: 'leaderboard', label: 'Leaderboard' },
];

function MatchCentreWorkspace() {
  const {
    balls,
    scorecard,
    chatMessages,
    leaderboard,
    awaySummary,
    dismissAwaySummary,
    tvDelaySeconds,
    tvDelayBuffering,
    lowDataMode,
    effectsEnabled,
    setLowDataMode,
    setEffectsEnabled,
    setTvDelaySeconds,
  } = useMatch();
  const [leftTab, setLeftTab] = useState<string>('commentary');
  const [rightTab, setRightTab] = useState<string>('chat');
  const [mobileTab, setMobileTab] = useState<string>('commentary');
  const [highlightSeq, setHighlightSeq] = useState<number | null>(null);

  const matchNotes = useMemo(() => generateMatchNotes({ balls, scorecard }), [balls, scorecard]);

  const leftItems: readonly TabItem[] = LEFT_TABS.map((item) =>
    item.id === 'commentary' && balls.length > 0
      ? { ...item, count: balls.length }
      : item.id === 'notes' && matchNotes.length > 0
        ? { ...item, count: matchNotes.length }
        : item,
  );
  const rightItems: readonly TabItem[] = RIGHT_TABS.map((item) =>
    item.id === 'chat' && chatMessages.length > 0
      ? { ...item, count: chatMessages.length }
      : item.id === 'leaderboard' && leaderboard.length > 0
        ? { ...item, count: leaderboard.length }
        : item,
  );
  const mobileItems: readonly TabItem[] = MOBILE_TABS.map((item) =>
    item.id === 'commentary' && balls.length > 0
      ? { ...item, count: balls.length }
      : item.id === 'notes' && matchNotes.length > 0
        ? { ...item, count: matchNotes.length }
        : item.id === 'chat' && chatMessages.length > 0
          ? { ...item, count: chatMessages.length }
          : item.id === 'leaderboard' && leaderboard.length > 0
            ? { ...item, count: leaderboard.length }
            : item,
  );

  const handleJumpToBall = (seq: number): void => {
    setLeftTab('commentary');
    setMobileTab('commentary');
    setHighlightSeq(seq);
  };

  const handleJumpToMissed = (): void => {
    if (!awaySummary) return;
    handleJumpToBall(awaySummary.firstMissedSeq);
    dismissAwaySummary();
  };

  return (
    <div className="mc-shell">
      <MatchAnnouncer />
      <header className="mc-topbar">
        <Link href="/" className="kb-brand">
          Krikbuzz Live
        </Link>
        <div className="mc-topbar-actions">
          <ThemeToggle />
          <UnderTheHoodDrawer />
          <AuthBar />
        </div>
      </header>

      <main className={lowDataMode ? 'mc-grid mc-grid--lowdata' : 'mc-grid'}>
        <div className="mc-main">
          <Scoreboard />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                flexWrap: 'wrap',
              }}
            >
              <Button
                variant={lowDataMode ? 'primary' : 'secondary'}
                size="sm"
                aria-pressed={lowDataMode}
                onClick={() => {
                  setLowDataMode(!lowDataMode);
                }}
              >
                {lowDataMode ? 'Low-data: ON' : 'Low-data mode'}
              </Button>
              <Button
                variant={!lowDataMode && effectsEnabled ? 'primary' : 'secondary'}
                size="sm"
                aria-pressed={!lowDataMode && effectsEnabled}
                disabled={lowDataMode}
                title={lowDataMode ? 'Effects are turned off in low-data mode' : undefined}
                onClick={() => {
                  setEffectsEnabled(!effectsEnabled);
                }}
              >
                {!lowDataMode && effectsEnabled ? 'Effects: ON' : 'Effects: OFF'}
              </Button>
              {!lowDataMode ? (
                <div className="kb-tv-sync">
                  <span className="kb-stat-label">TV sync</span>
                  <div className="kb-tv-sync-group" role="group" aria-label="TV sync delay">
                    {TV_SYNC_DELAY_OPTIONS.map((seconds) => (
                      <button
                        key={seconds}
                        type="button"
                        className="kb-tv-sync-btn"
                        aria-pressed={tvDelaySeconds === seconds}
                        onClick={() => {
                          setTvDelaySeconds(seconds);
                        }}
                      >
                        {seconds === 0 ? 'Live' : `${String(seconds)}s`}
                      </button>
                    ))}
                  </div>
                  {tvDelaySeconds > 0 ? (
                    <span className="kb-section-meta">
                      {tvDelayBuffering ? 'Buffering' : `Delayed ${String(tvDelaySeconds)}s`}
                    </span>
                  ) : null}
                </div>
              ) : (
                <span className="kb-section-meta">Chat and charts paused to save data.</span>
              )}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                flexWrap: 'wrap',
              }}
            >
              <KeepScreenOnToggle />
              {!lowDataMode ? <PushAlertsButton /> : null}
            </div>
          </div>

          {!lowDataMode ? <MatchRewindBar /> : null}

          {!lowDataMode && awaySummary ? (
            <div className="kb-away-banner">
              <span>
                <strong>While you were away:</strong> {awaySummary.ballCount} ball
                {awaySummary.ballCount === 1 ? '' : 's'} · {awaySummary.runs} run
                {awaySummary.runs === 1 ? '' : 's'} · {awaySummary.wickets} wicket
                {awaySummary.wickets === 1 ? '' : 's'} · {awaySummary.boundaries} boundar
                {awaySummary.boundaries === 1 ? 'y' : 'ies'} ({awaySummary.fours}×4,{' '}
                {awaySummary.sixes}×6)
              </span>
              <div className="kb-away-banner-actions">
                <Button variant="primary" size="sm" onClick={handleJumpToMissed}>
                  Jump to #{awaySummary.firstMissedSeq}
                </Button>
                <Button variant="ghost" size="sm" onClick={dismissAwaySummary}>
                  Dismiss
                </Button>
              </div>
            </div>
          ) : null}

          {lowDataMode ? (
            <CommentaryPanel highlightSeq={highlightSeq} />
          ) : (
            <>
              <div className="mc-desktop-only">
                <Tabs
                  idPrefix="desk-left"
                  items={leftItems}
                  activeId={leftTab}
                  onChange={setLeftTab}
                  ariaLabel="Match views"
                />
                <div
                  id={`desk-left-panel-${leftTab}`}
                  role="tabpanel"
                  aria-labelledby={`desk-left-tab-${leftTab}`}
                >
                  {leftTab === 'commentary' ? (
                    <CommentaryPanel highlightSeq={highlightSeq} />
                  ) : null}
                  {leftTab === 'scorecard' ? <ScorecardPanel /> : null}
                  {leftTab === 'momentum' ? <MomentumPanel /> : null}
                  {leftTab === 'notes' ? (
                    <MatchNotesPanel notes={matchNotes} onJumpToBall={handleJumpToBall} />
                  ) : null}
                </div>
              </div>

              <div className="mc-mobile-only">
                <Tabs
                  idPrefix="mob"
                  items={mobileItems}
                  activeId={mobileTab}
                  onChange={setMobileTab}
                  ariaLabel="Match panels"
                />
                <div
                  id={`mob-panel-${mobileTab}`}
                  role="tabpanel"
                  aria-labelledby={`mob-tab-${mobileTab}`}
                >
                  {mobileTab === 'commentary' ? (
                    <CommentaryPanel highlightSeq={highlightSeq} />
                  ) : null}
                  {mobileTab === 'scorecard' ? <ScorecardPanel /> : null}
                  {mobileTab === 'momentum' ? <MomentumPanel /> : null}
                  {mobileTab === 'notes' ? (
                    <MatchNotesPanel notes={matchNotes} onJumpToBall={handleJumpToBall} />
                  ) : null}
                  {mobileTab === 'predictions' ? <PredictionsPanel /> : null}
                  {mobileTab === 'chat' ? <ChatPanel /> : null}
                  {mobileTab === 'ask' ? <AskPanel /> : null}
                  {mobileTab === 'leaderboard' ? <LeaderboardPanel /> : null}
                </div>
              </div>
            </>
          )}
        </div>

        {!lowDataMode ? (
          <aside className="mc-side mc-desktop-only" aria-label="Interactive match panels">
            <PredictionsPanel />
            <Tabs
              idPrefix="desk-right"
              items={rightItems}
              activeId={rightTab}
              onChange={setRightTab}
              ariaLabel="Fan interaction tabs"
            />
            <div
              id={`desk-right-panel-${rightTab}`}
              role="tabpanel"
              aria-labelledby={`desk-right-tab-${rightTab}`}
            >
              {rightTab === 'chat' ? <ChatPanel /> : null}
              {rightTab === 'ask' ? <AskPanel /> : null}
              {rightTab === 'leaderboard' ? <LeaderboardPanel /> : null}
            </div>
          </aside>
        ) : null}
      </main>

      <footer className="mc-footer">
        <span>Simulated live T20 match feed · Mumbai Mariners vs Bengaluru Bolts</span>
      </footer>
    </div>
  );
}

export interface MatchCentreProps {
  matchId?: string;
}

/**
 * Single MatchProvider socket mounted above every desktop and mobile tab.
 */
export function MatchCentre({ matchId = 'demo' }: MatchCentreProps) {
  return (
    <MatchProvider matchId={matchId}>
      <MatchCentreWorkspace />
    </MatchProvider>
  );
}

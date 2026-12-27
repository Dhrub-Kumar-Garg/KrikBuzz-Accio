'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Tabs, type TabItem } from '@/components/ui';
import { MatchProvider, useMatch } from '@/providers/MatchProvider';
import { AskPanel } from './AskPanel';
import { AuthBar } from './AuthBar';
import { ChatPanel } from './ChatPanel';
import { CommentaryPanel } from './CommentaryPanel';
import { LeaderboardPanel } from './LeaderboardPanel';
import { MomentumPanel } from './MomentumPanel';
import { PredictionsPanel } from './PredictionsPanel';
import { Scoreboard } from './Scoreboard';
import { ScorecardPanel } from './ScorecardPanel';

const LEFT_TABS: readonly TabItem[] = [
  { id: 'commentary', label: 'Commentary' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'momentum', label: 'Momentum' },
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
  { id: 'predictions', label: 'Predictions' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
  { id: 'leaderboard', label: 'Leaderboard' },
];

function MatchCentreWorkspace() {
  const { balls, chatMessages, leaderboard } = useMatch();
  const [leftTab, setLeftTab] = useState<string>('commentary');
  const [rightTab, setRightTab] = useState<string>('chat');
  const [mobileTab, setMobileTab] = useState<string>('commentary');

  const leftItems: readonly TabItem[] = LEFT_TABS.map((item) =>
    item.id === 'commentary' && balls.length > 0 ? { ...item, count: balls.length } : item,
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
      : item.id === 'chat' && chatMessages.length > 0
        ? { ...item, count: chatMessages.length }
        : item.id === 'leaderboard' && leaderboard.length > 0
          ? { ...item, count: leaderboard.length }
          : item,
  );

  return (
    <div className="mc-shell">
      <header className="mc-topbar">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-4)' }}>
          <Link href="/" className="kb-brand">
            Krikbuzz Live
          </Link>
          <nav className="kb-nav" aria-label="Primary">
            <Link href="/styleguide">Styleguide</Link>
          </nav>
        </div>
        <AuthBar />
      </header>

      <main className="mc-grid">
        <div className="mc-main">
          <Scoreboard />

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
              {leftTab === 'commentary' ? <CommentaryPanel /> : null}
              {leftTab === 'scorecard' ? <ScorecardPanel /> : null}
              {leftTab === 'momentum' ? <MomentumPanel /> : null}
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
              {mobileTab === 'commentary' ? <CommentaryPanel /> : null}
              {mobileTab === 'scorecard' ? <ScorecardPanel /> : null}
              {mobileTab === 'momentum' ? <MomentumPanel /> : null}
              {mobileTab === 'predictions' ? <PredictionsPanel /> : null}
              {mobileTab === 'chat' ? <ChatPanel /> : null}
              {mobileTab === 'ask' ? <AskPanel /> : null}
              {mobileTab === 'leaderboard' ? <LeaderboardPanel /> : null}
            </div>
          </div>
        </div>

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
      </main>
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

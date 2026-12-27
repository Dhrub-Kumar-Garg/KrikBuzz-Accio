'use client';

import { Badge, EmptyState, SectionHeader, Skeleton } from '@/components/ui';
import { useAuth } from '@/providers/AuthProvider';
import { useMatch } from '@/providers/MatchProvider';
import { FriendsLeagueSection } from './FriendsLeagueSection';
import { PanelStatusBanner } from './PanelStatusBanner';

export function LeaderboardPanel() {
  const { leaderboard, snapshotLoaded, lastError } = useMatch();
  const { user } = useAuth();

  return (
    <section
      aria-label="Prediction leaderboard"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader title="Leaderboard" meta={`${String(leaderboard.length)} ranked`} />
      <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />

      {!snapshotLoaded && leaderboard.length === 0 ? (
        <div
          className="kb-panel"
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
          aria-busy="true"
        >
          <span className="sr-only">Loading leaderboard</span>
          <Skeleton width="100%" height="18px" />
          <Skeleton width="90%" height="18px" />
          <Skeleton width="82%" height="18px" />
        </div>
      ) : leaderboard.length === 0 ? (
        <EmptyState
          title="No scored predictions yet"
          description="Standings update automatically at the end of each over."
        />
      ) : (
        <div className="kb-table-wrap">
          <table className="kb-table kb-table--compact">
            <caption className="sr-only">Match prediction leaderboard</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Fan</th>
                <th scope="col" className="is-num">
                  Pts
                </th>
                <th scope="col" className="is-num">
                  Exact
                </th>
                <th scope="col" className="is-num">
                  Adj
                </th>
                <th scope="col" className="is-num">
                  Tot
                </th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((entry) => {
                const isSelf = user?.id === entry.userId;
                return (
                  <tr
                    key={entry.userId}
                    className={isSelf ? 'kb-row-self' : undefined}
                    aria-current={isSelf ? 'true' : undefined}
                  >
                    <td className="font-mono">{entry.rank}</td>
                    <td style={{ fontWeight: isSelf ? 700 : 600 }}>
                      <span>{entry.name}</span> {isSelf ? <Badge tone="live">You</Badge> : null}
                    </td>
                    <td className="is-num" style={{ fontWeight: 700 }}>
                      {entry.points}
                    </td>
                    <td className="is-num">{entry.exactHits}</td>
                    <td className="is-num">{entry.adjacentHits}</td>
                    <td className="is-num">{entry.totalPredictions}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <FriendsLeagueSection />
    </section>
  );
}

'use client';

import { EmptyState, SectionHeader } from '@/components/ui';
import { useMatch } from '@/providers/MatchProvider';

export function LeaderboardPanel() {
  const { leaderboard } = useMatch();

  return (
    <section
      aria-label="Prediction leaderboard"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader title="Leaderboard" meta={`${String(leaderboard.length)} ranked`} />

      {leaderboard.length === 0 ? (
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
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((entry) => (
                <tr key={entry.userId}>
                  <td className="font-mono">{entry.rank}</td>
                  <td style={{ fontWeight: 600 }}>{entry.name}</td>
                  <td className="is-num" style={{ fontWeight: 700 }}>
                    {entry.points}
                  </td>
                  <td className="is-num">{entry.exactHits}</td>
                  <td className="is-num">{entry.totalPredictions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

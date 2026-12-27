'use client';

import type { InningsScorecard } from '@krikbuzz/shared';
import { Badge, EmptyState, SectionHeader, Skeleton } from '@/components/ui';
import { formatRunRate, formatScorecardDismissal } from '@/lib/matchFormat';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

function InningsBlock({ innings }: { innings: InningsScorecard }) {
  const { extras } = innings;

  return (
    <section className="kb-sc-innings" aria-label={`Innings ${String(innings.innings)} scorecard`}>
      <div className="kb-sc-meta-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <strong>
            Innings {innings.innings}: {innings.battingTeam}
          </strong>
          {innings.isComplete ? (
            <Badge tone="neutral">
              {innings.endReason === 'all_out'
                ? 'All out'
                : innings.endReason === 'target_reached'
                  ? 'Target reached'
                  : 'Complete'}
            </Badge>
          ) : (
            <Badge tone="live">Batting</Badge>
          )}
        </div>
        <span className="font-mono" style={{ fontWeight: 700 }}>
          {innings.runs}/{innings.wickets} ({innings.overs} ov · RR {formatRunRate(innings.runRate)}
          )
        </span>
      </div>

      <div className="kb-table-wrap">
        <table className="kb-table kb-table--compact">
          <caption className="sr-only">
            {innings.battingTeam} batting scorecard, innings {innings.innings}
          </caption>
          <thead>
            <tr>
              <th scope="col">Batter</th>
              <th scope="col" className="is-num">
                R
              </th>
              <th scope="col" className="is-num">
                B
              </th>
              <th scope="col" className="is-num">
                4s
              </th>
              <th scope="col" className="is-num">
                6s
              </th>
              <th scope="col" className="is-num">
                SR
              </th>
            </tr>
          </thead>
          <tbody>
            {innings.batters.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--ink-secondary)' }}>
                  No batters have faced a ball yet.
                </td>
              </tr>
            ) : (
              innings.batters.map((batter) => {
                const isAtCrease =
                  !innings.isComplete &&
                  (batter.name === innings.currentStriker ||
                    batter.name === innings.currentNonStriker);
                const mark =
                  batter.name === innings.currentStriker && !innings.isComplete ? ' *' : '';
                return (
                  <tr key={batter.name}>
                    <td>
                      <div style={{ fontWeight: isAtCrease ? 700 : 500 }}>
                        {batter.name}
                        {mark}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--ink-secondary)' }}>
                        {formatScorecardDismissal(batter)}
                      </div>
                    </td>
                    <td className="is-num" style={{ fontWeight: 600 }}>
                      {batter.runs}
                    </td>
                    <td className="is-num">{batter.balls}</td>
                    <td className="is-num">{batter.fours}</td>
                    <td className="is-num">{batter.sixes}</td>
                    <td className="is-num">{formatRunRate(batter.strikeRate)}</td>
                  </tr>
                );
              })
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5} style={{ fontWeight: 600 }}>
                Extras{' '}
                <span style={{ fontWeight: 400, color: 'var(--ink-secondary)' }}>
                  (w {extras.wides}, nb {extras.noballs}, b {extras.byes}, lb {extras.legbyes})
                </span>
              </td>
              <td className="is-num" style={{ fontWeight: 700 }}>
                {extras.total}
              </td>
            </tr>
            <tr>
              <td colSpan={4} style={{ fontWeight: 700 }}>
                Total
              </td>
              <td colSpan={2} className="is-num" style={{ fontWeight: 700 }}>
                {innings.runs}/{innings.wickets} ({innings.overs})
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {innings.didNotBat.length > 0 ? (
        <p style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
          <strong style={{ color: 'var(--ink)' }}>Did not bat:</strong>{' '}
          {innings.didNotBat.join(', ')}
        </p>
      ) : null}

      <div className="kb-table-wrap">
        <table className="kb-table kb-table--compact">
          <caption className="sr-only">
            {innings.bowlingTeam} bowling figures, innings {innings.innings}
          </caption>
          <thead>
            <tr>
              <th scope="col">Bowler</th>
              <th scope="col" className="is-num">
                O
              </th>
              <th scope="col" className="is-num">
                M
              </th>
              <th scope="col" className="is-num">
                R
              </th>
              <th scope="col" className="is-num">
                W
              </th>
              <th scope="col" className="is-num">
                Econ
              </th>
            </tr>
          </thead>
          <tbody>
            {innings.bowlers.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--ink-secondary)' }}>
                  No overs bowled yet.
                </td>
              </tr>
            ) : (
              innings.bowlers.map((bowler) => (
                <tr key={bowler.name}>
                  <td style={{ fontWeight: bowler.name === innings.currentBowler ? 700 : 500 }}>
                    {bowler.name}
                  </td>
                  <td className="is-num">{bowler.overs}</td>
                  <td className="is-num">{bowler.maidens}</td>
                  <td className="is-num">{bowler.runs}</td>
                  <td className="is-num" style={{ fontWeight: bowler.wickets > 0 ? 700 : 400 }}>
                    {bowler.wickets}
                  </td>
                  <td className="is-num">{formatRunRate(bowler.economy)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {innings.fallOfWickets.length > 0 ? (
        <div>
          <p className="kb-stat-label" style={{ marginBottom: 'var(--space-1)' }}>
            Fall of wickets
          </p>
          <div className="kb-fow-list">
            {innings.fallOfWickets.map((fow) => (
              <span key={fow.seq} className="font-mono">
                {fow.wicketNumber}-{fow.runs}{' '}
                <span style={{ color: 'var(--ink-secondary)', fontFamily: 'var(--font-sans)' }}>
                  ({fow.batter}, {fow.overs})
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function ScorecardPanel() {
  const { scorecard, match, isRewinding, snapshotLoaded, lastError } = useMatch();

  if (!scorecard || !match) {
    return (
      <section
        aria-label="Full scorecard"
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
      >
        <SectionHeader title="Scorecard" />
        <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />
        {snapshotLoaded ? (
          <EmptyState
            title="Scorecard unavailable"
            description="Batting and bowling figures appear once the match snapshot loads."
          />
        ) : (
          <div
            className="kb-panel"
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
            aria-busy="true"
          >
            <span className="sr-only">Loading scorecard</span>
            <Skeleton width="45%" height="16px" />
            <Skeleton width="100%" height="20px" />
            <Skeleton width="100%" height="20px" />
            <Skeleton width="90%" height="20px" />
          </div>
        )}
      </section>
    );
  }

  const innings1 = scorecard.innings.find((item) => item.innings === 1) ?? null;
  const innings2 = scorecard.innings.find((item) => item.innings === 2) ?? null;

  return (
    <section
      aria-label="Full scorecard"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
    >
      <SectionHeader
        title="Scorecard"
        meta={
          scorecard.result
            ? `${scorecard.result.summary}${isRewinding ? ' · Rewind' : ''}`
            : `Cycle ${String(match.cycle)}${isRewinding ? ' · Rewind' : ''}`
        }
      />
      <PanelStatusBanner />

      {innings1 ? (
        <InningsBlock innings={innings1} />
      ) : (
        <EmptyState
          title="First innings has not started"
          description="Waiting for the first delivery."
        />
      )}

      {innings2 ? (
        <InningsBlock innings={innings2} />
      ) : (
        <EmptyState
          title="Second innings has not started"
          description={`Chase tables appear once ${match.teamB === innings1?.battingTeam ? match.teamA : match.teamB} begins batting.`}
        />
      )}
    </section>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { Button, EmptyState, SectionHeader, Skeleton } from '@/components/ui';
import { computePairedInningsMomentum } from '@/lib/insightsHelpers';
import { useMatch } from '@/providers/MatchProvider';
import { PanelStatusBanner } from './PanelStatusBanner';

export function MomentumPanel() {
  const { balls, scorecard, snapshotLoaded, lastError } = useMatch();
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const rows = useMemo(() => computePairedInningsMomentum(balls), [balls]);

  const inn1Label =
    scorecard?.innings.find((item) => item.innings === 1)?.battingTeam ?? 'Innings 1';
  const inn2Label =
    scorecard?.innings.find((item) => item.innings === 2)?.battingTeam ?? 'Innings 2';

  if (rows.length === 0) {
    return (
      <section
        aria-label="Over momentum"
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
      >
        <SectionHeader title="Momentum" meta="Runs per over" />
        <PanelStatusBanner panelError={!snapshotLoaded && lastError ? lastError : null} />
        {!snapshotLoaded ? (
          <div
            className="kb-panel"
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
            aria-busy="true"
          >
            <span className="sr-only">Loading momentum chart</span>
            <Skeleton width="40%" height="14px" />
            <Skeleton width="100%" height="140px" />
          </div>
        ) : (
          <EmptyState
            title="No overs recorded yet"
            description="Over-by-over run bars for both innings and wicket markers appear once deliveries arrive."
          />
        )}
      </section>
    );
  }

  const maxRuns = Math.max(12, ...rows.map((r) => Math.max(r.inn1Runs ?? 0, r.inn2Runs ?? 0)));
  const chartHeight = 152;
  const barWidth = 18;
  const barGap = 4;
  const groupWidth = barWidth * 2 + barGap;
  const groupGap = 16;
  const padLeft = 32;
  const padTop = 26;
  const padBottom = 30;
  const svgWidth = Math.max(320, padLeft + rows.length * (groupWidth + groupGap) + 12);
  const svgHeight = padTop + chartHeight + padBottom;
  const midTick = Math.round(maxRuns / 2);

  return (
    <section
      aria-label="Over momentum"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
    >
      <SectionHeader
        title="Momentum"
        action={
          <div
            style={{ display: 'flex', gap: 'var(--space-1)' }}
            role="group"
            aria-label="Momentum view"
          >
            <Button
              variant={view === 'chart' ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={view === 'chart'}
              onClick={() => {
                setView('chart');
              }}
            >
              Chart
            </Button>
            <Button
              variant={view === 'table' ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={view === 'table'}
              onClick={() => {
                setView('table');
              }}
            >
              Table
            </Button>
          </div>
        }
      />

      <PanelStatusBanner />
      <div className="kb-momentum-legend">
        <span className="kb-legend-item">
          <span
            className="kb-legend-swatch"
            style={{ backgroundColor: 'var(--green-fill)' }}
            aria-hidden="true"
          />
          Inn 1 ({inn1Label})
        </span>
        <span className="kb-legend-item">
          <span
            className="kb-legend-swatch"
            style={{ backgroundColor: 'var(--ink)' }}
            aria-hidden="true"
          />
          Inn 2 ({inn2Label})
        </span>
        <span className="kb-legend-item">
          <span
            className="kb-legend-dot"
            style={{ backgroundColor: 'var(--red)' }}
            aria-hidden="true"
          />
          Wicket
        </span>
      </div>

      {view === 'chart' ? (
        <div className="kb-panel" style={{ overflowX: 'auto' }}>
          <svg
            role="img"
            aria-label="Grouped bar chart comparing runs per over across both innings with wicket markers"
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${String(svgWidth)} ${String(svgHeight)}`}
            style={{ display: 'block', maxWidth: '100%', height: 'auto' }}
          >
            <title>Runs per over for innings 1 and innings 2</title>
            {[0, midTick, maxRuns].map((tick) => {
              const y = padTop + chartHeight - Math.round((tick / maxRuns) * chartHeight);
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={svgWidth - 8}
                    y2={y}
                    stroke={tick === 0 ? 'var(--border-strong)' : 'var(--border)'}
                    strokeWidth={1}
                    strokeDasharray={tick === 0 ? undefined : '2 3'}
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill="var(--ink-secondary)"
                    fontFamily="var(--font-mono)"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {rows.map((row, idx) => {
              const gx = padLeft + idx * (groupWidth + groupGap);
              const h1 =
                row.inn1Runs !== null
                  ? Math.max(2, Math.round((row.inn1Runs / maxRuns) * chartHeight))
                  : 0;
              const y1 = padTop + chartHeight - h1;
              const h2 =
                row.inn2Runs !== null
                  ? Math.max(2, Math.round((row.inn2Runs / maxRuns) * chartHeight))
                  : 0;
              const y2 = padTop + chartHeight - h2;

              return (
                <g key={row.over}>
                  {row.inn1Runs !== null ? (
                    <g>
                      <rect
                        x={gx}
                        y={y1}
                        width={barWidth}
                        height={h1}
                        rx={1}
                        fill="var(--green-fill)"
                      >
                        <title>
                          Over {row.over} Innings 1: {row.inn1Runs} runs
                          {row.inn1Wickets > 0 ? `, ${String(row.inn1Wickets)} wkt` : ''}
                        </title>
                      </rect>
                      {row.inn1Wickets > 0 ? (
                        <g>
                          <circle
                            cx={gx + barWidth / 2}
                            cy={Math.max(9, y1 - 8)}
                            r={4}
                            fill="var(--red)"
                          />
                          {row.inn1Wickets > 1 ? (
                            <text
                              x={gx + barWidth / 2}
                              y={Math.max(12, y1 - 5)}
                              textAnchor="middle"
                              fontSize={8}
                              fill="#FFFFFF"
                              fontFamily="var(--font-mono)"
                              fontWeight={700}
                            >
                              {row.inn1Wickets}
                            </text>
                          ) : null}
                        </g>
                      ) : null}
                    </g>
                  ) : null}

                  {row.inn2Runs !== null ? (
                    <g>
                      <rect
                        x={gx + barWidth + barGap}
                        y={y2}
                        width={barWidth}
                        height={h2}
                        rx={1}
                        fill="var(--ink)"
                      >
                        <title>
                          Over {row.over} Innings 2: {row.inn2Runs} runs
                          {row.inn2Wickets > 0 ? `, ${String(row.inn2Wickets)} wkt` : ''}
                        </title>
                      </rect>
                      {row.inn2Wickets > 0 ? (
                        <g>
                          <circle
                            cx={gx + barWidth + barGap + barWidth / 2}
                            cy={Math.max(9, y2 - 8)}
                            r={4}
                            fill="var(--red)"
                          />
                          {row.inn2Wickets > 1 ? (
                            <text
                              x={gx + barWidth + barGap + barWidth / 2}
                              y={Math.max(12, y2 - 5)}
                              textAnchor="middle"
                              fontSize={8}
                              fill="#FFFFFF"
                              fontFamily="var(--font-mono)"
                              fontWeight={700}
                            >
                              {row.inn2Wickets}
                            </text>
                          ) : null}
                        </g>
                      ) : null}
                    </g>
                  ) : null}

                  <text
                    x={gx + groupWidth / 2}
                    y={padTop + chartHeight + 16}
                    textAnchor="middle"
                    fontSize={10}
                    fill="var(--ink-secondary)"
                    fontFamily="var(--font-mono)"
                  >
                    Ov {row.over}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : null}

      <div className="kb-table-wrap" role="region" aria-label="Over-by-over table">
        <table className="kb-table kb-table--compact">
          <caption className="sr-only">Runs and wickets per over across both innings</caption>
          <thead>
            <tr>
              <th scope="col">Over</th>
              <th scope="col" className="is-num">
                Inn 1 R
              </th>
              <th scope="col" className="is-num">
                Inn 1 W
              </th>
              <th scope="col" className="is-num">
                Inn 2 R
              </th>
              <th scope="col" className="is-num">
                Inn 2 W
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.over}>
                <td className="font-mono">Over {row.over}</td>
                <td className="is-num" style={{ fontWeight: 600 }}>
                  {row.inn1Runs ?? '—'}
                </td>
                <td
                  className="is-num"
                  style={{ color: row.inn1Wickets > 0 ? 'var(--red-text)' : undefined }}
                >
                  {row.inn1Runs !== null ? row.inn1Wickets : '—'}
                </td>
                <td className="is-num" style={{ fontWeight: 600 }}>
                  {row.inn2Runs ?? '—'}
                </td>
                <td
                  className="is-num"
                  style={{ color: row.inn2Wickets > 0 ? 'var(--red-text)' : undefined }}
                >
                  {row.inn2Runs !== null ? row.inn2Wickets : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

'use client';

import { useMemo } from 'react';
import { EmptyState, SectionHeader } from '@/components/ui';
import { computeOverMomentum } from '@/lib/matchFormat';
import { useMatch } from '@/providers/MatchProvider';

export function MomentumPanel() {
  const { balls } = useMatch();
  const points = useMemo(() => computeOverMomentum(balls), [balls]);

  if (points.length === 0) {
    return (
      <section
        aria-label="Over momentum"
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
      >
        <SectionHeader title="Momentum" meta="Runs per over" />
        <EmptyState
          title="No overs recorded yet"
          description="Over-by-over run bars and wicket markers update live as balls arrive."
        />
      </section>
    );
  }

  const maxRuns = Math.max(12, ...points.map((p) => p.runs));
  const chartHeight = 140;
  const barWidth = 28;
  const gap = 12;
  const padLeft = 28;
  const padTop = 20;
  const padBottom = 28;
  const svgWidth = Math.max(320, padLeft + points.length * (barWidth + gap) + 16);
  const svgHeight = padTop + chartHeight + padBottom;

  return (
    <section
      aria-label="Over momentum"
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
    >
      <SectionHeader
        title="Momentum"
        meta={`${String(points.length)} over${points.length === 1 ? '' : 's'} · green runs / red wickets`}
      />

      <div className="kb-panel" style={{ overflowX: 'auto' }}>
        <svg
          role="img"
          aria-label="Bar chart of runs scored per over with wicket markers"
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${String(svgWidth)} ${String(svgHeight)}`}
          style={{ display: 'block', maxWidth: '100%', height: 'auto' }}
        >
          <title>Runs per over</title>
          <line
            x1={padLeft}
            y1={padTop + chartHeight}
            x2={svgWidth - 8}
            y2={padTop + chartHeight}
            stroke="#D8D8D0"
            strokeWidth={1}
          />
          <text
            x={padLeft - 6}
            y={padTop + 6}
            textAnchor="end"
            fontSize={10}
            fill="#525854"
            fontFamily="var(--font-mono)"
          >
            {maxRuns}
          </text>
          <text
            x={padLeft - 6}
            y={padTop + chartHeight}
            textAnchor="end"
            fontSize={10}
            fill="#525854"
            fontFamily="var(--font-mono)"
          >
            0
          </text>

          {points.map((point, index) => {
            const x = padLeft + index * (barWidth + gap);
            const barHeight = Math.max(2, Math.round((point.runs / maxRuns) * chartHeight));
            const y = padTop + chartHeight - barHeight;
            return (
              <g key={point.key}>
                <rect
                  x={x}
                  y={y}
                  width={barWidth}
                  height={barHeight}
                  rx={2}
                  fill={point.innings === 1 ? '#16834A' : '#171A18'}
                />
                {point.wickets > 0 ? (
                  <circle cx={x + barWidth / 2} cy={Math.max(8, y - 8)} r={4} fill="#C92A2A" />
                ) : null}
                <text
                  x={x + barWidth / 2}
                  y={padTop + chartHeight + 14}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#525854"
                  fontFamily="var(--font-mono)"
                >
                  {point.innings}.{point.over}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="kb-table-wrap">
        <table className="kb-table kb-table--compact">
          <caption className="sr-only">Over-by-over momentum breakdown</caption>
          <thead>
            <tr>
              <th scope="col">Inn.Over</th>
              <th scope="col" className="is-num">
                Runs
              </th>
              <th scope="col" className="is-num">
                Wkts
              </th>
              <th scope="col" className="is-num">
                Total
              </th>
              <th scope="col" className="is-num">
                Bucket
              </th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.key}>
                <td className="font-mono">
                  {point.innings}.{point.over}
                </td>
                <td className="is-num" style={{ fontWeight: 600 }}>
                  {point.runs}
                </td>
                <td
                  className="is-num"
                  style={{ color: point.wickets > 0 ? 'var(--red)' : undefined }}
                >
                  {point.wickets}
                </td>
                <td className="is-num">{point.cumulativeRuns}</td>
                <td className="is-num">{point.bucket}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import StyleguidePage from '../app/styleguide/page';
import { MatchCentre } from '../components/match/MatchCentre';
import { buildMatchAnnouncement } from '../lib/matchAnnouncer';
import { AuthProvider } from '../providers/AuthProvider';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

async function runAxeOnMarkup(markup: string, title: string): Promise<axe.Result[]> {
  const dom = new JSDOM(
    `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body>${markup}</body></html>`,
  );
  const results = await axe.run(dom.window.document.documentElement, {
    runOnly: {
      type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
    },
    rules: {
      // jsdom does not compute stylesheet colors; contrast is verified explicitly below.
      'color-contrast': { enabled: false },
    },
  });
  return results.violations;
}

function makeBall(overrides: Partial<Ball> & { seq: number }): Ball {
  return {
    matchId: 'demo',
    cycle: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBall: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Karthik Shetty',
    runsOffBat: 1,
    extras: 0,
    extraType: 'none',
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    commentary: null,
    timestamp: '2026-12-27T06:00:00.000Z',
    scoreboard: {
      innings: 1,
      runs: 1,
      wickets: 0,
      legalBalls: 1,
      overs: '0.1',
      runRate: 6,
      target: null,
    },
    ...overrides,
  };
}

describe('automated accessibility (axe-core + WCAG contrast)', () => {
  it('passes axe-core WCAG 2.1 AA on the MatchCentre shell and keeps only one polite live region', async () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(MatchCentre, { matchId: 'demo' }),
      ),
    );
    const violations = await runAxeOnMarkup(html, 'Krikbuzz Live');
    expect(violations).toEqual([]);

    const dom = new JSDOM(`<!DOCTYPE html><html lang="en"><body>${html}</body></html>`);
    const politeNodes = dom.window.document.querySelectorAll('[aria-live="polite"]');
    expect(politeNodes).toHaveLength(1);
    expect(politeNodes[0]?.className).toContain('sr-only');
  });

  it('passes axe-core WCAG 2.1 AA on /styleguide', async () => {
    const html = renderToStaticMarkup(React.createElement(StyleguidePage));
    const violations = await runAxeOnMarkup(html, 'Styleguide — Krikbuzz Live');
    expect(violations).toEqual([]);
  });

  it('passes axe-core WCAG 2.1 AA on dialog, table, radiogroup, and drawer markup', async () => {
    const markup = `
      <main>
        <div role="dialog" aria-modal="true" aria-labelledby="dlg-t">
          <h2 id="dlg-t">Log in</h2>
          <label for="e1">Email</label>
          <input id="e1" type="email" />
          <label for="p1">Password</label>
          <input id="p1" type="password" />
          <button type="submit">Log in</button>
          <button type="button" aria-label="Close sign in dialog">Close</button>
        </div>
        <div role="radiogroup" aria-label="Run bucket">
          <button type="button" role="radio" aria-checked="true">0-5</button>
          <button type="button" role="radio" aria-checked="false" tabindex="-1">6-10</button>
          <button type="button" role="radio" aria-checked="false" tabindex="-1">11+</button>
        </div>
        <table>
          <caption>Batting scorecard</caption>
          <thead>
            <tr><th scope="col">Batter</th><th scope="col">R</th></tr>
          </thead>
          <tbody>
            <tr><td>Aarav Kulkarni</td><td>12</td></tr>
          </tbody>
        </table>
        <span class="kb-outcome kb-outcome--wicket" role="img" aria-label="Wicket">W</span>
      </main>
    `;
    const violations = await runAxeOnMarkup(markup, 'Interactive widgets');
    expect(violations).toEqual([]);
  });

  it('meets WCAG AA contrast across all editorial design token pairs', () => {
    const textPairs: [string, string, string][] = [
      ['ink on bg', '#171A18', '#F5F5F0'],
      ['secondary on bg', '#525854', '#F5F5F0'],
      ['secondary on surface', '#525854', '#FFFFFF'],
      ['secondary on subtle', '#525854', '#ECECE6'],
      ['green-text on bg', '#126E3E', '#F5F5F0'],
      ['green-text on surface', '#126E3E', '#FFFFFF'],
      ['green-text on green-tint', '#126E3E', '#E6F2EB'],
      ['white on green-fill', '#FFFFFF', '#16834A'],
      ['white on red', '#FFFFFF', '#C92A2A'],
      ['red on red-tint', '#C92A2A', '#FBEAEA'],
      ['bg on charcoal', '#F5F5F0', '#171A18'],
      ['muted light on charcoal', '#B8BDB8', '#171A18'],
      ['result green on charcoal', '#8EE0AD', '#171A18'],
    ];

    for (const [label, fg, bg] of textPairs) {
      expect(contrastRatio(fg, bg), `${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(4.5);
    }

    // Non-text focus ring checks (>= 3:1).
    expect(contrastRatio('#16834A', '#F5F5F0')).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio('#FFFFFF', '#171A18')).toBeGreaterThanOrEqual(3.0);
  });
});

describe('buildMatchAnnouncement', () => {
  it('stays silent on initial load and non-wicket non-over-end deliveries', () => {
    expect(buildMatchAnnouncement(0, [makeBall({ seq: 1, isWicket: true })])).toEqual({
      text: null,
      nextSeenMaxSeq: 1,
    });
    expect(buildMatchAnnouncement(1, [makeBall({ seq: 2, runsOffBat: 4, totalRuns: 4 })])).toEqual({
      text: null,
      nextSeenMaxSeq: 2,
    });
  });

  it('announces wickets, completed overs, and combines both when a wicket falls on ball 6', () => {
    const wicket = buildMatchAnnouncement(2, [
      makeBall({
        seq: 3,
        ballInOver: 3,
        runsOffBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Aarav Kulkarni',
        scoreboard: {
          innings: 1,
          runs: 22,
          wickets: 1,
          legalBalls: 3,
          overs: '0.3',
          runRate: 44,
          target: null,
        },
      }),
    ]);
    expect(wicket.text).toContain('Wicket. Aarav Kulkarni, bowled.');

    const overEndAndWicket = buildMatchAnnouncement(5, [
      makeBall({ seq: 1, ballInOver: 1, totalRuns: 1 }),
      makeBall({ seq: 2, ballInOver: 2, totalRuns: 4 }),
      makeBall({ seq: 3, ballInOver: 3, totalRuns: 0 }),
      makeBall({ seq: 4, ballInOver: 4, totalRuns: 2 }),
      makeBall({ seq: 5, ballInOver: 5, totalRuns: 1 }),
      makeBall({
        seq: 6,
        ballInOver: 6,
        legalBall: true,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'lbw',
        dismissedBatter: 'Rohan Deshmukh',
        scoreboard: {
          innings: 1,
          runs: 8,
          wickets: 1,
          legalBalls: 6,
          overs: '1.0',
          runRate: 8,
          target: null,
        },
      }),
    ]);
    expect(overEndAndWicket.text).toContain('Wicket. Rohan Deshmukh, lbw.');
    expect(overEndAndWicket.text).toContain('End of over 1. 8 runs in the over.');
  });

  it('keeps WCAG 2.1 AA contrast (>= 4.5:1) across all dark mode token pairs', () => {
    const pairs: [string, string, string][] = [
      ['ink on bg', '#f0f0ea', '#0f1210'],
      ['ink on surface', '#f0f0ea', '#171a18'],
      ['secondary on bg', '#a7aea8', '#0f1210'],
      ['secondary on surface', '#a7aea8', '#171a18'],
      ['secondary on subtle', '#a7aea8', '#1f2421'],
      ['green-text on surface', '#56c988', '#171a18'],
      ['green-text on green-tint', '#56c988', '#13281d'],
      ['red-text on surface', '#f27878', '#171a18'],
      ['red-text on red-tint', '#f27878', '#2d1616'],
      ['white on green-fill', '#ffffff', '#16834a'],
      ['white on red-fill', '#ffffff', '#c92a2a'],
      ['board fg on board bg', '#f0f0ea', '#141815'],
    ];
    for (const [label, fg, bg] of pairs) {
      expect(contrastRatio(fg, bg), `${label} contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

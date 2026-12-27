import type { Pool } from 'pg';
import {
  llmInningsSummaryOutputSchema,
  type Innings,
  type InningsScorecard,
  type InningsSummary,
  type WsSummaryMessage,
} from '@krikbuzz/shared';
import type { LlmAdapter } from '../llm/adapter.js';
import type { MatchEventBus } from '../realtime/eventBus.js';

export interface SummaryJob {
  matchId: string;
  cycle: number;
  innings: Innings;
  scorecard: InningsScorecard;
}

export interface InningsSummaryStore {
  saveSummary(summary: InningsSummary, source: 'ai' | 'template'): Promise<boolean>;
}

export interface InningsSummaryWorkerOptions {
  llm: LlmAdapter | null;
  store: InningsSummaryStore;
  eventBus: MatchEventBus;
  isLeader: () => boolean;
  timeoutMs?: number;
  now?: () => Date;
  logger?: Pick<Console, 'info' | 'warn'>;
}

const SUMMARY_SYSTEM_PROMPT = [
  'Write a grounded cricket innings summary and exactly 3 concise highlights.',
  'Use ONLY the numbers, player names, and team names in the provided JSON scorecard.',
  'Never invent any statistic, record, or history.',
  'Return strict JSON: {"summary": "...", "highlights": ["...", "...", "..."]}.',
].join('\n');

export function buildTemplateInningsSummary(
  matchId: string,
  cycle: number,
  scorecard: InningsScorecard,
  createdAt: string,
): InningsSummary {
  const topBatter = [...scorecard.batters].sort((a, b) => b.runs - a.runs)[0];
  const bestBowler = [...scorecard.bowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runs - b.runs,
  )[0];

  const highlight1 = `${scorecard.battingTeam} posted ${String(scorecard.runs)}/${String(scorecard.wickets)} in ${scorecard.overs} overs (RR ${String(scorecard.runRate)}).`;
  const highlight2 = topBatter
    ? `Top scorer: ${topBatter.name} with ${String(topBatter.runs)} off ${String(topBatter.balls)} balls.`
    : `Extras contributed ${String(scorecard.extras.total)} runs.`;
  const highlight3 = bestBowler
    ? `Leading bowler: ${bestBowler.name} with ${String(bestBowler.wickets)}/${String(bestBowler.runs)} in ${bestBowler.overs} overs.`
    : `Fall of wickets recorded: ${String(scorecard.fallOfWickets.length)}.`;

  return {
    matchId,
    cycle,
    innings: scorecard.innings,
    summary: highlight1,
    highlights: [highlight1, highlight2, highlight3],
    createdAt,
  };
}

/**
 * Leader-gated, non-blocking worker that saves and publishes a 3-highlight innings summary
 * when an innings ends. Falls back to grounded templates if the LLM is unavailable or fails.
 */
export class InningsSummaryWorker {
  private readonly inflightKeys = new Set<string>();
  private readonly now: () => Date;
  private readonly logger: Pick<Console, 'info' | 'warn'>;
  private pending: Promise<void>[] = [];

  constructor(private readonly options: InningsSummaryWorkerOptions) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? console;
  }

  enqueue(job: SummaryJob): void {
    if (!this.options.isLeader()) {
      return;
    }
    const key = `${job.matchId}:${String(job.cycle)}:${String(job.innings)}`;
    if (this.inflightKeys.has(key)) {
      return;
    }
    this.inflightKeys.add(key);

    const task = this.processJob(job).finally(() => {
      this.inflightKeys.delete(key);
      this.pending = this.pending.filter((item) => item !== task);
    });
    this.pending.push(task);
  }

  async waitForIdle(): Promise<void> {
    if (this.pending.length === 0) {
      return;
    }
    await Promise.allSettled([...this.pending]);
  }

  private async processJob(job: SummaryJob): Promise<void> {
    const createdAt = this.now().toISOString();
    let source: 'ai' | 'template' = 'template';
    let summary = buildTemplateInningsSummary(job.matchId, job.cycle, job.scorecard, createdAt);

    if (this.options.llm) {
      const generated = await this.options.llm.generateJson(
        {
          systemPrompt: SUMMARY_SYSTEM_PROMPT,
          userPrompt: JSON.stringify({
            battingTeam: job.scorecard.battingTeam,
            bowlingTeam: job.scorecard.bowlingTeam,
            innings: job.scorecard.innings,
            runs: job.scorecard.runs,
            wickets: job.scorecard.wickets,
            overs: job.scorecard.overs,
            runRate: job.scorecard.runRate,
            extras: job.scorecard.extras,
            batters: job.scorecard.batters,
            bowlers: job.scorecard.bowlers,
          }),
          ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
          temperature: 0.2,
          maxOutputTokens: 220,
        },
        llmInningsSummaryOutputSchema,
      );

      if (generated) {
        source = 'ai';
        summary = {
          matchId: job.matchId,
          cycle: job.cycle,
          innings: job.innings,
          summary: generated.summary,
          highlights: generated.highlights,
          createdAt,
        };
      }
    }

    try {
      const saved = await this.options.store.saveSummary(summary, source);
      if (saved) {
        const message: WsSummaryMessage = {
          type: 'summary',
          data: summary,
        };
        await this.options.eventBus.publish(job.matchId, message);
        this.logger.info(
          `Innings summary saved (${source}) for ${job.matchId} cycle=${String(job.cycle)} innings=${String(job.innings)}`,
        );
      }
    } catch (error) {
      this.logger.warn('Failed to save or publish innings summary:', error);
    }
  }
}

export class PostgresInningsSummaryStore implements InningsSummaryStore {
  constructor(private readonly pool: Pool) {}

  async saveSummary(summary: InningsSummary, source: 'ai' | 'template'): Promise<boolean> {
    const result = await this.pool.query(
      `
      INSERT INTO innings_summaries (
        match_id, cycle, innings, summary, highlights, source, created_at
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
      ON CONFLICT (match_id, cycle, innings) DO NOTHING
      `,
      [
        summary.matchId,
        summary.cycle,
        summary.innings,
        summary.summary,
        JSON.stringify(summary.highlights),
        source,
        summary.createdAt,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }
}

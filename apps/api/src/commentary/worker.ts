import type { Pool } from 'pg';
import {
  llmCommentaryOutputSchema,
  matchRosterSchema,
  type ScorecardExtraType,
  type ScorecardWicketType,
  type WsCommentaryMessage,
} from '@krikbuzz/shared';
import type { LlmAdapter } from '../llm/adapter.js';
import type { MatchEventBus } from '../realtime/eventBus.js';
import { buildTemplateCommentary } from './templates.js';
import {
  validateCommentaryLine,
  type CommentaryBallFact,
  type CommentaryValidationContext,
} from './validator.js';

export const DEFAULT_COMMENTARY_QUEUE_MAX = 20;
export const DEFAULT_COMMENTARY_CONCURRENCY = 2;
export const DEFAULT_SWEEPER_INTERVAL_MS = 15_000;
export const DEFAULT_SWEEPER_LOOKBACK_SECONDS = 180;
export const DEFAULT_SWEEPER_BATCH_SIZE = 10;

export interface CommentaryJob {
  matchId: string;
  ball: CommentaryBallFact;
  context: CommentaryValidationContext;
}

export interface CommentaryStore {
  saveCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'ai' | 'template',
  ): Promise<boolean>;
  findRecentMissingCommentary(
    matchId: string,
    lookbackSeconds: number,
    limit: number,
  ): Promise<CommentaryJob[]>;
}

export interface CommentaryStats {
  ai: number;
  template: number;
  rejected: number;
  queueDepth: number;
  inFlight: number;
  aiShare: number;
}

export interface CommentaryWorkerOptions {
  matchId: string;
  llm: LlmAdapter | null;
  store: CommentaryStore;
  eventBus: MatchEventBus;
  isLeader: () => boolean;
  maxQueueSize?: number;
  concurrency?: number;
  sweeperIntervalMs?: number;
  sweeperLookbackSeconds?: number;
  sweeperBatchSize?: number;
  timeoutMs?: number;
  now?: () => number;
  logger?: Pick<Console, 'info' | 'warn'>;
}

const SYSTEM_PROMPT = [
  'You write exactly one short cricket commentary line (under 140 characters) for a single delivery.',
  'Use ONLY the JSON facts provided for this ball.',
  'Strict rules:',
  '- Never mention match totals, scores, targets, run rates, strike rates, partnerships, milestones, form, streaks, or history.',
  '- Never mention any player or team name not present in this ball JSON.',
  '- Never include any number or number word unless it matches this ball runs or extras (no ordinals like first/fourth, no fifty/hundred/hat-trick).',
  '- Return strict JSON matching: {"commentary":"..."}',
].join('\n');

function buildUserPrompt(ball: CommentaryBallFact): string {
  return JSON.stringify({
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    extras: ball.extras,
    extraType: ball.extraType,
    isLegal: ball.isLegal,
    wicketType: ball.wicketType,
    playerOut: ball.playerOut,
  });
}

function jobKey(matchId: string, seq: number): string {
  return `${matchId}:${String(seq)}`;
}

/**
 * Asynchronous, non-blocking ball commentary worker.
 * - Runs only on the simulator lock holder.
 * - Bounded queue with concurrency=2 so slow/hanging LLM calls never stall live balls.
 * - Honors provider HTTP 429 Retry-After by falling back to templates until the backoff expires.
 * - Persists commentary to Postgres before publishing `type: "commentary"`.
 */
export class CommentaryWorker {
  private readonly queue: CommentaryJob[] = [];
  private readonly seen = new Set<string>();
  private readonly maxQueueSize: number;
  private readonly concurrency: number;
  private readonly sweeperIntervalMs: number;
  private readonly sweeperLookbackSeconds: number;
  private readonly sweeperBatchSize: number;
  private readonly now: () => number;
  private readonly logger: Pick<Console, 'info' | 'warn'>;

  private activeWorkers = 0;
  private rateLimitUntilMs = 0;
  private sweeperTimer: NodeJS.Timeout | null = null;
  private running = false;

  private aiCount = 0;
  private templateCount = 0;
  private rejectedCount = 0;
  private readonly drainWaiters: (() => void)[] = [];

  constructor(private readonly options: CommentaryWorkerOptions) {
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_COMMENTARY_QUEUE_MAX;
    this.concurrency = options.concurrency ?? DEFAULT_COMMENTARY_CONCURRENCY;
    this.sweeperIntervalMs = options.sweeperIntervalMs ?? DEFAULT_SWEEPER_INTERVAL_MS;
    this.sweeperLookbackSeconds =
      options.sweeperLookbackSeconds ?? DEFAULT_SWEEPER_LOOKBACK_SECONDS;
    this.sweeperBatchSize = options.sweeperBatchSize ?? DEFAULT_SWEEPER_BATCH_SIZE;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? console;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.sweeperTimer = setInterval(() => {
      void this.sweepOnce();
    }, this.sweeperIntervalMs);
    this.sweeperTimer.unref();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.sweeperTimer !== null) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
    await this.waitForIdle();
  }

  getStats(): CommentaryStats {
    const total = this.aiCount + this.templateCount;
    return {
      ai: this.aiCount,
      template: this.templateCount,
      rejected: this.rejectedCount,
      queueDepth: this.queue.length,
      inFlight: this.activeWorkers,
      aiShare: total === 0 ? 0 : Math.round((this.aiCount / total) * 1000) / 1000,
    };
  }

  /**
   * Non-blocking enqueue called after the ball event is already broadcast.
   * Immediately falls back to a template if the queue is full.
   */
  enqueue(job: CommentaryJob): void {
    if (!this.options.isLeader()) {
      return;
    }
    const key = jobKey(job.matchId, job.ball.seq);
    if (this.seen.has(key)) {
      return;
    }
    this.seen.add(key);

    if (this.queue.length >= this.maxQueueSize) {
      void this.saveAndPublishTemplate(job, 'queue_full').finally(() => {
        this.seen.delete(key);
        this.notifyIfIdle();
      });
      return;
    }

    this.queue.push(job);
    this.pump();
  }

  async sweepOnce(): Promise<number> {
    if (!this.options.isLeader()) {
      return 0;
    }
    try {
      const missing = await this.options.store.findRecentMissingCommentary(
        this.options.matchId,
        this.sweeperLookbackSeconds,
        this.sweeperBatchSize,
      );
      let queued = 0;
      for (const job of missing) {
        const key = jobKey(job.matchId, job.ball.seq);
        if (!this.seen.has(key)) {
          this.enqueue(job);
          queued += 1;
        }
      }
      return queued;
    } catch (error) {
      this.logger.warn('Commentary sweeper failed:', error);
      return 0;
    }
  }

  waitForIdle(): Promise<void> {
    if (this.queue.length === 0 && this.activeWorkers === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  private pump(): void {
    while (this.activeWorkers < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job) {
        break;
      }
      this.activeWorkers += 1;
      void this.processJob(job).finally(() => {
        this.activeWorkers -= 1;
        this.seen.delete(jobKey(job.matchId, job.ball.seq));
        this.pump();
        this.notifyIfIdle();
      });
    }
  }

  private notifyIfIdle(): void {
    if (this.queue.length === 0 && this.activeWorkers === 0) {
      const waiters = this.drainWaiters.splice(0);
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private async processJob(job: CommentaryJob): Promise<void> {
    if (!this.options.llm || this.now() < this.rateLimitUntilMs) {
      await this.saveAndPublishTemplate(
        job,
        this.options.llm ? 'rate_limited_backoff' : 'llm_disabled',
      );
      return;
    }

    const generated = await this.options.llm.generateJson(
      {
        systemPrompt: SYSTEM_PROMPT,
        userPrompt: buildUserPrompt(job.ball),
        ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
        temperature: 0.4,
        maxOutputTokens: 100,
        onRateLimit: (retryAfterMs) => {
          this.rateLimitUntilMs = Math.max(this.rateLimitUntilMs, this.now() + retryAfterMs);
        },
      },
      llmCommentaryOutputSchema,
    );

    if (!generated) {
      await this.saveAndPublishTemplate(job, 'llm_unavailable');
      return;
    }

    const verdict = validateCommentaryLine(generated.commentary, job.context);
    if (!verdict.ok) {
      this.rejectedCount += 1;
      this.logger.warn(
        `Commentary rejected seq=${String(job.ball.seq)} reason=${verdict.reason}: ${verdict.detail}`,
      );
      await this.saveAndPublishTemplate(job, `rejected:${verdict.reason}`);
      return;
    }

    const saved = await this.options.store.saveCommentary(
      job.matchId,
      job.ball.seq,
      verdict.line,
      'ai',
    );
    if (saved) {
      this.aiCount += 1;
      await this.publishCommentary(job.matchId, job.ball.seq, verdict.line);
      this.logCounts('ai');
    }
  }

  private async saveAndPublishTemplate(job: CommentaryJob, fallbackReason: string): Promise<void> {
    const line = buildTemplateCommentary(job.ball);
    const saved = await this.options.store.saveCommentary(
      job.matchId,
      job.ball.seq,
      line,
      'template',
    );
    if (saved) {
      this.templateCount += 1;
      await this.publishCommentary(job.matchId, job.ball.seq, line);
      this.logCounts(`template:${fallbackReason}`);
    }
  }

  private async publishCommentary(matchId: string, seq: number, commentary: string): Promise<void> {
    const message: WsCommentaryMessage = {
      type: 'commentary',
      matchId,
      seq,
      commentary,
    };
    await this.options.eventBus.publish(matchId, message);
  }

  private logCounts(lastOutcome: string): void {
    const stats = this.getStats();
    this.logger.info(
      `Commentary [${lastOutcome}] ai=${String(stats.ai)} template=${String(stats.template)} rejected=${String(stats.rejected)}`,
    );
  }
}

interface MissingBallRow {
  match_id: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  is_legal: boolean;
  batting_team: string;
  bowling_team: string;
  batter: string;
  non_striker: string;
  bowler: string;
  runs_bat: number;
  extras: number;
  extra_type: ScorecardExtraType;
  wicket_type: ScorecardWicketType | null;
  player_out: string | null;
  roster_json: unknown;
}

export function buildValidationContextFromRoster(
  ball: CommentaryBallFact,
  rosterJson: unknown,
): CommentaryValidationContext {
  const roster = matchRosterSchema.parse(rosterJson);
  const allPlayerNames = [
    ...roster.teamA.players.map((p) => p.name),
    ...roster.teamB.players.map((p) => p.name),
  ];
  const allTeamNames = [
    roster.teamA.name,
    roster.teamA.shortName,
    roster.teamB.name,
    roster.teamB.shortName,
  ];
  return { ball, allPlayerNames, allTeamNames };
}

export class PostgresCommentaryStore implements CommentaryStore {
  constructor(private readonly pool: Pool) {}

  async saveCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'ai' | 'template',
  ): Promise<boolean> {
    const result = await this.pool.query(
      `
      UPDATE balls
      SET commentary = $3,
          commentary_source = $4
      WHERE match_id = $1
        AND seq = $2
        AND commentary IS NULL
      `,
      [matchId, seq, commentary, source],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async findRecentMissingCommentary(
    matchId: string,
    lookbackSeconds: number,
    limit: number,
  ): Promise<CommentaryJob[]> {
    const result = await this.pool.query<MissingBallRow>(
      `
      SELECT
        b.match_id, b.seq, b.innings, b.over, b.ball, b.is_legal,
        b.batting_team, b.bowling_team, b.batter, b.non_striker, b.bowler,
        b.runs_bat, b.extras, b.extra_type, b.wicket_type, b.player_out,
        m.roster_json
      FROM balls b
      JOIN matches m ON m.id = b.match_id
      WHERE b.match_id = $1
        AND b.commentary IS NULL
        AND b.server_ts >= NOW() - make_interval(secs => $2)
      ORDER BY b.seq ASC
      LIMIT $3
      `,
      [matchId, lookbackSeconds, limit],
    );

    return result.rows.map((row) => {
      const ball: CommentaryBallFact = {
        seq: row.seq,
        innings: row.innings,
        over: row.over,
        ball: row.ball,
        isLegal: row.is_legal,
        battingTeam: row.batting_team,
        bowlingTeam: row.bowling_team,
        batter: row.batter,
        nonStriker: row.non_striker,
        bowler: row.bowler,
        runsBat: row.runs_bat,
        extras: row.extras,
        extraType: row.extra_type,
        wicketType: row.wicket_type,
        playerOut: row.player_out,
      };
      return {
        matchId: row.match_id,
        ball,
        context: buildValidationContextFromRoster(ball, row.roster_json),
      };
    });
  }
}

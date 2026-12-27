import type { Pool } from 'pg';
import {
  computeOvers,
  computeRunRate,
  llmInningsSummaryOutputSchema,
  matchRosterSchema,
  type Innings,
  type InningsSummary,
  type LlmInningsSummaryOutput,
  type MatchRoster,
  type WsInningsSummaryMessage,
} from '@krikbuzz/shared';
import type { LlmAdapter } from '../llm/adapter.js';
import type { MatchEventBus } from '../realtime/eventBus.js';

export const DEFAULT_SUMMARY_SWEEPER_INTERVAL_MS = 15_000;

export interface InningsHighlightFacts {
  matchId: string;
  cycle: number;
  innings: Innings;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  topScorer: { name: string; runs: number; balls: number } | null;
  bestBowler: { name: string; wickets: number; runs: number; overs: string } | null;
  biggestOver: { over: number; runs: number; wickets: number; bowler: string } | null;
  allPlayerNames: string[];
  allTeamNames: string[];
}

export interface PendingSummaryTarget {
  matchId: string;
  cycle: number;
  innings: Innings;
}

export interface InningsSummaryStore {
  hasSummary(matchId: string, cycle: number, innings: Innings): Promise<boolean>;
  computeHighlightFacts(
    matchId: string,
    cycle: number,
    innings: Innings,
  ): Promise<InningsHighlightFacts | null>;
  saveSummary(summary: InningsSummary, source: 'ai' | 'template'): Promise<boolean>;
  listSummaries(matchId: string): Promise<InningsSummary[] | null>;
  findMissingCompletedInnings(matchId: string): Promise<PendingSummaryTarget[]>;
}

export interface SummaryJob {
  matchId: string;
  cycle: number;
  innings: Innings;
}

export interface InningsSummaryWorkerOptions {
  matchId: string;
  llm: LlmAdapter | null;
  store: InningsSummaryStore;
  eventBus: MatchEventBus;
  isLeader: () => boolean;
  sweeperIntervalMs?: number;
  timeoutMs?: number;
  now?: () => Date;
  logger?: Pick<Console, 'info' | 'warn'>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenizeName(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((token) => token.length >= 3);
}

function collectAllowedNumbers(facts: InningsHighlightFacts): {
  allowedInts: Set<number>;
  allowedDecimals: Set<string>;
} {
  const allowedInts = new Set<number>([
    facts.innings,
    facts.runs,
    facts.wickets,
    facts.legalBalls,
    facts.runRate,
  ]);
  const allowedDecimals = new Set<string>([
    facts.overs,
    String(facts.runRate),
    facts.runRate.toFixed(2),
  ]);

  if (facts.topScorer) {
    allowedInts.add(facts.topScorer.runs);
    allowedInts.add(facts.topScorer.balls);
  }
  if (facts.bestBowler) {
    allowedInts.add(facts.bestBowler.wickets);
    allowedInts.add(facts.bestBowler.runs);
    allowedDecimals.add(facts.bestBowler.overs);
  }
  if (facts.biggestOver) {
    allowedInts.add(facts.biggestOver.over);
    allowedInts.add(facts.biggestOver.runs);
    allowedInts.add(facts.biggestOver.wickets);
  }

  for (const dec of allowedDecimals) {
    for (const part of dec.split('.')) {
      const n = Number(part);
      if (Number.isInteger(n)) {
        allowedInts.add(n);
      }
    }
  }

  return { allowedInts, allowedDecimals };
}

/** Validates that LLM-phrased summary and all 3 highlights only reference SQL-grounded numbers and names. */
export function validateInningsSummaryOutput(
  output: LlmInningsSummaryOutput,
  facts: InningsHighlightFacts,
): boolean {
  const texts = [output.summary, ...output.highlights];
  const { allowedInts, allowedDecimals } = collectAllowedNumbers(facts);

  const allowedPlayers = new Set(
    [facts.topScorer?.name, facts.bestBowler?.name, facts.biggestOver?.bowler]
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      .map((name) => name.toLowerCase()),
  );
  const allowedTeams = new Set([facts.battingTeam.toLowerCase(), facts.bowlingTeam.toLowerCase()]);

  const allowedTokens = new Set<string>();
  for (const name of [...allowedPlayers, ...allowedTeams]) {
    for (const part of tokenizeName(name)) {
      allowedTokens.add(part);
    }
  }

  for (const text of texts) {
    const trimmed = text.trim();
    if (trimmed.length === 0 || /[\r\n]/.test(trimmed)) {
      return false;
    }

    const numericTokens = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
    for (const token of numericTokens) {
      if (token.includes('.')) {
        if (!allowedDecimals.has(token) && !allowedInts.has(Number(token))) {
          return false;
        }
      } else if (!allowedInts.has(Number(token))) {
        return false;
      }
    }

    const lower = trimmed.toLowerCase();
    for (const player of facts.allPlayerNames) {
      const pLower = player.toLowerCase();
      if (allowedPlayers.has(pLower)) continue;
      if (new RegExp(`\\b${escapeRegExp(pLower)}\\b`, 'i').test(lower)) {
        return false;
      }
      for (const part of tokenizeName(pLower)) {
        if (
          !allowedTokens.has(part) &&
          new RegExp(`\\b${escapeRegExp(part)}\\b`, 'i').test(lower)
        ) {
          return false;
        }
      }
    }

    for (const team of facts.allTeamNames) {
      const tLower = team.toLowerCase();
      if (allowedTeams.has(tLower)) continue;
      if (new RegExp(`\\b${escapeRegExp(tLower)}\\b`, 'i').test(lower)) {
        return false;
      }
    }

    const ALLOWED_START_WORDS = new Set([
      'top',
      'best',
      'biggest',
      'over',
      'innings',
      'strong',
      'solid',
      'big',
      'dominant',
      'commanding',
      'sharp',
      'crisp',
      'clinical',
      'tight',
      'great',
      'impressive',
      'notable',
      'standout',
      'summary',
      'the',
      'a',
      'an',
      'in',
      'after',
      'with',
      'from',
      'during',
      'despite',
      'powered',
      'led',
      'key',
      'batting',
      'bowling',
      'total',
      'final',
    ]);

    const words = trimmed.match(/[A-Za-z]+/g) ?? [];
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      if (!word || !/^[A-Z]/.test(word)) continue;
      const lowerWord = word.toLowerCase();
      if (allowedTokens.has(lowerWord)) continue;
      if (word === 'RR' || word === 'Innings' || word === 'Over') continue;
      if (i === 0 && ALLOWED_START_WORDS.has(lowerWord)) continue;
      const precededByEnd =
        i > 0 &&
        ALLOWED_START_WORDS.has(lowerWord) &&
        new RegExp(`[.!?]\\s+${escapeRegExp(word)}\\b`).test(trimmed);
      if (!precededByEnd) {
        return false;
      }
    }
  }

  return true;
}

export function buildTemplateInningsSummary(
  facts: InningsHighlightFacts,
  createdAt: string,
): InningsSummary {
  const summaryLine = `${facts.battingTeam} finished innings ${String(facts.innings)} at ${String(facts.runs)}/${String(facts.wickets)} in ${facts.overs} overs (RR ${String(facts.runRate)}).`;
  const h1 = facts.topScorer
    ? `Top scorer: ${facts.topScorer.name} scored ${String(facts.topScorer.runs)} off ${String(facts.topScorer.balls)} balls.`
    : `${facts.battingTeam} totaled ${String(facts.runs)}/${String(facts.wickets)} in ${facts.overs} overs.`;
  const h2 = facts.bestBowler
    ? `Best bowling: ${facts.bestBowler.name} took ${String(facts.bestBowler.wickets)}/${String(facts.bestBowler.runs)} in ${facts.bestBowler.overs} overs.`
    : `${facts.bowlingTeam} conceded ${String(facts.runs)} runs in ${facts.overs} overs.`;
  const h3 = facts.biggestOver
    ? `Biggest over: over ${String(facts.biggestOver.over)} by ${facts.biggestOver.bowler} produced ${String(facts.biggestOver.runs)} runs.`
    : `Run rate finished at ${String(facts.runRate)}.`;

  return {
    matchId: facts.matchId,
    cycle: facts.cycle,
    innings: facts.innings,
    summary: summaryLine,
    highlights: [h1, h2, h3],
    source: 'template',
    createdAt,
  };
}

const SUMMARY_SYSTEM_PROMPT = [
  'Rephrase the 3 provided SQL-computed cricket innings highlights into crisp natural language.',
  'Use ONLY the exact numbers, player names, and team names in the JSON input.',
  'Never invent any extra number, statistic, player name, team name, or claim.',
  'Return strict JSON: {"summary": "...", "highlights": ["...", "...", "..."]}.',
].join('\n');

/**
 * Leader-gated, non-blocking worker that computes 3 SQL highlights when an innings ends,
 * phrases them via LLM with strict number/name validation (template fallback),
 * persists exactly once per (match_id, cycle, innings), and publishes `type: "innings_summary"`.
 */
export class InningsSummaryWorker {
  private readonly inflightKeys = new Set<string>();
  private readonly sweeperIntervalMs: number;
  private readonly now: () => Date;
  private readonly logger: Pick<Console, 'info' | 'warn'>;
  private sweeperTimer: NodeJS.Timeout | null = null;
  private running = false;
  private pending: Promise<void>[] = [];

  constructor(private readonly options: InningsSummaryWorkerOptions) {
    this.sweeperIntervalMs = options.sweeperIntervalMs ?? DEFAULT_SUMMARY_SWEEPER_INTERVAL_MS;
    this.now = options.now ?? (() => new Date());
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

  async sweepOnce(): Promise<number> {
    if (!this.options.isLeader()) {
      return 0;
    }
    try {
      const missing = await this.options.store.findMissingCompletedInnings(this.options.matchId);
      let queued = 0;
      for (const target of missing) {
        const key = `${target.matchId}:${String(target.cycle)}:${String(target.innings)}`;
        if (!this.inflightKeys.has(key)) {
          this.enqueue(target);
          queued += 1;
        }
      }
      return queued;
    } catch (error) {
      this.logger.warn('Innings summary sweeper failed:', error);
      return 0;
    }
  }

  async waitForIdle(): Promise<void> {
    if (this.pending.length === 0) {
      return;
    }
    await Promise.allSettled([...this.pending]);
  }

  private async processJob(job: SummaryJob): Promise<void> {
    try {
      const alreadyExists = await this.options.store.hasSummary(
        job.matchId,
        job.cycle,
        job.innings,
      );
      if (alreadyExists) {
        return;
      }

      const facts = await this.options.store.computeHighlightFacts(
        job.matchId,
        job.cycle,
        job.innings,
      );
      if (!facts) {
        return;
      }

      const createdAt = this.now().toISOString();
      let summary = buildTemplateInningsSummary(facts, createdAt);
      let source: 'ai' | 'template' = 'template';

      if (this.options.llm) {
        const generated = await this.options.llm.generateJson(
          {
            systemPrompt: SUMMARY_SYSTEM_PROMPT,
            userPrompt: JSON.stringify({
              battingTeam: facts.battingTeam,
              bowlingTeam: facts.bowlingTeam,
              innings: facts.innings,
              runs: facts.runs,
              wickets: facts.wickets,
              overs: facts.overs,
              runRate: facts.runRate,
              topScorer: facts.topScorer,
              bestBowler: facts.bestBowler,
              biggestOver: facts.biggestOver,
            }),
            ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
            temperature: 0.2,
            maxOutputTokens: 220,
          },
          llmInningsSummaryOutputSchema,
        );

        if (generated && validateInningsSummaryOutput(generated, facts)) {
          source = 'ai';
          summary = {
            matchId: job.matchId,
            cycle: job.cycle,
            innings: job.innings,
            summary: generated.summary,
            highlights: generated.highlights,
            source: 'ai',
            createdAt,
          };
        } else if (generated) {
          this.logger.warn(
            `Innings summary LLM output rejected for ${job.matchId} cycle=${String(job.cycle)} innings=${String(job.innings)}; using template`,
          );
        }
      }

      const saved = await this.options.store.saveSummary(summary, source);
      if (saved) {
        const message: WsInningsSummaryMessage = {
          type: 'innings_summary',
          data: summary,
        };
        await this.options.eventBus.publish(job.matchId, message);
        this.logger.info(
          `Innings summary saved (${source}) for ${job.matchId} cycle=${String(job.cycle)} innings=${String(job.innings)}`,
        );
      }
    } catch (error) {
      this.logger.warn('Failed to process innings summary:', error);
    }
  }
}

interface SummaryRow {
  match_id: string;
  cycle: number;
  innings: Innings;
  summary: string;
  highlights: unknown;
  source: 'ai' | 'template';
  created_at: Date;
}

function parseHighlightsTuple(raw: unknown): [string, string, string] {
  if (
    Array.isArray(raw) &&
    raw.length === 3 &&
    typeof raw[0] === 'string' &&
    typeof raw[1] === 'string' &&
    typeof raw[2] === 'string'
  ) {
    return [raw[0], raw[1], raw[2]];
  }
  return ['Innings completed.', 'Highlights unavailable.', 'Match continued.'];
}

export class PostgresInningsSummaryStore implements InningsSummaryStore {
  constructor(private readonly pool: Pool) {}

  async hasSummary(matchId: string, cycle: number, innings: Innings): Promise<boolean> {
    const result = await this.pool.query(
      'SELECT 1 FROM innings_summaries WHERE match_id = $1 AND cycle = $2 AND innings = $3 LIMIT 1',
      [matchId, cycle, innings],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async computeHighlightFacts(
    matchId: string,
    cycle: number,
    innings: Innings,
  ): Promise<InningsHighlightFacts | null> {
    const matchResult = await this.pool.query<{ roster_json: unknown }>(
      'SELECT roster_json FROM matches WHERE id = $1 LIMIT 1',
      [matchId],
    );
    const matchRow = matchResult.rows[0];
    if (!matchRow) {
      return null;
    }
    const roster: MatchRoster = matchRosterSchema.parse(matchRow.roster_json);

    const [totalsResult, topScorerResult, bestBowlerResult, biggestOverResult] = await Promise.all([
      this.pool.query<{
        batting_team: string | null;
        bowling_team: string | null;
        runs: number;
        wickets: number;
        legal_balls: number;
      }>(
        `
        SELECT
          MIN(batting_team) AS batting_team,
          MIN(bowling_team) AS bowling_team,
          COALESCE(SUM(runs_bat + extras), 0)::int AS runs,
          COUNT(*) FILTER (WHERE wicket_type IS NOT NULL)::int AS wickets,
          COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls
        FROM balls
        WHERE match_id = $1 AND cycle = $2 AND innings = $3
        `,
        [matchId, cycle, innings],
      ),
      this.pool.query<{ name: string; runs: number; balls: number }>(
        `
        SELECT
          batter AS name,
          SUM(runs_bat)::int AS runs,
          COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls
        FROM balls
        WHERE match_id = $1 AND cycle = $2 AND innings = $3
        GROUP BY batter
        ORDER BY runs DESC, balls ASC, batter ASC
        LIMIT 1
        `,
        [matchId, cycle, innings],
      ),
      this.pool.query<{
        name: string;
        wickets: number;
        runs_conceded: number;
        legal_balls: number;
      }>(
        `
        SELECT
          bowler AS name,
          COUNT(*) FILTER (WHERE wicket_type IS NOT NULL AND wicket_type <> 'run_out')::int AS wickets,
          SUM(
            CASE
              WHEN extra_type = 'wide' THEN extras
              WHEN extra_type = 'noball' THEN runs_bat + 1
              WHEN extra_type IN ('bye', 'legbye') THEN 0
              ELSE runs_bat
            END
          )::int AS runs_conceded,
          COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls
        FROM balls
        WHERE match_id = $1 AND cycle = $2 AND innings = $3
        GROUP BY bowler
        ORDER BY wickets DESC, runs_conceded ASC, legal_balls DESC, bowler ASC
        LIMIT 1
        `,
        [matchId, cycle, innings],
      ),
      this.pool.query<{ over: number; runs: number; wickets: number; bowler: string }>(
        `
        SELECT
          over,
          SUM(runs_bat + extras)::int AS runs,
          COUNT(*) FILTER (WHERE wicket_type IS NOT NULL)::int AS wickets,
          MIN(bowler) AS bowler
        FROM balls
        WHERE match_id = $1 AND cycle = $2 AND innings = $3
        GROUP BY over
        ORDER BY runs DESC, over ASC
        LIMIT 1
        `,
        [matchId, cycle, innings],
      ),
    ]);

    const totals = totalsResult.rows[0];
    if (!totals?.batting_team || !totals.bowling_team) {
      return null;
    }

    const topScorerRow = topScorerResult.rows[0];
    const bestBowlerRow = bestBowlerResult.rows[0];
    const biggestOverRow = biggestOverResult.rows[0];

    return {
      matchId,
      cycle,
      innings,
      battingTeam: totals.batting_team,
      bowlingTeam: totals.bowling_team,
      runs: totals.runs,
      wickets: totals.wickets,
      legalBalls: totals.legal_balls,
      overs: computeOvers(totals.legal_balls),
      runRate: computeRunRate(totals.runs, totals.legal_balls),
      topScorer: topScorerRow
        ? { name: topScorerRow.name, runs: topScorerRow.runs, balls: topScorerRow.balls }
        : null,
      bestBowler: bestBowlerRow
        ? {
            name: bestBowlerRow.name,
            wickets: bestBowlerRow.wickets,
            runs: bestBowlerRow.runs_conceded,
            overs: computeOvers(bestBowlerRow.legal_balls),
          }
        : null,
      biggestOver: biggestOverRow
        ? {
            over: biggestOverRow.over,
            runs: biggestOverRow.runs,
            wickets: biggestOverRow.wickets,
            bowler: biggestOverRow.bowler,
          }
        : null,
      allPlayerNames: [
        ...roster.teamA.players.map((p) => p.name),
        ...roster.teamB.players.map((p) => p.name),
      ],
      allTeamNames: [
        roster.teamA.name,
        roster.teamA.shortName,
        roster.teamB.name,
        roster.teamB.shortName,
      ],
    };
  }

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

  async listSummaries(matchId: string): Promise<InningsSummary[] | null> {
    const exists = await this.pool.query('SELECT 1 FROM matches WHERE id = $1 LIMIT 1', [matchId]);
    if (exists.rowCount === 0) {
      return null;
    }

    const result = await this.pool.query<SummaryRow>(
      `
      SELECT match_id, cycle, innings, summary, highlights, source, created_at
      FROM innings_summaries
      WHERE match_id = $1
      ORDER BY cycle DESC, innings DESC
      `,
      [matchId],
    );

    return result.rows.map((row) => ({
      matchId: row.match_id,
      cycle: row.cycle,
      innings: row.innings,
      summary: row.summary,
      highlights: parseHighlightsTuple(row.highlights),
      source: row.source,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async findMissingCompletedInnings(matchId: string): Promise<PendingSummaryTarget[]> {
    const result = await this.pool.query<{ match_id: string; cycle: number; innings: Innings }>(
      `
      SELECT b.match_id, b.cycle, b.innings
      FROM balls b
      JOIN matches m ON m.id = b.match_id
      LEFT JOIN innings_summaries s
        ON s.match_id = b.match_id AND s.cycle = b.cycle AND s.innings = b.innings
      WHERE b.match_id = $1
        AND s.match_id IS NULL
      GROUP BY b.match_id, b.cycle, b.innings, m.total_overs, m.current_cycle, m.current_innings
      HAVING
        COUNT(*) FILTER (WHERE b.wicket_type IS NOT NULL) >= 10
        OR COUNT(*) FILTER (WHERE b.is_legal) >= m.total_overs * 6
        OR b.cycle < m.current_cycle
        OR (b.cycle = m.current_cycle AND b.innings < m.current_innings)
      ORDER BY b.cycle ASC, b.innings ASC
      LIMIT 10
      `,
      [matchId],
    );

    return result.rows.map((row) => ({
      matchId: row.match_id,
      cycle: row.cycle,
      innings: row.innings,
    }));
  }
}

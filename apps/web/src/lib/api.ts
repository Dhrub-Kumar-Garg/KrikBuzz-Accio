import { z } from 'zod';
import {
  apiErrorResponseSchema,
  askResponseSchema,
  authResponseSchema,
  ballsResponseSchema,
  chatMessagesResponseSchema,
  createChatMessageResponseSchema,
  createPredictionResponseSchema,
  healthResponseSchema,
  inningsSchema,
  inningsSummariesResponseSchema,
  leaderboardResponseSchema,
  matchesResponseSchema,
  matchRosterSchema,
  matchSummarySchema,
  meResponseSchema,
  myPredictionsResponseSchema,
  predictionDistributionResponseSchema,
  scoreboardSchema,
  simulateBallResponseSchema,
  statsResponseSchema,
  type AskRequest,
  type AskResponse,
  type AuthResponse,
  type BallsResponse,
  type ChatMessagesResponse,
  type CreateChatMessageRequest,
  type CreateChatMessageResponse,
  type CreatePredictionRequest,
  type CreatePredictionResponse,
  type HealthResponse,
  type Innings,
  type InningsSummariesResponse,
  type LeaderboardResponse,
  type LoginRequest,
  type MatchesResponse,
  type MatchRoster,
  type MatchScorecard,
  type MatchSummary,
  type MeResponse,
  type MyPredictionsResponse,
  type PredictionDistributionResponse,
  type SignupRequest,
  type SimulateBallRequest,
  type SimulateBallResponse,
  type StatsResponse,
} from '@krikbuzz/shared';
import { getApiBaseUrl } from './env';

const scorecardWicketTypeSchema = z.enum([
  'bowled',
  'caught',
  'lbw',
  'run_out',
  'stumped',
  'hit_wicket',
]);

const batterLineSchema = z.object({
  name: z.string(),
  runs: z.number().int().nonnegative(),
  balls: z.number().int().nonnegative(),
  fours: z.number().int().nonnegative(),
  sixes: z.number().int().nonnegative(),
  strikeRate: z.number().nonnegative(),
  out: z.boolean(),
  dismissal: scorecardWicketTypeSchema.nullable(),
  dismissedBy: z.string().nullable(),
});

const bowlerLineSchema = z.object({
  name: z.string(),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string(),
  maidens: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().nonnegative(),
  economy: z.number().nonnegative(),
});

const extrasBreakdownSchema = z.object({
  wides: z.number().int().nonnegative(),
  noballs: z.number().int().nonnegative(),
  byes: z.number().int().nonnegative(),
  legbyes: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const fallOfWicketSchema = z.object({
  wicketNumber: z.number().int().positive(),
  runs: z.number().int().nonnegative(),
  overs: z.string(),
  batter: z.string(),
  wicketType: scorecardWicketTypeSchema,
  bowler: z.string(),
  seq: z.number().int().positive(),
});

const inningsScorecardSchema = z.object({
  innings: inningsSchema,
  battingTeam: z.string(),
  bowlingTeam: z.string(),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string(),
  runRate: z.number().nonnegative(),
  target: z.number().int().positive().nullable(),
  requiredRuns: z.number().int().nullable(),
  requiredRunRate: z.number().nonnegative().nullable(),
  isComplete: z.boolean(),
  endReason: z.enum(['all_out', 'overs_complete', 'target_reached']).nullable(),
  batters: z.array(batterLineSchema),
  bowlers: z.array(bowlerLineSchema),
  extras: extrasBreakdownSchema,
  fallOfWickets: z.array(fallOfWicketSchema),
  didNotBat: z.array(z.string()),
  thisOver: z.array(z.string()),
  currentStriker: z.string().nullable(),
  currentNonStriker: z.string().nullable(),
  currentBowler: z.string().nullable(),
});

export const matchScorecardSchema: z.ZodType<MatchScorecard> = z.object({
  scoreboard: scoreboardSchema,
  innings: z.array(inningsScorecardSchema),
  result: z
    .object({
      winner: z.string().nullable(),
      summary: z.string(),
    })
    .nullable(),
});

export interface MatchSnapshot {
  match: MatchSummary;
  roster: MatchRoster;
  scorecard: MatchScorecard;
}

export const matchSnapshotSchema: z.ZodType<MatchSnapshot> = z.object({
  match: matchSummarySchema,
  roster: matchRosterSchema,
  scorecard: matchScorecardSchema,
});

export class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    message: string,
    details?: unknown,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getToken?: () => string | null;
}

export interface RequestOptions {
  token?: string | null;
  signal?: AbortSignal;
}

function parseRetryAfter(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const parsed = Number(headerValue.trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function safeJsonParse(raw: string): unknown {
  if (raw.trim().length === 0) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export class KrikbuzzApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly getToken: () => string | null;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? getApiBaseUrl()).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.getToken = options.getToken ?? (() => null);
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: {
      method: 'GET' | 'POST';
      body?: unknown;
      token?: string | null;
      signal?: AbortSignal;
      requireAuthHeader?: boolean;
    },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    const resolvedToken = init.token !== undefined ? init.token : this.getToken();
    if (resolvedToken) {
      headers['Authorization'] = `Bearer ${resolvedToken}`;
    } else if (init.requireAuthHeader) {
      throw new ApiError(401, 'Authentication required');
    }

    let encodedBody: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      encodedBody = JSON.stringify(init.body);
    }

    const requestInit: RequestInit = {
      method: init.method,
      headers,
      cache: 'no-store',
    };
    if (encodedBody !== undefined) {
      requestInit.body = encodedBody;
    }
    if (init.signal !== undefined) {
      requestInit.signal = init.signal;
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, requestInit);
    if (response.headers.get('x-krikbuzz-offline-cache') === '1') {
      throw new ApiError(503, 'Offline: showing cached scorecard');
    }
    const rawText = await response.text();
    const json = safeJsonParse(rawText);

    if (!response.ok) {
      const errorPayload = apiErrorResponseSchema.safeParse(json);
      const message = errorPayload.success
        ? errorPayload.data.error
        : `Request failed with HTTP ${String(response.status)}`;
      throw new ApiError(
        response.status,
        message,
        errorPayload.success ? errorPayload.data.details : undefined,
        parseRetryAfter(response.headers.get('retry-after')),
      );
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError(
        response.status,
        'Server returned an unexpected response shape',
        parsed.error.flatten(),
      );
    }

    return parsed.data;
  }

  getHealth(options?: RequestOptions): Promise<HealthResponse> {
    return this.request('/api/health', healthResponseSchema, {
      method: 'GET',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  getStats(options?: RequestOptions): Promise<StatsResponse> {
    return this.request('/api/stats', statsResponseSchema, {
      method: 'GET',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  signup(payload: SignupRequest, options?: RequestOptions): Promise<AuthResponse> {
    return this.request('/api/auth/signup', authResponseSchema, {
      method: 'POST',
      body: payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  login(payload: LoginRequest, options?: RequestOptions): Promise<AuthResponse> {
    return this.request('/api/auth/login', authResponseSchema, {
      method: 'POST',
      body: payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  getMe(options?: RequestOptions): Promise<MeResponse> {
    return this.request('/api/auth/me', meResponseSchema, {
      method: 'GET',
      requireAuthHeader: true,
      ...(options?.token !== undefined ? { token: options.token } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  listMatches(options?: RequestOptions): Promise<MatchesResponse> {
    return this.request('/api/matches', matchesResponseSchema, {
      method: 'GET',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  getMatchSnapshot(matchId: string, options?: RequestOptions): Promise<MatchSnapshot> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}`, matchSnapshotSchema, {
      method: 'GET',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  getBallsSince(matchId: string, since = 0, options?: RequestOptions): Promise<BallsResponse> {
    const query = new URLSearchParams({ since: String(since) }).toString();
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/balls?${query}`,
      ballsResponseSchema,
      {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  createPrediction(
    matchId: string,
    payload: CreatePredictionRequest,
    options?: RequestOptions,
  ): Promise<CreatePredictionResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      createPredictionResponseSchema,
      {
        method: 'POST',
        body: payload,
        requireAuthHeader: true,
        ...(options?.token !== undefined ? { token: options.token } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  getMyPredictions(matchId: string, options?: RequestOptions): Promise<MyPredictionsResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      myPredictionsResponseSchema,
      {
        method: 'GET',
        requireAuthHeader: true,
        ...(options?.token !== undefined ? { token: options.token } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  getPredictionDistribution(
    matchId: string,
    query: { innings?: Innings; over?: number } = {},
    options?: RequestOptions,
  ): Promise<PredictionDistributionResponse> {
    const params = new URLSearchParams();
    if (query.innings !== undefined) params.set('innings', String(query.innings));
    if (query.over !== undefined) params.set('over', String(query.over));
    const qs = params.toString();
    const suffix = qs.length > 0 ? `?${qs}` : '';
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/distribution${suffix}`,
      predictionDistributionResponseSchema,
      {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  getLeaderboard(matchId: string, options?: RequestOptions): Promise<LeaderboardResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
      leaderboardResponseSchema,
      {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  getChatMessages(
    matchId: string,
    limit = 50,
    options?: RequestOptions,
  ): Promise<ChatMessagesResponse> {
    const qs = new URLSearchParams({ limit: String(limit) }).toString();
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/chat?${qs}`,
      chatMessagesResponseSchema,
      {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  sendChatMessage(
    matchId: string,
    payload: CreateChatMessageRequest,
    options?: RequestOptions,
  ): Promise<CreateChatMessageResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      createChatMessageResponseSchema,
      {
        method: 'POST',
        body: payload,
        requireAuthHeader: true,
        ...(options?.token !== undefined ? { token: options.token } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  askMatch(matchId: string, payload: AskRequest, options?: RequestOptions): Promise<AskResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/ask`, askResponseSchema, {
      method: 'POST',
      body: payload,
      requireAuthHeader: true,
      ...(options?.token !== undefined ? { token: options.token } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  getSummaries(matchId: string, options?: RequestOptions): Promise<InningsSummariesResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/summaries`,
      inningsSummariesResponseSchema,
      {
        method: 'GET',
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }

  simulateBall(
    matchId: string,
    payload: SimulateBallRequest = {},
    options?: RequestOptions,
  ): Promise<SimulateBallResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      simulateBallResponseSchema,
      {
        method: 'POST',
        body: payload,
        requireAuthHeader: true,
        ...(options?.token !== undefined ? { token: options.token } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
  }
}

export const defaultApiClient = new KrikbuzzApiClient();

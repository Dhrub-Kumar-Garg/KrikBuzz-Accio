import { z } from 'zod';

/**
 * Krikbuzz Live shared contracts and Zod schemas.
 *
 * Source of truth: BRIEF.md.
 * Required routes, status codes, field names, and WebSocket fields match BRIEF.md verbatim.
 * Any field, schema, or event not explicitly prescribed in BRIEF.md is marked `[ADDITION]`.
 */

// ---------------------------------------------------------------------------
// Shared primitives & enums
// ---------------------------------------------------------------------------

/** BRIEF.md M1: server-enforced roles. */
export const roleSchema = z.enum(['fan', 'admin']);
export type Role = z.infer<typeof roleSchema>;

/** BRIEF.md required contract: prediction run buckets. */
export const predictionBucketSchema = z.enum(['0-5', '6-10', '11+']);
export type PredictionBucket = z.infer<typeof predictionBucketSchema>;

/** [ADDITION] Ordered buckets used for exact (10 pts) / adjacent (3 pts) scoring. */
export const PREDICTION_BUCKET_ORDER = ['0-5', '6-10', '11+'] as const;

/** [ADDITION] Cricket innings index (1-indexed: first or second innings). */
export const inningsSchema = z.union([z.literal(1), z.literal(2)]);
export type Innings = z.infer<typeof inningsSchema>;

/** [ADDITION] Extra delivery types; wides and no-balls do not count as legal balls. */
export const extraTypeSchema = z.enum(['none', 'wide', 'noball', 'bye', 'legbye']);
export type ExtraType = z.infer<typeof extraTypeSchema>;

/** [ADDITION] Dismissal categories for wicket deliveries. */
export const wicketTypeSchema = z.enum(['bowled', 'caught', 'lbw', 'run_out', 'stumped']);
export type WicketType = z.infer<typeof wicketTypeSchema>;

/** [ADDITION] Match lifecycle state. */
export const matchStatusSchema = z.enum(['live', 'innings_break', 'completed']);
export type MatchStatus = z.infer<typeof matchStatusSchema>;

/** [ADDITION] Non-empty match identifier route param schema. */
export const matchIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z0-9_-]+$/,
    'Match id must contain only letters, numbers, underscores, or hyphens',
  );
export type MatchId = z.infer<typeof matchIdSchema>;

export const matchIdParamsSchema = z.object({
  id: matchIdSchema,
});
export type MatchIdParams = z.infer<typeof matchIdParamsSchema>;

/** [ADDITION] Standard API error envelope across non-2xx responses. */
export const apiErrorResponseSchema = z.object({
  error: z.string(),
  details: z.unknown().optional(),
});
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;

// ---------------------------------------------------------------------------
// 1. GET /api/health
// ---------------------------------------------------------------------------

/** BRIEF.md contract: GET /api/health -> { "status": "ok" }. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** [ADDITION] Unhealthy response payload returned with HTTP 503 when Postgres or Redis fails. */
export const healthCheckStatusSchema = z.enum(['ok', 'error']);
export const healthUnavailableResponseSchema = z.object({
  status: z.literal('error'),
  checks: z.object({
    postgres: healthCheckStatusSchema,
    redis: healthCheckStatusSchema,
  }),
});
export type HealthUnavailableResponse = z.infer<typeof healthUnavailableResponseSchema>;

/** [ADDITION] Response for GET /api/stats exposing instance identity and WS/match metrics. */
export const statsResponseSchema = z.object({
  instanceId: z.string().min(1),
  connectedClients: z.number().int().nonnegative(),
  lastSeq: z.number().int().nonnegative(),
  isLeader: z.boolean(),
});
export type StatsResponse = z.infer<typeof statsResponseSchema>;

// ---------------------------------------------------------------------------
// 2. POST /api/auth/signup & POST /api/auth/login
// ---------------------------------------------------------------------------

/** BRIEF.md contract: POST /api/auth/signup { email, password, name }. */
export const signupRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

/** BRIEF.md contract: POST /api/auth/login { email, password }. */
export const loginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/**
 * [ADDITION] Concrete user object fields inside `{ token, user }`.
 * BRIEF.md specifies `{ "token": "...", "user": {...} }` without enumerating keys.
 */
export const publicUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  role: roleSchema,
  createdAt: z.string().datetime(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

/** BRIEF.md contract: auth response `{ "token": "...", "user": {...} }`. */
export const authResponseSchema = z.object({
  token: z.string().min(1),
  user: publicUserSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

/** [ADDITION] Response envelope for GET /api/auth/me (session check). */
export const meResponseSchema = z.object({
  user: publicUserSchema,
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// ---------------------------------------------------------------------------
// 3. Scoreboard & Ball models (M2) + GET /api/matches
// ---------------------------------------------------------------------------

/**
 * BRIEF.md M2 requires runs, wickets, overs (legal balls only), and run rate.
 * [ADDITION] `legalBalls`, `target`, `innings`, and `cycle` are added for exact replay and UI state.
 */
export const scoreboardSchema = z.object({
  innings: inningsSchema,
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string().regex(/^\d+\.[0-5]$/),
  runRate: z.number().nonnegative(),
  /** [ADDITION] Chase target during innings 2 (null in innings 1). */
  target: z.number().int().positive().nullable(),
});
export type Scoreboard = z.infer<typeof scoreboardSchema>;

/**
 * [ADDITION] Match summary item returned by GET /api/matches.
 * BRIEF.md requires GET /api/matches without specifying its JSON structure.
 */
export const matchSummarySchema = z.object({
  id: matchIdSchema,
  name: z.string().min(1),
  teamA: z.string().min(1),
  teamB: z.string().min(1),
  status: matchStatusSchema,
  totalOvers: z.number().int().positive(),
  cycle: z.number().int().positive(),
  currentInnings: inningsSchema,
  /** 1-indexed over currently in progress (or next over before first ball). */
  currentOver: z.number().int().positive(),
  latestSeq: z.number().int().nonnegative(),
  scoreboard: scoreboardSchema,
  createdAt: z.string().datetime(),
});
export type MatchSummary = z.infer<typeof matchSummarySchema>;

/** [ADDITION] Envelope for GET /api/matches -> { matches: [...] }. */
export const matchesResponseSchema = z.object({
  matches: z.array(matchSummarySchema),
});
export type MatchesResponse = z.infer<typeof matchesResponseSchema>;

// ---------------------------------------------------------------------------
// 4. GET /api/matches/:id/balls?since=<seq>
// ---------------------------------------------------------------------------

/** BRIEF.md contract: query param `since=<seq>` (defaults to 0 when omitted). */
export const ballsQuerySchema = z.object({
  since: z.preprocess(
    (value) => (value === undefined || value === '' ? '0' : value),
    z
      .string()
      .regex(/^\d+$/, 'since must be a non-negative integer')
      .transform((value) => Number(value))
      .refine((value) => Number.isSafeInteger(value), 'since must be a safe integer'),
  ),
});
export type BallsQuery = z.infer<typeof ballsQuerySchema>;

/**
 * Delivery record.
 * BRIEF.md requires increasing integer `seq` and M2 scoreboard accuracy.
 * [ADDITION] Detailed cricket delivery fields and snapshot scoreboard.
 */
export const ballSchema = z.object({
  seq: z.number().int().positive(),
  matchId: matchIdSchema,
  /** [ADDITION] Monotonic cycle counter so `demo` can loop while `seq` never resets. */
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  /** [ADDITION] 1-indexed over number (over 1 = 0.1..0.6). */
  over: z.number().int().positive(),
  /** [ADDITION] 1-indexed legal delivery count within the over (0 for an illegal first ball). */
  ballInOver: z.number().int().min(0).max(6),
  legalBall: z.boolean(),
  /** [ADDITION] Optional team & non-striker fields for exact client-side match rewind scoring. */
  battingTeam: z.string().min(1).optional(),
  bowlingTeam: z.string().min(1).optional(),
  batter: z.string().min(1),
  nonStriker: z.string().min(1).optional(),
  bowler: z.string().min(1),
  runsOffBat: z.number().int().min(0).max(6),
  extras: z.number().int().nonnegative(),
  extraType: extraTypeSchema,
  totalRuns: z.number().int().nonnegative(),
  isWicket: z.boolean(),
  wicketType: wicketTypeSchema.nullable(),
  dismissedBatter: z.string().min(1).nullable(),
  /** [ADDITION] Populated asynchronously by M6a commentary so AI never blocks delivery fan-out. */
  commentary: z.string().min(1).nullable(),
  timestamp: z.string().datetime(),
  /** [ADDITION] Authoritative scoreboard snapshot after this delivery. */
  scoreboard: scoreboardSchema,
});
export type Ball = z.infer<typeof ballSchema>;

/** BRIEF.md contract: GET /api/matches/:id/balls?since=<seq> -> { "balls": [...] }. */
export const ballsResponseSchema = z.object({
  balls: z.array(ballSchema),
});
export type BallsResponse = z.infer<typeof ballsResponseSchema>;

// ---------------------------------------------------------------------------
// 5. POST /api/matches/:id/predictions & GET /api/matches/:id/leaderboard
// ---------------------------------------------------------------------------

/** BRIEF.md contract: POST /api/matches/:id/predictions { innings, over, bucket }. */
export const createPredictionRequestSchema = z.object({
  innings: inningsSchema,
  /** 1-indexed over number that has not started yet. */
  over: z.number().int().positive(),
  bucket: predictionBucketSchema,
});
export type CreatePredictionRequest = z.infer<typeof createPredictionRequestSchema>;

/** [ADDITION] Prediction status lifecycle. */
export const predictionStatusSchema = z.enum(['open', 'scored', 'void']);
export type PredictionStatus = z.infer<typeof predictionStatusSchema>;

/** [ADDITION] Squad player entry stored inside matches.roster_json. */
export const rosterPlayerRoleSchema = z.enum(['batter', 'all_rounder', 'bowler', 'wicket_keeper']);
export type RosterPlayerRole = z.infer<typeof rosterPlayerRoleSchema>;

export const rosterPlayerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  role: rosterPlayerRoleSchema,
  isBowler: z.boolean(),
  isCaptain: z.boolean().optional(),
  isWicketKeeper: z.boolean().optional(),
});
export type RosterPlayer = z.infer<typeof rosterPlayerSchema>;

/** [ADDITION] Two-team XI roster stored in matches.roster_json (at least 5 bowlers per team). */
export const teamRosterSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    shortName: z.string().trim().min(2).max(5),
    players: z.array(rosterPlayerSchema).length(11),
  })
  .refine((team) => team.players.filter((player) => player.isBowler).length >= 5, {
    message: 'Each team must have at least 5 bowlers',
  });
export type TeamRoster = z.infer<typeof teamRosterSchema>;

export const matchRosterSchema = z.object({
  teamA: teamRosterSchema,
  teamB: teamRosterSchema,
});
export type MatchRoster = z.infer<typeof matchRosterSchema>;

/** [ADDITION] Persisted prediction record returned from POST /predictions. */
export const predictionSchema = z.object({
  id: z.string().uuid(),
  matchId: matchIdSchema,
  userId: z.string().uuid(),
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  over: z.number().int().positive(),
  bucket: predictionBucketSchema,
  status: predictionStatusSchema,
  points: z.number().int().min(0).max(10).nullable(),
  actualBucket: predictionBucketSchema.nullable(),
  createdAt: z.string().datetime(),
  scoredAt: z.string().datetime().nullable().optional(),
});
export type Prediction = z.infer<typeof predictionSchema>;

/** [ADDITION] Envelope for POST /api/matches/:id/predictions response. */
export const createPredictionResponseSchema = z.object({
  prediction: predictionSchema,
});
export type CreatePredictionResponse = z.infer<typeof createPredictionResponseSchema>;

/** [ADDITION] Envelope for GET /api/matches/:id/predictions/me response. */
export const myPredictionsResponseSchema = z.object({
  predictions: z.array(predictionSchema),
});
export type MyPredictionsResponse = z.infer<typeof myPredictionsResponseSchema>;

/** [ADDITION] Query params for GET /api/matches/:id/predictions/distribution. */
export const predictionDistributionQuerySchema = z.object({
  innings: z.coerce
    .number()
    .int()
    .refine((value): value is 1 | 2 => value === 1 || value === 2, 'innings must be 1 or 2')
    .optional(),
  over: z.coerce.number().int().positive().optional(),
});
export type PredictionDistributionQuery = z.infer<typeof predictionDistributionQuerySchema>;

/** [ADDITION] Response for GET /api/matches/:id/predictions/distribution (only after over locks). */
export const predictionDistributionResponseSchema = z.object({
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  over: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  counts: z.object({
    '0-5': z.number().int().nonnegative(),
    '6-10': z.number().int().nonnegative(),
    '11+': z.number().int().nonnegative(),
  }),
});
export type PredictionDistributionResponse = z.infer<typeof predictionDistributionResponseSchema>;

/** [ADDITION] Leaderboard row shape. */
export const leaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string().uuid(),
  name: z.string().min(1),
  points: z.number().int().nonnegative(),
  exactHits: z.number().int().nonnegative(),
  adjacentHits: z.number().int().nonnegative(),
  totalPredictions: z.number().int().nonnegative(),
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

/** [ADDITION] Envelope for GET /api/matches/:id/leaderboard response. */
export const leaderboardResponseSchema = z.object({
  leaderboard: z.array(leaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;

// ---------------------------------------------------------------------------
// 6. POST /api/matches/:id/chat
// ---------------------------------------------------------------------------

/** BRIEF.md contract: POST /api/matches/:id/chat { text }. */
export const createChatMessageRequestSchema = z.object({
  text: z.string().trim().min(1).max(280),
});
export type CreateChatMessageRequest = z.infer<typeof createChatMessageRequestSchema>;

/** [ADDITION] Persisted chat message payload (plain text). */
export const chatMessageSchema = z.object({
  id: z.string().uuid(),
  matchId: matchIdSchema,
  userId: z.string().uuid(),
  userName: z.string().min(1),
  text: z.string().min(1).max(280),
  createdAt: z.string().datetime(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** [ADDITION] Envelope for POST /api/matches/:id/chat response. */
export const createChatMessageResponseSchema = z.object({
  message: chatMessageSchema,
});
export type CreateChatMessageResponse = z.infer<typeof createChatMessageResponseSchema>;

/** [ADDITION] Query params for GET /api/matches/:id/chat?limit=50. */
export const chatMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ChatMessagesQuery = z.infer<typeof chatMessagesQuerySchema>;

/** [ADDITION] Envelope for GET /api/matches/:id/chat response. */
export const chatMessagesResponseSchema = z.object({
  messages: z.array(chatMessageSchema),
});
export type ChatMessagesResponse = z.infer<typeof chatMessagesResponseSchema>;

// ---------------------------------------------------------------------------
// 7. POST /api/matches/:id/ask
// ---------------------------------------------------------------------------

/** BRIEF.md contract: POST /api/matches/:id/ask { question }. */
export const askRequestSchema = z.object({
  question: z.string().trim().min(1).max(500),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

/** BRIEF.md contract: POST /api/matches/:id/ask -> { "answer": "..." }. */
export const askResponseSchema = z.object({
  answer: z.string().min(1),
  /** [ADDITION] Supporting delivery sequence numbers (capped at 25). */
  evidence: z.array(z.number().int().positive()).max(25),
});
export type AskResponse = z.infer<typeof askResponseSchema>;

/** [ADDITION] Supported intents returned by the LLM intent classifier for Ask the Match. */
export const askIntentNameSchema = z.enum([
  'score',
  'run_rate',
  'target',
  'top_scorer',
  'batter_runs',
  'bowler_wickets',
  'best_bowler',
  'last_wicket',
  'boundaries',
  'over_summary',
  'current_batters',
  'extras',
  'partnership',
  'unsupported',
]);
export type AskIntentName = z.infer<typeof askIntentNameSchema>;

/** [ADDITION] Structured intent JSON returned by the LLM (never contains answer text). */
export const askIntentSchema = z.object({
  intent: askIntentNameSchema,
  playerName: z.string().trim().min(1).max(100).nullable().optional(),
  over: z.number().int().positive().nullable().optional(),
  innings: inningsSchema.nullable().optional(),
});
export type AskIntent = z.infer<typeof askIntentSchema>;

// ---------------------------------------------------------------------------
// 8. POST /api/matches/:id/simulate (admin only)
// ---------------------------------------------------------------------------

/**
 * [ADDITION] Optional delivery override payload for admin-triggered simulation.
 * Empty object `{}` lets the simulator pick the next delivery automatically.
 */
export const simulateBallRequestSchema = z
  .object({
    batter: z.string().trim().min(1).max(100).optional(),
    bowler: z.string().trim().min(1).max(100).optional(),
    runsOffBat: z.number().int().min(0).max(6).optional(),
    extraType: extraTypeSchema.optional(),
    extras: z.number().int().min(0).max(6).optional(),
    isWicket: z.boolean().optional(),
    wicketType: wicketTypeSchema.nullable().optional(),
    dismissedBatter: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .default({});
export type SimulateBallRequest = z.infer<typeof simulateBallRequestSchema>;

/** [ADDITION] Envelope for POST /api/matches/:id/simulate response. */
export const simulateBallResponseSchema = z.object({
  ball: ballSchema,
});
export type SimulateBallResponse = z.infer<typeof simulateBallResponseSchema>;

// ---------------------------------------------------------------------------
// 9. WebSocket /ws?matchId=<id>&since=<seq>
// ---------------------------------------------------------------------------

/** BRIEF.md contract: WS query params `matchId` and optional `since`. */
export const wsQuerySchema = z.object({
  matchId: matchIdSchema,
  /** Optional last seen sequence number; when omitted, client subscribes to live balls only. */
  since: z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : value),
    z
      .string()
      .regex(/^\d+$/, 'since must be a non-negative integer')
      .transform((value) => Number(value))
      .refine((value) => Number.isSafeInteger(value), 'since must be a safe integer')
      .optional(),
  ),
});
export type WsQuery = z.infer<typeof wsQuerySchema>;

/**
 * BRIEF.md contract: every ball is a JSON message with `"type": "ball"` and increasing integer `"seq"`.
 * [ADDITION] All remaining ball fields are embedded flat for direct consumption; `server_ts` is set just before publish.
 */
export const wsBallMessageSchema = ballSchema.extend({
  type: z.literal('ball'),
  server_ts: z.string().datetime().optional(),
});
export type WsBallMessage = z.infer<typeof wsBallMessageSchema>;

/** [ADDITION] Async AI commentary update (M6a) sent after the ball frame. */
export const wsCommentaryMessageSchema = z.object({
  type: z.literal('commentary'),
  matchId: matchIdSchema,
  seq: z.number().int().positive(),
  commentary: z.string().min(1),
});
export type WsCommentaryMessage = z.infer<typeof wsCommentaryMessageSchema>;

/** [ADDITION] Realtime fan chat broadcast (M5). */
export const wsChatMessageSchema = z.object({
  type: z.literal('chat'),
  message: chatMessageSchema,
});
export type WsChatMessage = z.infer<typeof wsChatMessageSchema>;

/** [ADDITION] Live leaderboard update broadcast when an over is scored (M4). */
export const wsLeaderboardMessageSchema = z.object({
  type: z.literal('leaderboard'),
  matchId: matchIdSchema,
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  over: z.number().int().positive(),
  leaderboard: z.array(leaderboardEntrySchema),
});
export type WsLeaderboardMessage = z.infer<typeof wsLeaderboardMessageSchema>;

/** [ADDITION] AI innings summary with exactly 3 highlights (G2). */
export const inningsSummarySchema = z.object({
  matchId: matchIdSchema,
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  summary: z.string().min(1),
  highlights: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]),
  source: z.enum(['ai', 'template']).optional(),
  createdAt: z.string().datetime(),
});
export type InningsSummary = z.infer<typeof inningsSummarySchema>;

/** [ADDITION] Envelope for GET /api/matches/:id/summaries. */
export const inningsSummariesResponseSchema = z.object({
  summaries: z.array(inningsSummarySchema),
});
export type InningsSummariesResponse = z.infer<typeof inningsSummariesResponseSchema>;

/** [ADDITION] Broadcast when an innings concludes and summary is ready (G2). */
export const wsSummaryMessageSchema = z.object({
  type: z.literal('summary'),
  data: inningsSummarySchema,
});
export type WsSummaryMessage = z.infer<typeof wsSummaryMessageSchema>;

/** [ADDITION] Published when an innings summary with 3 validated highlights is saved. */
export const wsInningsSummaryMessageSchema = z.object({
  type: z.literal('innings_summary'),
  data: inningsSummarySchema,
});
export type WsInningsSummaryMessage = z.infer<typeof wsInningsSummaryMessageSchema>;

/** [ADDITION] Broadcast when an over is scored or voided after its final delivery. */
export const wsOverScoredMessageSchema = z.object({
  type: z.literal('over_scored'),
  matchId: matchIdSchema,
  cycle: z.number().int().positive(),
  innings: inningsSchema,
  over: z.number().int().positive(),
  totalRuns: z.number().int().nonnegative(),
  actualBucket: predictionBucketSchema.nullable(),
  scoredCount: z.number().int().nonnegative(),
  voidedCount: z.number().int().nonnegative(),
});
export type WsOverScoredMessage = z.infer<typeof wsOverScoredMessageSchema>;

/** [ADDITION] Structured WebSocket error frame. */
export const wsErrorMessageSchema = z.object({
  type: z.literal('error'),
  error: z.string().min(1),
});
export type WsErrorMessage = z.infer<typeof wsErrorMessageSchema>;

/** Discriminated union of all server -> client WebSocket frames. */
export const wsServerMessageSchema = z.discriminatedUnion('type', [
  wsBallMessageSchema,
  wsCommentaryMessageSchema,
  wsChatMessageSchema,
  wsLeaderboardMessageSchema,
  wsOverScoredMessageSchema,
  wsSummaryMessageSchema,
  wsInningsSummaryMessageSchema,
  wsErrorMessageSchema,
]);
export type WsServerMessage = z.infer<typeof wsServerMessageSchema>;

// ---------------------------------------------------------------------------
// 10. [ADDITION] LLM structured output validation schemas
// ---------------------------------------------------------------------------

/** [ADDITION] M6a: one-line commentary generated strictly from ball data. */
export const llmCommentaryOutputSchema = z.object({
  commentary: z.string().trim().min(1).max(280),
});
export type LlmCommentaryOutput = z.infer<typeof llmCommentaryOutputSchema>;

/** [ADDITION] M5: AI chat moderation classifier output. */
export const llmModerationOutputSchema = z.object({
  flagged: z.boolean(),
  reason: z.string().trim().min(1).max(200),
});
export type LlmModerationOutput = z.infer<typeof llmModerationOutputSchema>;

/** [ADDITION] M6b: grounded Q&A answer with explicit refusal tracking. */
export const llmAskOutputSchema = z.object({
  answer: z.string().trim().min(1).max(1000),
  grounded: z.boolean(),
  refusal: z.boolean(),
});
export type LlmAskOutput = z.infer<typeof llmAskOutputSchema>;

/** [ADDITION] G2: AI innings summary with exactly 3 highlights. */
export const llmInningsSummaryOutputSchema = z.object({
  summary: z.string().trim().min(1).max(600),
  highlights: z.tuple([
    z.string().trim().min(1).max(240),
    z.string().trim().min(1).max(240),
    z.string().trim().min(1).max(240),
  ]),
});
export type LlmInningsSummaryOutput = z.infer<typeof llmInningsSummaryOutputSchema>;

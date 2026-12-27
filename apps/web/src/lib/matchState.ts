import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchRoster,
  MatchScorecard,
  MatchSummary,
  WsOverScoredMessage,
  WsServerMessage,
} from '@krikbuzz/shared';
import type { ConnectionState } from '../components/ui/Badge';
import type { MatchSnapshot } from './api';
import { buildAwaySummary, type AwaySummary } from './insightsHelpers';

export const MAX_CHAT_MESSAGES = 200;
export const MAX_OVER_SCORED_EVENTS = 100;
const MAX_PENDING_COMMENTARY = 200;

export interface MatchState {
  matchId: string;
  connectionState: ConnectionState;
  reconnectAttempt: number;
  snapshotLoaded: boolean;
  match: MatchSummary | null;
  roster: MatchRoster | null;
  scorecard: MatchScorecard | null;
  cycle: number | null;
  lastSeq: number;
  balls: Ball[];
  pendingCommentary: Record<number, string>;
  chatMessages: ChatMessage[];
  overScoredEvents: WsOverScoredMessage[];
  lastOverScored: WsOverScoredMessage | null;
  leaderboard: LeaderboardEntry[];
  summaries: InningsSummary[];
  lastError: string | null;
  cycleChangeVersion: number;
  lastDeliveryDelayMs: number | null;
  awayFromSeq: number | null;
  awayCaptureActive: boolean;
  awayBalls: Ball[];
  awaySummary: AwaySummary | null;
  isShowingCachedData: boolean;
  cachedAtIso: string | null;
}

export type MatchAction =
  | { type: 'RESET_MATCH'; matchId: string }
  | {
      type: 'CONNECTION_STATE';
      connectionState: ConnectionState;
      reconnectAttempt?: number;
      error?: string | null;
    }
  | { type: 'BEGIN_AWAY_CAPTURE' }
  | { type: 'END_AWAY_CAPTURE' }
  | { type: 'DISMISS_AWAY_SUMMARY' }
  | { type: 'SET_DELIVERY_DELAY'; delayMs: number }
  | { type: 'CACHED_SNAPSHOT_LOADED'; snapshot: MatchSnapshot; cachedAtIso: string }
  | { type: 'SNAPSHOT_LOADED'; snapshot: MatchSnapshot; loadedAtIso?: string }
  | { type: 'SEED_BALLS'; balls: readonly Ball[] }
  | { type: 'SEED_CHAT'; messages: readonly ChatMessage[] }
  | { type: 'SEED_SUMMARIES'; summaries: readonly InningsSummary[] }
  | { type: 'SEED_LEADERBOARD'; leaderboard: readonly LeaderboardEntry[] }
  | { type: 'WS_MESSAGE'; message: WsServerMessage };

export function createInitialMatchState(matchId: string): MatchState {
  return {
    matchId,
    connectionState: 'connecting',
    reconnectAttempt: 0,
    snapshotLoaded: false,
    match: null,
    roster: null,
    scorecard: null,
    cycle: null,
    lastSeq: 0,
    balls: [],
    pendingCommentary: {},
    chatMessages: [],
    overScoredEvents: [],
    lastOverScored: null,
    leaderboard: [],
    summaries: [],
    lastError: null,
    cycleChangeVersion: 0,
    lastDeliveryDelayMs: null,
    awayFromSeq: null,
    awayCaptureActive: false,
    awayBalls: [],
    awaySummary: null,
    isShowingCachedData: false,
    cachedAtIso: null,
  };
}

function mergeChatMessages(
  existing: readonly ChatMessage[],
  incoming: readonly ChatMessage[],
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const msg of existing) {
    byId.set(msg.id, msg);
  }
  for (const msg of incoming) {
    byId.set(msg.id, msg);
  }
  const merged = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return merged.length > MAX_CHAT_MESSAGES ? merged.slice(-MAX_CHAT_MESSAGES) : merged;
}

function upsertSummary(
  existing: readonly InningsSummary[],
  summary: InningsSummary,
): InningsSummary[] {
  const key = `${String(summary.cycle)}:${String(summary.innings)}`;
  const byKey = new Map<string, InningsSummary>();
  for (const item of existing) {
    byKey.set(`${String(item.cycle)}:${String(item.innings)}`, item);
  }
  byKey.set(key, summary);
  return [...byKey.values()].sort((a, b) => a.innings - b.innings);
}

function upsertOverScored(
  existing: readonly WsOverScoredMessage[],
  event: WsOverScoredMessage,
): WsOverScoredMessage[] {
  const key = `${String(event.cycle)}:${String(event.innings)}:${String(event.over)}`;
  const byKey = new Map<string, WsOverScoredMessage>();
  for (const item of existing) {
    byKey.set(`${String(item.cycle)}:${String(item.innings)}:${String(item.over)}`, item);
  }
  byKey.set(key, event);
  const merged = [...byKey.values()].sort((a, b) =>
    a.innings !== b.innings ? a.innings - b.innings : a.over - b.over,
  );
  return merged.length > MAX_OVER_SCORED_EVENTS ? merged.slice(-MAX_OVER_SCORED_EVENTS) : merged;
}

function insertBallSorted(existing: readonly Ball[], ball: Ball): Ball[] {
  if (existing.length === 0 || (existing[existing.length - 1]?.seq ?? 0) < ball.seq) {
    return [...existing, ball];
  }
  const next = [...existing, ball];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

function setPendingCommentary(
  current: Record<number, string>,
  seq: number,
  commentary: string,
): Record<number, string> {
  const next: Record<number, string> = { ...current, [seq]: commentary };
  const keys = Object.keys(next)
    .map(Number)
    .sort((a, b) => a - b);
  while (keys.length > MAX_PENDING_COMMENTARY) {
    const oldest = keys.shift();
    if (oldest !== undefined) {
      const { [oldest]: _removed, ...rest } = next;
      return rest;
    }
  }
  return next;
}

function stripWsBallFields(msg: Extract<WsServerMessage, { type: 'ball' }>): Ball {
  const { type: _type, server_ts: _serverTs, ...ball } = msg;
  return ball;
}

export function matchReducer(state: MatchState, action: MatchAction): MatchState {
  switch (action.type) {
    case 'RESET_MATCH':
      return createInitialMatchState(action.matchId);

    case 'CONNECTION_STATE': {
      const enteringAway =
        state.snapshotLoaded &&
        (action.connectionState === 'reconnecting' || action.connectionState === 'offline') &&
        state.awayFromSeq === null;
      return {
        ...state,
        connectionState: action.connectionState,
        reconnectAttempt: action.reconnectAttempt ?? state.reconnectAttempt,
        lastError: action.error !== undefined ? action.error : state.lastError,
        awayFromSeq: enteringAway ? state.lastSeq : state.awayFromSeq,
        awayBalls: enteringAway ? [] : state.awayBalls,
        awayCaptureActive: enteringAway ? false : state.awayCaptureActive,
      };
    }

    case 'BEGIN_AWAY_CAPTURE':
      if (state.awayFromSeq === null) {
        return state;
      }
      return {
        ...state,
        awayCaptureActive: true,
      };

    case 'END_AWAY_CAPTURE': {
      if (state.awayFromSeq === null && !state.awayCaptureActive) {
        return state;
      }
      const computed =
        state.awayFromSeq !== null && state.awayBalls.length > 0
          ? buildAwaySummary(state.awayFromSeq, state.awayBalls)
          : state.awaySummary;
      return {
        ...state,
        awayFromSeq: null,
        awayCaptureActive: false,
        awayBalls: [],
        awaySummary: computed,
      };
    }

    case 'DISMISS_AWAY_SUMMARY':
      return {
        ...state,
        awaySummary: null,
      };

    case 'SET_DELIVERY_DELAY':
      return {
        ...state,
        lastDeliveryDelayMs: action.delayMs,
      };

    case 'CACHED_SNAPSHOT_LOADED':
      // Never mark cached offline snapshots as live.
      return {
        ...state,
        connectionState: 'offline',
        snapshotLoaded: true,
        isShowingCachedData: true,
        cachedAtIso: action.cachedAtIso,
        cycle: action.snapshot.match.cycle,
        lastSeq: Math.max(state.lastSeq, action.snapshot.match.latestSeq),
        match: action.snapshot.match,
        roster: action.snapshot.roster,
        scorecard: action.snapshot.scorecard,
      };

    case 'SNAPSHOT_LOADED': {
      const { snapshot } = action;
      const incomingCycle = snapshot.match.cycle;
      const prevCycle = state.cycle;

      if (state.snapshotLoaded && prevCycle !== null && incomingCycle < prevCycle) {
        return state;
      }

      const isNewCycle = state.snapshotLoaded && prevCycle !== null && incomingCycle > prevCycle;
      const nextLastSeq = Math.max(state.lastSeq, snapshot.match.latestSeq);
      const snapshotIsCurrent = snapshot.match.latestSeq >= state.lastSeq || isNewCycle;

      return {
        ...state,
        snapshotLoaded: true,
        isShowingCachedData: false,
        cachedAtIso: action.loadedAtIso ?? state.cachedAtIso,
        cycle: incomingCycle,
        lastSeq: nextLastSeq,
        roster: snapshot.roster,
        match: snapshotIsCurrent
          ? snapshot.match
          : state.match
            ? { ...state.match, latestSeq: nextLastSeq }
            : snapshot.match,
        scorecard: snapshotIsCurrent ? snapshot.scorecard : (state.scorecard ?? snapshot.scorecard),
        balls: isNewCycle ? [] : state.balls,
        pendingCommentary: isNewCycle ? {} : state.pendingCommentary,
        summaries: isNewCycle ? [] : state.summaries,
        overScoredEvents: isNewCycle ? [] : state.overScoredEvents,
        lastOverScored: isNewCycle ? null : state.lastOverScored,
        cycleChangeVersion: isNewCycle ? state.cycleChangeVersion + 1 : state.cycleChangeVersion,
        lastError: null,
      };
    }

    case 'SEED_BALLS': {
      const relevant =
        state.cycle === null
          ? action.balls
          : action.balls.filter((ball) => ball.cycle === state.cycle);
      if (relevant.length === 0) {
        return state;
      }
      const bySeq = new Map<number, Ball>();
      for (const ball of state.balls) {
        bySeq.set(ball.seq, ball);
      }
      let nextLastSeq = state.lastSeq;
      let nextPending = state.pendingCommentary;
      let changedPending = false;
      for (const rawBall of relevant) {
        if (rawBall.seq > nextLastSeq) {
          nextLastSeq = rawBall.seq;
        }
        const existing = bySeq.get(rawBall.seq);
        if (existing) {
          if (existing.commentary === null && rawBall.commentary !== null) {
            bySeq.set(rawBall.seq, { ...existing, commentary: rawBall.commentary });
          }
          continue;
        }
        const buffered = nextPending[rawBall.seq];
        if (rawBall.commentary === null && buffered !== undefined) {
          const { [rawBall.seq]: _used, ...rest } = nextPending;
          nextPending = rest;
          changedPending = true;
          bySeq.set(rawBall.seq, { ...rawBall, commentary: buffered });
        } else {
          bySeq.set(rawBall.seq, rawBall);
        }
      }
      const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      return {
        ...state,
        lastSeq: nextLastSeq,
        balls: sorted,
        pendingCommentary: changedPending ? nextPending : state.pendingCommentary,
      };
    }

    case 'SEED_CHAT':
      return {
        ...state,
        chatMessages: mergeChatMessages(state.chatMessages, action.messages),
      };

    case 'SEED_SUMMARIES': {
      const relevant =
        state.cycle === null
          ? action.summaries
          : action.summaries.filter((item) => item.cycle === state.cycle);
      if (relevant.length === 0) {
        return state;
      }
      let summaries = state.summaries;
      for (const summary of relevant) {
        summaries = upsertSummary(summaries, summary);
      }
      return { ...state, summaries };
    }

    case 'SEED_LEADERBOARD':
      return {
        ...state,
        leaderboard: [...action.leaderboard],
      };

    case 'WS_MESSAGE': {
      const { message } = action;
      switch (message.type) {
        case 'ball': {
          const incomingBall = stripWsBallFields(message);
          const nextLastSeq = Math.max(state.lastSeq, incomingBall.seq);

          if (state.cycle !== null && incomingBall.cycle < state.cycle) {
            return nextLastSeq === state.lastSeq ? state : { ...state, lastSeq: nextLastSeq };
          }

          const isNewCycle = state.cycle !== null && incomingBall.cycle > state.cycle;
          const baseBalls = isNewCycle ? [] : state.balls;
          const basePending = isNewCycle ? {} : state.pendingCommentary;
          const baseSummaries = isNewCycle ? [] : state.summaries;
          const baseOverScored = isNewCycle ? [] : state.overScoredEvents;
          const baseLastOverScored = isNewCycle ? null : state.lastOverScored;

          const existingIdx = baseBalls.findIndex((item) => item.seq === incomingBall.seq);
          if (existingIdx !== -1) {
            const existing = baseBalls[existingIdx];
            if (existing?.commentary === null && incomingBall.commentary !== null) {
              const patchedBalls = [...baseBalls];
              patchedBalls[existingIdx] = { ...existing, commentary: incomingBall.commentary };
              return {
                ...state,
                lastSeq: nextLastSeq,
                balls: patchedBalls,
              };
            }
            return nextLastSeq === state.lastSeq ? state : { ...state, lastSeq: nextLastSeq };
          }

          let nextPending = basePending;
          const bufferedCommentary = basePending[incomingBall.seq];
          let resolvedBall = incomingBall;
          if (incomingBall.commentary === null && bufferedCommentary !== undefined) {
            resolvedBall = { ...incomingBall, commentary: bufferedCommentary };
            const { [incomingBall.seq]: _consumed, ...rest } = basePending;
            nextPending = rest;
          }

          const nextBalls = insertBallSorted(baseBalls, resolvedBall);
          const shouldUpdateMatchHeader =
            isNewCycle || state.match === null || incomingBall.seq >= state.match.latestSeq;

          const nextMatch: MatchSummary | null = shouldUpdateMatchHeader
            ? state.match
              ? {
                  ...state.match,
                  cycle: incomingBall.cycle,
                  currentInnings: incomingBall.innings,
                  currentOver: incomingBall.over,
                  latestSeq: nextLastSeq,
                  scoreboard: incomingBall.scoreboard,
                }
              : null
            : state.match;

          let nextAwayBalls = isNewCycle ? [] : state.awayBalls;
          let nextAwaySummary = isNewCycle ? null : state.awaySummary;
          if (
            state.awayFromSeq !== null &&
            resolvedBall.seq > state.awayFromSeq &&
            !nextAwayBalls.some((item) => item.seq === resolvedBall.seq)
          ) {
            nextAwayBalls = insertBallSorted(nextAwayBalls, resolvedBall);
            if (state.awayCaptureActive) {
              nextAwaySummary = buildAwaySummary(state.awayFromSeq, nextAwayBalls);
            }
          }

          return {
            ...state,
            cycle: incomingBall.cycle,
            lastSeq: nextLastSeq,
            balls: nextBalls,
            pendingCommentary: nextPending,
            summaries: baseSummaries,
            overScoredEvents: baseOverScored,
            lastOverScored: baseLastOverScored,
            match: nextMatch,
            cycleChangeVersion: isNewCycle
              ? state.cycleChangeVersion + 1
              : state.cycleChangeVersion,
            awayBalls: nextAwayBalls,
            awaySummary: nextAwaySummary,
          };
        }

        case 'commentary': {
          const idx = state.balls.findIndex((ball) => ball.seq === message.seq);
          if (idx === -1) {
            return {
              ...state,
              pendingCommentary: setPendingCommentary(
                state.pendingCommentary,
                message.seq,
                message.commentary,
              ),
            };
          }
          const target = state.balls[idx];
          if (!target || target.commentary === message.commentary) {
            return state;
          }
          const patched = [...state.balls];
          patched[idx] = { ...target, commentary: message.commentary };
          return {
            ...state,
            balls: patched,
          };
        }

        case 'chat':
          return {
            ...state,
            chatMessages: mergeChatMessages(state.chatMessages, [message.message]),
          };

        case 'over_scored': {
          if (state.cycle !== null && message.cycle < state.cycle) {
            return state;
          }
          const nextEvents = upsertOverScored(state.overScoredEvents, message);
          return {
            ...state,
            overScoredEvents: nextEvents,
            lastOverScored: message,
          };
        }

        case 'leaderboard': {
          if (state.cycle !== null && message.cycle < state.cycle) {
            return state;
          }
          return {
            ...state,
            leaderboard: [...message.leaderboard],
          };
        }

        case 'summary':
        case 'innings_summary': {
          const summary = message.data;
          if (state.cycle !== null && summary.cycle < state.cycle) {
            return state;
          }
          return {
            ...state,
            summaries: upsertSummary(state.summaries, summary),
          };
        }

        case 'error':
          return {
            ...state,
            lastError: message.error,
          };
      }
    }
  }
}

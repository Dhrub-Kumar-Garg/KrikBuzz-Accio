'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Ball, ChatMessage } from '@krikbuzz/shared';
import { defaultApiClient, type KrikbuzzApiClient } from '@/lib/api';
import {
  selectDelayedSnapshot,
  type TimestampedEntry,
  type TvSyncDelaySeconds,
} from '@/lib/insightsHelpers';
import { MatchConnection } from '@/lib/matchConnection';
import { createInitialMatchState, type MatchState } from '@/lib/matchState';
import {
  readEffectsPreference,
  readLowDataPreference,
  writeEffectsPreference,
  writeLowDataPreference,
} from '@/lib/preferences';
import { computeRewindState } from '@/lib/rewindHelpers';

const MAX_HISTORY_MS = 45_000;

export interface MatchContextValue extends MatchState {
  liveLastSeq: number;
  liveBalls: Ball[];
  isRewinding: boolean;
  rewindSeq: number | null;
  newBallsWhileRewound: number;
  tvDelaySeconds: TvSyncDelaySeconds;
  tvDelayBuffering: boolean;
  simulatingOfflineUntilMs: number | null;
  lowDataMode: boolean;
  effectsEnabled: boolean;
  setLowDataMode: (enabled: boolean) => void;
  setEffectsEnabled: (enabled: boolean) => void;
  setTvDelaySeconds: (seconds: TvSyncDelaySeconds) => void;
  setRewindSeq: (seq: number | null) => void;
  exitRewind: () => void;
  retryConnection: () => void;
  dismissAwaySummary: () => void;
  simulateLostNetwork: (durationMs?: number) => void;
  upsertChatMessage: (message: ChatMessage) => void;
  seedBalls: (balls: readonly Ball[]) => void;
}

const MatchContext = createContext<MatchContextValue | null>(null);

export interface MatchProviderProps {
  matchId: string;
  api?: KrikbuzzApiClient;
  children: ReactNode;
}

/**
 * Owns exactly one MatchConnection WebSocket above all match tabs.
 * Switching tabs never closes or reopens the socket.
 * Delays score, feed, commentary, summaries, and chat together when TV sync > 0.
 */
export function MatchProvider({ matchId, api = defaultApiClient, children }: MatchProviderProps) {
  const [rawState, setRawState] = useState<MatchState>(() => createInitialMatchState(matchId));
  const [tvDelaySeconds, setTvDelaySecondsRaw] = useState<TvSyncDelaySeconds>(0);
  const [rewindSeq, setRewindSeqRaw] = useState<number | null>(null);
  const [lowDataMode, setLowDataModeState] = useState<boolean>(false);
  const [effectsEnabled, setEffectsEnabledState] = useState<boolean>(true);
  const [tickMs, setTickMs] = useState<number>(() => Date.now());
  const [simulatingOfflineUntilMs, setSimulatingOfflineUntilMs] = useState<number | null>(null);
  const connectionRef = useRef<MatchConnection | null>(null);
  const historyRef = useRef<TimestampedEntry<MatchState>[]>([]);
  const lastCycleVersionRef = useRef<number>(0);
  const lowDataRef = useRef<boolean>(readLowDataPreference());

  useEffect(() => {
    const saved = readLowDataPreference();
    lowDataRef.current = saved;
    setLowDataModeState(saved);
    setEffectsEnabledState(readEffectsPreference());
  }, []);

  const setEffectsEnabled = useCallback((enabled: boolean): void => {
    writeEffectsPreference(enabled);
    setEffectsEnabledState(enabled);
  }, []);

  const setLowDataMode = useCallback((enabled: boolean): void => {
    const wasLowData = lowDataRef.current;
    lowDataRef.current = enabled;
    writeLowDataPreference(enabled);
    setLowDataModeState(enabled);
    if (enabled) {
      setRewindSeqRaw(null);
      setTvDelaySecondsRaw(0);
    } else if (wasLowData) {
      connectionRef.current?.refreshChat();
    }
  }, []);

  // Exit rewind cleanly when a new demo cycle replaces current-cycle balls.
  useEffect(() => {
    if (rawState.cycleChangeVersion > lastCycleVersionRef.current) {
      lastCycleVersionRef.current = rawState.cycleChangeVersion;
      setRewindSeqRaw(null);
    }
  }, [rawState.cycleChangeVersion]);

  const setTvDelaySeconds = useCallback((seconds: TvSyncDelaySeconds): void => {
    if (seconds > 0) {
      setRewindSeqRaw(null);
    }
    setTvDelaySecondsRaw(seconds);
  }, []);

  const setRewindSeq = useCallback((seq: number | null): void => {
    if (seq !== null) {
      setTvDelaySecondsRaw(0);
    }
    setRewindSeqRaw(seq);
  }, []);

  const exitRewind = useCallback((): void => {
    setRewindSeqRaw(null);
  }, []);

  useEffect(() => {
    historyRef.current = [];
    const connection = new MatchConnection({
      matchId,
      api,
      shouldLoadChat: () => !lowDataRef.current,
      onStateChange: (next) => {
        const now = Date.now();
        const cutoff = now - MAX_HISTORY_MS;
        historyRef.current = [
          ...historyRef.current.filter((entry) => entry.atMs >= cutoff),
          { atMs: now, value: next },
        ];
        setRawState(next);
      },
    });
    connectionRef.current = connection;
    connection.start();

    return () => {
      connection.stop();
      if (connectionRef.current === connection) {
        connectionRef.current = null;
      }
    };
  }, [matchId, api]);

  useEffect(() => {
    if (tvDelaySeconds === 0) {
      return;
    }
    setTickMs(Date.now());
    const id = window.setInterval(() => {
      setTickMs(Date.now());
    }, 500);
    return () => {
      window.clearInterval(id);
    };
  }, [tvDelaySeconds]);

  useEffect(() => {
    if (simulatingOfflineUntilMs === null) {
      return;
    }
    const remaining = simulatingOfflineUntilMs - Date.now();
    if (remaining <= 0) {
      setSimulatingOfflineUntilMs(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setSimulatingOfflineUntilMs(null);
    }, remaining);
    return () => {
      window.clearTimeout(timer);
    };
  }, [simulatingOfflineUntilMs]);

  const retryConnection = useCallback((): void => {
    setSimulatingOfflineUntilMs(null);
    connectionRef.current?.retry();
  }, []);

  const dismissAwaySummary = useCallback((): void => {
    connectionRef.current?.injectAction({ type: 'DISMISS_AWAY_SUMMARY' });
  }, []);

  const simulateLostNetwork = useCallback((durationMs = 10_000): void => {
    setSimulatingOfflineUntilMs(Date.now() + durationMs);
    connectionRef.current?.simulateLostNetwork(durationMs);
  }, []);

  const upsertChatMessage = useCallback((message: ChatMessage): void => {
    connectionRef.current?.injectAction({
      type: 'WS_MESSAGE',
      message: { type: 'chat', message },
    });
  }, []);

  const seedBalls = useCallback((balls: readonly Ball[]): void => {
    connectionRef.current?.injectAction({
      type: 'SEED_BALLS',
      balls,
    });
  }, []);

  const delayedSelection = useMemo(() => {
    return selectDelayedSnapshot(historyRef.current, tvDelaySeconds, tickMs, rawState);
  }, [rawState, tvDelaySeconds, tickMs]);

  const rewindComputed = useMemo(() => {
    if (rewindSeq === null || !rawState.roster || !rawState.match) {
      return null;
    }
    return computeRewindState(
      rawState.balls,
      rawState.roster,
      rawState.match.totalOvers,
      rewindSeq,
      rawState.scorecard,
    );
  }, [rewindSeq, rawState.balls, rawState.roster, rawState.match, rawState.scorecard]);

  const value = useMemo<MatchContextValue>(() => {
    const view = delayedSelection.value;
    const isRewinding = rewindComputed !== null;
    const activeMatch =
      rewindComputed && rawState.match
        ? {
            ...rawState.match,
            currentInnings: rewindComputed.activeBall.innings,
            currentOver: rewindComputed.activeBall.over,
            latestSeq: rewindComputed.activeBall.seq,
            scoreboard: rewindComputed.scorecard.scoreboard,
          }
        : view.match;
    const visibleSummaries = rewindComputed
      ? rawState.summaries.filter((summary) => {
          const innScore = rewindComputed.scorecard.innings.find(
            (item) => item.innings === summary.innings,
          );
          return innScore?.isComplete === true;
        })
      : view.summaries;

    return {
      // Delayed content fields move together (score, feed, commentary, summaries, chat).
      ...view,
      // When rewound, scoreboard, scorecard, feed, and summaries strictly reflect balls <= rewindSeq.
      match: activeMatch,
      scorecard: rewindComputed ? rewindComputed.scorecard : view.scorecard,
      balls: rewindComputed ? rewindComputed.ballsUpToPoint : view.balls,
      summaries: visibleSummaries,
      // Real-time connection diagnostics never lag behind TV sync delay or rewind.
      connectionState: rawState.connectionState,
      isShowingCachedData: rawState.isShowingCachedData,
      cachedAtIso: rawState.cachedAtIso,
      reconnectAttempt: rawState.reconnectAttempt,
      lastError: rawState.lastError,
      lastDeliveryDelayMs: rawState.lastDeliveryDelayMs,
      awayFromSeq: rawState.awayFromSeq,
      awayCaptureActive: rawState.awayCaptureActive,
      awayBalls: rawState.awayBalls,
      awaySummary: rawState.awaySummary,
      leaderboard: rawState.leaderboard,
      overScoredEvents: rawState.overScoredEvents,
      lastOverScored: rawState.lastOverScored,
      lastSeq: rewindComputed ? rewindComputed.activeBall.seq : view.lastSeq,
      liveLastSeq: rawState.lastSeq,
      liveBalls: rawState.balls,
      isRewinding,
      rewindSeq: isRewinding ? rewindComputed.activeBall.seq : null,
      newBallsWhileRewound: rewindComputed ? rewindComputed.newBallsCount : 0,
      tvDelaySeconds,
      tvDelayBuffering: delayedSelection.isBuffering,
      simulatingOfflineUntilMs,
      lowDataMode,
      effectsEnabled,
      setLowDataMode,
      setEffectsEnabled,
      setTvDelaySeconds,
      setRewindSeq,
      exitRewind,
      retryConnection,
      dismissAwaySummary,
      simulateLostNetwork,
      upsertChatMessage,
      seedBalls,
    };
  }, [
    delayedSelection,
    rewindComputed,
    rawState,
    tvDelaySeconds,
    simulatingOfflineUntilMs,
    lowDataMode,
    effectsEnabled,
    setLowDataMode,
    setEffectsEnabled,
    setTvDelaySeconds,
    setRewindSeq,
    exitRewind,
    retryConnection,
    dismissAwaySummary,
    simulateLostNetwork,
    upsertChatMessage,
    seedBalls,
  ]);

  return <MatchContext.Provider value={value}>{children}</MatchContext.Provider>;
}

export function useMatch(): MatchContextValue {
  const ctx = useContext(MatchContext);
  if (!ctx) {
    throw new Error('useMatch must be used within a MatchProvider');
  }
  return ctx;
}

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

const MAX_HISTORY_MS = 45_000;

export interface MatchContextValue extends MatchState {
  liveLastSeq: number;
  tvDelaySeconds: TvSyncDelaySeconds;
  tvDelayBuffering: boolean;
  simulatingOfflineUntilMs: number | null;
  setTvDelaySeconds: (seconds: TvSyncDelaySeconds) => void;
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
  const [tvDelaySeconds, setTvDelaySeconds] = useState<TvSyncDelaySeconds>(0);
  const [tickMs, setTickMs] = useState<number>(() => Date.now());
  const [simulatingOfflineUntilMs, setSimulatingOfflineUntilMs] = useState<number | null>(null);
  const connectionRef = useRef<MatchConnection | null>(null);
  const historyRef = useRef<TimestampedEntry<MatchState>[]>([]);

  useEffect(() => {
    historyRef.current = [];
    const connection = new MatchConnection({
      matchId,
      api,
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

  const value = useMemo<MatchContextValue>(() => {
    const view = delayedSelection.value;
    return {
      // Delayed content fields move together (score, feed, commentary, summaries, chat).
      ...view,
      // Real-time connection diagnostics never lag behind TV sync delay.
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
      lastSeq: view.lastSeq,
      liveLastSeq: rawState.lastSeq,
      tvDelaySeconds,
      tvDelayBuffering: delayedSelection.isBuffering,
      simulatingOfflineUntilMs,
      setTvDelaySeconds,
      retryConnection,
      dismissAwaySummary,
      simulateLostNetwork,
      upsertChatMessage,
      seedBalls,
    };
  }, [
    delayedSelection,
    rawState,
    tvDelaySeconds,
    simulatingOfflineUntilMs,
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

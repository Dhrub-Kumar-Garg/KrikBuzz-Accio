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
import { MatchConnection } from '@/lib/matchConnection';
import { createInitialMatchState, type MatchState } from '@/lib/matchState';

export interface MatchContextValue extends MatchState {
  retryConnection: () => void;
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
 */
export function MatchProvider({ matchId, api = defaultApiClient, children }: MatchProviderProps) {
  const [state, setState] = useState<MatchState>(() => createInitialMatchState(matchId));
  const connectionRef = useRef<MatchConnection | null>(null);

  useEffect(() => {
    const connection = new MatchConnection({
      matchId,
      api,
      onStateChange: (next) => {
        setState(next);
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

  const retryConnection = useCallback((): void => {
    connectionRef.current?.retry();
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

  const value = useMemo<MatchContextValue>(
    () => ({
      ...state,
      retryConnection,
      upsertChatMessage,
      seedBalls,
    }),
    [state, retryConnection, upsertChatMessage, seedBalls],
  );

  return <MatchContext.Provider value={value}>{children}</MatchContext.Provider>;
}

export function useMatch(): MatchContextValue {
  const ctx = useContext(MatchContext);
  if (!ctx) {
    throw new Error('useMatch must be used within a MatchProvider');
  }
  return ctx;
}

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
import { defaultApiClient, type KrikbuzzApiClient } from '@/lib/api';
import { MatchConnection } from '@/lib/matchConnection';
import { createInitialMatchState, type MatchState } from '@/lib/matchState';

export interface MatchContextValue extends MatchState {
  retryConnection: () => void;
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

  const value = useMemo<MatchContextValue>(
    () => ({
      ...state,
      retryConnection,
    }),
    [state, retryConnection],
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

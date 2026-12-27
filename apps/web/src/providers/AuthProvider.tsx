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
import type { LoginRequest, PublicUser, SignupRequest } from '@krikbuzz/shared';
import { KrikbuzzApiClient } from '@/lib/api';
import {
  clearStoredToken,
  getBrowserTokenStorage,
  readStoredToken,
  validateSessionWithMe,
  writeStoredToken,
} from '@/lib/authSession';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';
export type AuthDialogMode = 'login' | 'signup';

export interface AuthContextValue {
  status: AuthStatus;
  user: PublicUser | null;
  token: string | null;
  error: string | null;
  api: KrikbuzzApiClient;
  authDialogOpen: boolean;
  authDialogMode: AuthDialogMode;
  openAuthDialog: (mode?: AuthDialogMode) => void;
  closeAuthDialog: () => void;
  login: (payload: LoginRequest) => Promise<PublicUser>;
  signup: (payload: SignupRequest) => Promise<PublicUser>;
  logout: () => void;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authDialogMode, setAuthDialogMode] = useState<AuthDialogMode>('login');

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

  const api = useMemo(
    () =>
      new KrikbuzzApiClient({
        getToken: () => tokenRef.current ?? readStoredToken(getBrowserTokenStorage()),
      }),
    [],
  );

  const refreshMe = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setStatus('loading');
      setError(null);
      const result = await validateSessionWithMe(api, getBrowserTokenStorage(), signal);
      if (signal?.aborted) {
        return;
      }
      setToken(result.token);
      tokenRef.current = result.token;
      setUser(result.user);
      setStatus(result.status);
      setError(result.status === 'error' ? result.error : null);
    },
    [api],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshMe(controller.signal);
    return () => {
      controller.abort();
    };
  }, [refreshMe]);

  const openAuthDialog = useCallback((mode: AuthDialogMode = 'login'): void => {
    setAuthDialogMode(mode);
    setAuthDialogOpen(true);
  }, []);

  const closeAuthDialog = useCallback((): void => {
    setAuthDialogOpen(false);
  }, []);

  const login = useCallback(
    async (payload: LoginRequest): Promise<PublicUser> => {
      setError(null);
      const response = await api.login(payload);
      writeStoredToken(response.token, getBrowserTokenStorage());
      tokenRef.current = response.token;
      setToken(response.token);
      setUser(response.user);
      setStatus('authenticated');
      return response.user;
    },
    [api],
  );

  const signup = useCallback(
    async (payload: SignupRequest): Promise<PublicUser> => {
      setError(null);
      const response = await api.signup(payload);
      writeStoredToken(response.token, getBrowserTokenStorage());
      tokenRef.current = response.token;
      setToken(response.token);
      setUser(response.user);
      setStatus('authenticated');
      return response.user;
    },
    [api],
  );

  const logout = useCallback((): void => {
    clearStoredToken(getBrowserTokenStorage());
    tokenRef.current = null;
    setToken(null);
    setUser(null);
    setError(null);
    setStatus('unauthenticated');
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      token,
      error,
      api,
      authDialogOpen,
      authDialogMode,
      openAuthDialog,
      closeAuthDialog,
      login,
      signup,
      logout,
      refreshMe: () => refreshMe(),
    }),
    [
      status,
      user,
      token,
      error,
      api,
      authDialogOpen,
      authDialogMode,
      openAuthDialog,
      closeAuthDialog,
      login,
      signup,
      logout,
      refreshMe,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

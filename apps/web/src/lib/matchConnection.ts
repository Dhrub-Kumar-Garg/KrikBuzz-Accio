import { wsServerMessageSchema } from '@krikbuzz/shared';
import { ApiError, type KrikbuzzApiClient, type MatchSnapshot } from './api';
import { buildMatchWsUrl } from './env';
import {
  createInitialMatchState,
  matchReducer,
  type MatchAction,
  type MatchState,
} from './matchState';
import {
  readCachedScorecard,
  writeCachedScorecard,
  type CachedScorecardRecord,
} from './offlineCache';

export const RECONNECT_BASE_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 15_000;

export interface WebSocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  close: (code?: number, reason?: string) => void;
}

function createBrowserWebSocket(url: string): WebSocketLike {
  const ws = new WebSocket(url);
  const adapter: WebSocketLike = {
    get readyState() {
      return ws.readyState;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    close: (code?: number, reason?: string) => {
      ws.close(code, reason);
    },
  };
  ws.onopen = () => {
    adapter.onopen?.();
  };
  ws.onmessage = (event) => {
    adapter.onmessage?.({ data: event.data as unknown });
  };
  ws.onerror = () => {
    adapter.onerror?.();
  };
  ws.onclose = () => {
    adapter.onclose?.();
  };
  return adapter;
}

export interface NetworkMonitor {
  isOnline: () => boolean;
  subscribe: (handlers: { onOnline: () => void; onOffline: () => void }) => () => void;
}

export interface TimerScheduler {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface MatchConnectionOptions {
  matchId: string;
  api: Pick<
    KrikbuzzApiClient,
    'getMatchSnapshot' | 'getChatMessages' | 'getSummaries' | 'getLeaderboard'
  > &
    Partial<Pick<KrikbuzzApiClient, 'getBallsSince'>>;
  createSocket?: (url: string) => WebSocketLike;
  buildWsUrl?: (matchId: string, since?: number) => string;
  network?: NetworkMonitor;
  timers?: TimerScheduler;
  scorecardCache?: {
    read: (matchId: string) => CachedScorecardRecord | null;
    write: (matchId: string, snapshot: MatchSnapshot, savedAtIso: string) => void;
  };
  random?: () => number;
  /** When returning false (e.g. low-data mode), chat history is not fetched and chat frames are ignored. */
  shouldLoadChat?: () => boolean;
  onStateChange: (state: MatchState) => void;
}

/**
 * Exponential backoff with jitter (50%..100% of capped base window), strictly <= 15,000ms.
 */
export function computeReconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.min(attempt, 10));
  const raw = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** safeAttempt);
  const clampedRandom = Math.min(1, Math.max(0, random()));
  const jittered = Math.round(raw * (0.5 + clampedRandom * 0.5));
  return Math.min(RECONNECT_MAX_DELAY_MS, Math.max(0, jittered));
}

function defaultNetworkMonitor(): NetworkMonitor {
  return {
    isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
    subscribe: ({ onOnline, onOffline }) => {
      if (typeof window === 'undefined') {
        return () => undefined;
      }
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      };
    },
  };
}

function defaultTimers(): TimerScheduler {
  return {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => {
      globalThis.clearTimeout(handle);
    },
  };
}

/**
 * Single match realtime connection controller:
 * 1. Fetches snapshot first (`GET /api/matches/:id`).
 * 2. Connects `/ws?matchId=<id>&since=<lastSeq>`.
 * 3. Deduplicates balls, patches commentary, resets cleanly on new cycle (and refreshes snapshot).
 * 4. Reconnects with exponential backoff + jitter capped at 15s across `connecting`/`live`/`reconnecting`/`offline`.
 */
export class MatchConnection {
  private state: MatchState;
  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private replayCaptureTimer: ReturnType<typeof setTimeout> | null = null;
  private simulatedOfflineTimer: ReturnType<typeof setTimeout> | null = null;
  private simulatingOffline = false;
  private snapshotController: AbortController | null = null;
  private unsubscribeNetwork: (() => void) | null = null;
  private stopped = false;
  private started = false;
  private snapshotInFlight = false;
  private snapshotRefreshQueued = false;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly resolveWsUrl: (matchId: string, since?: number) => string;
  private readonly network: NetworkMonitor;
  private readonly timers: TimerScheduler;
  private readonly scorecardCache: {
    read: (matchId: string) => CachedScorecardRecord | null;
    write: (matchId: string, snapshot: MatchSnapshot, savedAtIso: string) => void;
  };
  private readonly random: () => number;

  constructor(private readonly options: MatchConnectionOptions) {
    this.state = createInitialMatchState(options.matchId);
    this.createSocket = options.createSocket ?? createBrowserWebSocket;
    this.resolveWsUrl = options.buildWsUrl ?? buildMatchWsUrl;
    this.network = options.network ?? defaultNetworkMonitor();
    this.timers = options.timers ?? defaultTimers();
    this.scorecardCache = options.scorecardCache ?? {
      read: (matchId) => readCachedScorecard(matchId),
      write: (matchId, snapshot, savedAtIso) => {
        writeCachedScorecard(matchId, snapshot, savedAtIso);
      },
    };
    this.random = options.random ?? Math.random;
  }

  private hydrateCachedScorecardIfNeeded(): boolean {
    if (this.state.snapshotLoaded) {
      return false;
    }
    const cached = this.scorecardCache.read(this.options.matchId);
    if (!cached) {
      return false;
    }
    this.dispatch({
      type: 'CACHED_SNAPSHOT_LOADED',
      snapshot: cached.snapshot,
      cachedAtIso: cached.savedAtIso,
    });
    return true;
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  getState(): MatchState {
    return this.state;
  }

  private dispatch(action: MatchAction): void {
    const next = matchReducer(this.state, action);
    if (next !== this.state) {
      this.state = next;
      this.options.onStateChange(next);
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.options.onStateChange(this.state);

    this.unsubscribeNetwork = this.network.subscribe({
      onOnline: () => {
        if (this.stopped) return;
        this.clearReconnectTimer();
        this.dispatch({
          type: 'CONNECTION_STATE',
          connectionState: this.state.snapshotLoaded ? 'reconnecting' : 'connecting',
          reconnectAttempt: 0,
          error: null,
        });
        void this.connectFlow();
      },
      onOffline: () => {
        if (this.stopped) return;
        this.clearReconnectTimer();
        this.snapshotController?.abort();
        this.snapshotController = null;
        this.closeSocketSilently();
        this.hydrateCachedScorecardIfNeeded();
        this.dispatch({
          type: 'CONNECTION_STATE',
          connectionState: 'offline',
          error: 'Network offline',
        });
      },
    });

    if (!this.network.isOnline()) {
      this.hydrateCachedScorecardIfNeeded();
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'offline',
        error: 'Network offline',
      });
      return;
    }

    void this.connectFlow();
  }

  retry(): void {
    if (this.stopped) return;
    this.clearSimulatedOfflineTimer();
    this.simulatingOffline = false;
    this.clearReconnectTimer();
    if (!this.network.isOnline()) {
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'offline',
        error: 'Network offline',
      });
      return;
    }
    this.dispatch({
      type: 'CONNECTION_STATE',
      connectionState: this.state.snapshotLoaded ? 'reconnecting' : 'connecting',
      reconnectAttempt: 0,
      error: null,
    });
    void this.connectFlow();
  }

  simulateLostNetwork(durationMs = 10_000): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.clearReplayCaptureTimer();
    this.clearSimulatedOfflineTimer();
    this.simulatingOffline = true;
    this.closeSocketSilently();
    this.dispatch({
      type: 'CONNECTION_STATE',
      connectionState: 'offline',
      error: `Simulated lost network (${String(Math.round(durationMs / 1000))}s)`,
    });
    this.simulatedOfflineTimer = this.timers.setTimeout(() => {
      this.simulatedOfflineTimer = null;
      if (this.stopped) return;
      this.simulatingOffline = false;
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: this.state.snapshotLoaded ? 'reconnecting' : 'connecting',
        reconnectAttempt: 0,
        error: null,
      });
      void this.connectFlow();
    }, durationMs);
  }

  injectAction(action: MatchAction): void {
    if (this.stopped) return;
    this.dispatch(action);
  }

  stop(): void {
    this.stopped = true;
    this.simulatingOffline = false;
    this.clearReconnectTimer();
    this.clearReplayCaptureTimer();
    this.clearSimulatedOfflineTimer();
    this.snapshotController?.abort();
    this.snapshotController = null;
    this.unsubscribeNetwork?.();
    this.unsubscribeNetwork = null;
    this.closeSocketSilently();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.timers.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearReplayCaptureTimer(): void {
    if (this.replayCaptureTimer !== null) {
      this.timers.clearTimeout(this.replayCaptureTimer);
      this.replayCaptureTimer = null;
    }
  }

  private clearSimulatedOfflineTimer(): void {
    if (this.simulatedOfflineTimer !== null) {
      this.timers.clearTimeout(this.simulatedOfflineTimer);
      this.simulatedOfflineTimer = null;
    }
  }

  private closeSocketSilently(): void {
    const active = this.socket;
    this.socket = null;
    if (!active) return;
    active.onopen = null;
    active.onmessage = null;
    active.onerror = null;
    active.onclose = null;
    try {
      active.close(1000, 'Client closing');
    } catch {
      // Ignore already-closed socket errors.
    }
  }

  private scheduleReconnect(errorMessage: string | null, forceOffline = false): void {
    if (this.stopped) return;
    if (!this.network.isOnline()) {
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'offline',
        error: 'Network offline',
      });
      return;
    }

    const attempt = this.state.reconnectAttempt;
    const delayMs = computeReconnectDelayMs(attempt, this.random);
    // Keep retrying quietly when offline is detected (SW cache header, cached data, or repeated
    // failures where mobile browsers leave navigator.onLine=true in airplane mode).
    const showOffline = forceOffline || this.state.isShowingCachedData || attempt >= 2;
    this.dispatch({
      type: 'CONNECTION_STATE',
      connectionState: showOffline ? 'offline' : 'reconnecting',
      reconnectAttempt: attempt + 1,
      error: errorMessage,
    });

    this.clearReconnectTimer();
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        void this.connectFlow();
      }
    }, delayMs);
  }

  private async seedSecondaryData(): Promise<void> {
    const loadChat = this.options.shouldLoadChat ? this.options.shouldLoadChat() : true;
    const ballsPromise = this.options.api.getBallsSince
      ? this.options.api.getBallsSince(this.options.matchId, 0)
      : null;

    const [chatRes, summariesRes, leaderboardRes, ballsRes] = await Promise.allSettled([
      loadChat ? this.options.api.getChatMessages(this.options.matchId, 50) : Promise.resolve(null),
      this.options.api.getSummaries(this.options.matchId),
      this.options.api.getLeaderboard(this.options.matchId),
      ballsPromise ?? Promise.resolve(null),
    ]);
    if (this.isStopped()) return;

    if (ballsRes.status === 'fulfilled' && ballsRes.value !== null) {
      this.dispatch({ type: 'SEED_BALLS', balls: ballsRes.value.balls });
    }
    if (chatRes.status === 'fulfilled' && chatRes.value !== null) {
      this.dispatch({ type: 'SEED_CHAT', messages: chatRes.value.messages });
    }
    if (summariesRes.status === 'fulfilled') {
      this.dispatch({ type: 'SEED_SUMMARIES', summaries: summariesRes.value.summaries });
    }
    if (leaderboardRes.status === 'fulfilled') {
      this.dispatch({ type: 'SEED_LEADERBOARD', leaderboard: leaderboardRes.value.leaderboard });
    }
  }

  refreshChat(): void {
    if (this.isStopped() || !this.network.isOnline()) {
      return;
    }
    if (this.options.shouldLoadChat && !this.options.shouldLoadChat()) {
      return;
    }
    void this.options.api
      .getChatMessages(this.options.matchId, 50)
      .then((res) => {
        if (!this.isStopped()) {
          this.dispatch({ type: 'SEED_CHAT', messages: res.messages });
        }
      })
      .catch(() => {
        // Non-fatal lazy load.
      });
  }

  private async refreshSnapshot(): Promise<void> {
    if (this.isStopped() || !this.network.isOnline()) {
      return;
    }
    if (this.snapshotInFlight) {
      this.snapshotRefreshQueued = true;
      return;
    }
    this.snapshotInFlight = true;
    try {
      const snapshot = await this.options.api.getMatchSnapshot(this.options.matchId);
      if (!this.isStopped()) {
        const savedAtIso = new Date().toISOString();
        this.scorecardCache.write(this.options.matchId, snapshot, savedAtIso);
        this.dispatch({ type: 'SNAPSHOT_LOADED', snapshot, loadedAtIso: savedAtIso });
      }
    } catch {
      // Non-fatal refresh; live stream continues with existing state.
    } finally {
      this.snapshotInFlight = false;
      if (this.snapshotRefreshQueued && !this.isStopped()) {
        this.snapshotRefreshQueued = false;
        void this.refreshSnapshot();
      }
    }
  }

  private async refreshLeaderboard(): Promise<void> {
    if (this.isStopped() || !this.network.isOnline()) {
      return;
    }
    try {
      const res = await this.options.api.getLeaderboard(this.options.matchId);
      if (!this.isStopped()) {
        this.dispatch({ type: 'SEED_LEADERBOARD', leaderboard: res.leaderboard });
      }
    } catch {
      // Non-fatal refresh.
    }
  }

  private async connectFlow(): Promise<void> {
    if (this.isStopped()) return;
    if (!this.network.isOnline()) {
      this.hydrateCachedScorecardIfNeeded();
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'offline',
        error: 'Network offline',
      });
      return;
    }

    if (!this.state.snapshotLoaded || this.state.isShowingCachedData) {
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'connecting',
        error: null,
      });

      this.snapshotController?.abort();
      const controller = new AbortController();
      this.snapshotController = controller;

      try {
        const snapshot = await this.options.api.getMatchSnapshot(this.options.matchId, {
          signal: controller.signal,
        });
        if (this.isStopped() || controller.signal.aborted) return;
        this.snapshotController = null;
        const savedAtIso = new Date().toISOString();
        this.scorecardCache.write(this.options.matchId, snapshot, savedAtIso);
        this.dispatch({ type: 'SNAPSHOT_LOADED', snapshot, loadedAtIso: savedAtIso });
        void this.seedSecondaryData();
      } catch (error: unknown) {
        if (this.isStopped() || controller.signal.aborted) return;
        this.snapshotController = null;
        const isOfflineCacheHit =
          error instanceof ApiError && error.status === 503 && /offline/i.test(error.message);
        const loadedCache = this.hydrateCachedScorecardIfNeeded();
        if (loadedCache || isOfflineCacheHit) {
          this.dispatch({
            type: 'CONNECTION_STATE',
            connectionState: 'offline',
            error: 'Offline: showing cached scorecard',
          });
        }
        const message = error instanceof Error ? error.message : 'Failed to load match snapshot';
        this.scheduleReconnect(message, loadedCache || isOfflineCacheHit);
        return;
      }
    }

    this.openSocket();
  }

  private openSocket(): void {
    if (this.stopped) return;
    this.closeSocketSilently();

    const wsUrl = this.resolveWsUrl(this.options.matchId, this.state.lastSeq);
    let socket: WebSocketLike;
    try {
      socket = this.createSocket(wsUrl);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to open WebSocket';
      this.scheduleReconnect(message);
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (this.stopped || this.socket !== socket) return;
      const hadAwayWindow = this.state.awayFromSeq !== null;
      this.dispatch({
        type: 'CONNECTION_STATE',
        connectionState: 'live',
        reconnectAttempt: 0,
        error: null,
      });
      if (hadAwayWindow) {
        this.dispatch({ type: 'BEGIN_AWAY_CAPTURE' });
        this.clearReplayCaptureTimer();
        this.replayCaptureTimer = this.timers.setTimeout(() => {
          this.replayCaptureTimer = null;
          if (!this.isStopped()) {
            this.dispatch({ type: 'END_AWAY_CAPTURE' });
          }
        }, 2500);
      }
    };

    socket.onmessage = (event) => {
      if (this.stopped || this.socket !== socket) return;
      const recvMs = Date.now();
      const rawText = typeof event.data === 'string' ? event.data : '';
      if (rawText.length === 0) return;

      let json: unknown;
      try {
        json = JSON.parse(rawText) as unknown;
      } catch {
        console.warn('Ignoring malformed WebSocket JSON frame');
        return;
      }

      const parsed = wsServerMessageSchema.safeParse(json);
      if (!parsed.success) {
        console.warn('Ignoring invalid WebSocket message frame');
        return;
      }

      if (
        parsed.data.type === 'chat' &&
        this.options.shouldLoadChat &&
        !this.options.shouldLoadChat()
      ) {
        return;
      }

      if (parsed.data.type === 'ball') {
        const tsRaw = parsed.data.server_ts ?? parsed.data.timestamp;
        const parsedMs = Date.parse(tsRaw);
        if (!Number.isNaN(parsedMs)) {
          this.dispatch({
            type: 'SET_DELIVERY_DELAY',
            delayMs: recvMs - parsedMs,
          });
        }
      }

      const prevCycleVersion = this.state.cycleChangeVersion;
      this.dispatch({ type: 'WS_MESSAGE', message: parsed.data });

      if (this.state.cycleChangeVersion > prevCycleVersion || parsed.data.type === 'ball') {
        void this.refreshSnapshot();
      } else if (parsed.data.type === 'over_scored') {
        void this.refreshLeaderboard();
      }
    };

    socket.onerror = () => {
      // Wait for close event to drive single reconnect path.
    };

    socket.onclose = () => {
      if (this.stopped || this.simulatingOffline || this.socket !== socket) return;
      this.socket = null;
      this.scheduleReconnect('Live connection closed');
    };
  }
}

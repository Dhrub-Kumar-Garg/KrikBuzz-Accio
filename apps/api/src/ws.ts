import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { wsErrorMessageSchema, wsQuerySchema } from '@krikbuzz/shared';

const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;

interface TrackedWebSocket extends WebSocket {
  isAlive?: boolean;
}

export interface WsEchoHandle {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

/**
 * Temporary WebSocket echo handler mounted at `/ws` for skeleton deployment verification.
 * Accepts bare `/ws` connections (for smoke checks) or `/ws?matchId=<id>&since=<seq>`,
 * validating query params via Zod when provided.
 */
export function attachWsEcho(server: http.Server): WsEchoHandle {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as TrackedWebSocket;
      if (tracked.isAlive === false) {
        tracked.terminate();
        continue;
      }
      tracked.isAlive = false;
      tracked.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  wss.on('connection', (socket: WebSocket, req: http.IncomingMessage) => {
    const tracked = socket as TrackedWebSocket;
    tracked.isAlive = true;

    const parsedUrl = new URL(req.url ?? '/ws', 'http://localhost');
    if (parsedUrl.searchParams.has('matchId') || parsedUrl.searchParams.has('since')) {
      const validated = wsQuerySchema.safeParse({
        matchId: parsedUrl.searchParams.get('matchId') ?? undefined,
        since: parsedUrl.searchParams.get('since') ?? undefined,
      });
      if (!validated.success) {
        const message = wsErrorMessageSchema.parse({
          type: 'error',
          error: 'Invalid WebSocket query parameters',
        });
        tracked.send(JSON.stringify(message));
        tracked.close(1008, 'Invalid query parameters');
        return;
      }
    }

    tracked.on('pong', () => {
      tracked.isAlive = true;
    });

    tracked.on('message', (data, isBinary) => {
      if (tracked.readyState !== WebSocket.OPEN) {
        return;
      }
      if (isBinary) {
        tracked.send(data, { binary: true });
        return;
      }
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      tracked.send(text);
    });

    tracked.on('error', (error) => {
      console.warn('WebSocket client error:', error.message);
    });
  });

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return {
    wss,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(heartbeat);
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      }),
  };
}

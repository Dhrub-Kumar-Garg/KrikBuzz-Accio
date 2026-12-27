import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../app.js';
import { attachWsEcho, type WsEchoHandle } from '../ws.js';

interface RunningServer {
  server: http.Server;
  wsEcho: WsEchoHandle;
  port: number;
}

const activeServers: RunningServer[] = [];

async function startTestServer(): Promise<RunningServer> {
  const app = createApp({
    checkPostgres: () => Promise.resolve(true),
    checkRedis: () => Promise.resolve(true),
    corsOrigins: ['http://localhost:3000'],
    bodyLimit: '10kb',
  });
  const server = http.createServer(app);
  const wsEcho = attachWsEcho(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const handle: RunningServer = { server, wsEcho, port: address.port };
  activeServers.push(handle);
  return handle;
}

function receiveNextMessage(client: WebSocket): Promise<{ text: string; isBinary: boolean }> {
  return new Promise((resolve, reject) => {
    client.once('message', (data, isBinary) => {
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      resolve({ text, isBinary });
    });
    client.once('error', reject);
  });
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const running = activeServers.pop();
    if (!running) {
      continue;
    }
    await running.wsEcho.close();
    await new Promise<void>((resolve) => {
      running.server.close(() => {
        resolve();
      });
    });
  }
});

describe('temporary WebSocket echo at /ws', () => {
  it('echoes text messages on bare /ws path', async () => {
    const { port } = await startTestServer();
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/ws`);

    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', reject);
    });

    const next = receiveNextMessage(client);
    client.send('krikbuzz-ping');
    const echoed = await next;
    expect(echoed).toEqual({ text: 'krikbuzz-ping', isBinary: false });
    client.close();
  });

  it('echoes messages when valid matchId and since query params are provided', async () => {
    const { port } = await startTestServer();
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/ws?matchId=demo&since=5`);

    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', reject);
    });

    const next = receiveNextMessage(client);
    client.send('{"hello":"world"}');
    const echoed = await next;
    expect(echoed).toEqual({ text: '{"hello":"world"}', isBinary: false });
    client.close();
  });

  it('rejects invalid query params with error frame and close code 1008', async () => {
    const { port } = await startTestServer();
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/ws?matchId=demo&since=-2`);

    const messagePromise = receiveNextMessage(client);
    const closePromise = new Promise<number>((resolve) => {
      client.once('close', (code) => {
        resolve(code);
      });
    });

    const [message, closeCode] = await Promise.all([messagePromise, closePromise]);
    expect(JSON.parse(message.text)).toEqual({
      type: 'error',
      error: 'Invalid WebSocket query parameters',
    });
    expect(closeCode).toBe(1008);
  });

  it('keeps HTTP /api/health working alongside /ws', async () => {
    const { port } = await startTestServer();
    const response = await fetch(`http://127.0.0.1:${String(port)}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});

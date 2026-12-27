/**
 * WebSocket load and reliability test for Krikbuzz Live.
 *
 * Usage:
 *   npx tsx scripts/load-test-ws.ts --url ws://127.0.0.1:4000/ws?matchId=demo --clients 50 --duration 60
 *
 * Checks:
 * - Connects N clients simultaneously and verifies every client receives an identical contiguous seq stream.
 * - Measures live ball fan-out latency (p50, p95, max) corrected for client/server clock offset.
 * - Disconnects 10 clients, waits for 3 new balls, reconnects with `since=<lastSeq>`, and compares full streams.
 * - Opens a fresh client with `since=0` and verifies complete untruncated replay from seq 1.
 * - Exits with code 1 on any gap, duplicate, mismatch, connection error, or live latency > 1000ms.
 */

const MAX_ALLOWED_LATENCY_MS = 1000;
const DISCONNECT_COUNT = 10;
const WAIT_MISSED_BALLS = 3;

interface CliArgs {
  url: string;
  clients: number;
  durationSeconds: number;
  maxLatencyMs: number;
}

interface BallFrame {
  type: 'ball';
  seq: number;
  server_ts?: string;
  timestamp?: string;
}

interface ClientTracker {
  id: number;
  socket: WebSocket | null;
  seqs: number[];
  seen: Set<number>;
  duplicates: number[];
  gaps: [number, number][];
  latenciesMs: number[];
  reconnecting: boolean;
  disconnectedAtSeq: number | null;
  errors: string[];
}

function parseArgs(argv: string[]): CliArgs {
  let url = 'ws://127.0.0.1:4000/ws?matchId=demo';
  let clients = 50;
  let durationSeconds = 60;
  let maxLatencyMs = MAX_ALLOWED_LATENCY_MS;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) {
      url = next;
      i += 1;
    } else if (arg === '--clients' && next) {
      clients = Number(next);
      i += 1;
    } else if (arg === '--duration' && next) {
      durationSeconds = Number(next);
      i += 1;
    } else if (arg === '--max-latency' && next) {
      maxLatencyMs = Number(next);
      i += 1;
    }
  }

  if (!Number.isInteger(clients) || clients < DISCONNECT_COUNT) {
    throw new Error(`--clients must be an integer >= ${String(DISCONNECT_COUNT)}`);
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('--duration must be a positive number of seconds');
  }
  if (!Number.isFinite(maxLatencyMs) || maxLatencyMs <= 0) {
    throw new Error('--max-latency must be a positive number');
  }

  return { url, clients, durationSeconds, maxLatencyMs };
}

function parseWsTarget(rawUrl: string): {
  baseWsUrl: string;
  matchId: string;
  httpOrigin: string;
} {
  const parsed = new URL(rawUrl);
  const matchId = parsed.searchParams.get('matchId') ?? 'demo';
  const httpProtocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  const httpOrigin = `${httpProtocol}//${parsed.host}`;
  const baseWsUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  return { baseWsUrl, matchId, httpOrigin };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function estimateClockOffsetMs(
  httpOrigin: string,
): Promise<{ offsetMs: number; minRttMs: number; source: string }> {
  let bestRtt = Infinity;
  let bestOffset = 0;
  let source = 'none';

  for (let i = 0; i < 5; i += 1) {
    const t0 = Date.now();
    const response = await fetch(`${httpOrigin}/api/health`, { cache: 'no-store' });
    const t1 = Date.now();
    const rtt = t1 - t0;
    const midpoint = (t0 + t1) / 2;

    const exactHeader = response.headers.get('x-server-time-ms');
    const dateHeader = response.headers.get('date');

    let serverMs: number | null = null;
    let probeSource = 'none';
    if (exactHeader && /^\d+$/.test(exactHeader.trim())) {
      serverMs = Number(exactHeader.trim());
      probeSource = 'x-server-time-ms';
    } else if (dateHeader) {
      const parsedDate = Date.parse(dateHeader);
      if (!Number.isNaN(parsedDate)) {
        // HTTP Date header has 1-second resolution; midpoint estimate shifts by +500ms.
        serverMs = parsedDate + 500;
        probeSource = 'http-date';
      }
    }

    if (serverMs !== null && rtt < bestRtt) {
      bestRtt = rtt;
      bestOffset = serverMs - midpoint;
      source = probeSource;
    }
  }

  return { offsetMs: round2(bestOffset), minRttMs: bestRtt, source };
}

function connectTracker(
  tracker: ClientTracker,
  wsUrl: string,
  clockOffsetMs: number,
  recordLatency: boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    tracker.socket = socket;

    let opened = false;
    const openTimeout = setTimeout(() => {
      if (!opened) {
        socket.close();
        reject(new Error(`Client ${String(tracker.id)} open timed out`));
      }
    }, 10_000);

    socket.addEventListener('open', () => {
      opened = true;
      clearTimeout(openTimeout);
      resolve();
    });

    socket.addEventListener('message', (event) => {
      if (tracker.socket !== socket) {
        return;
      }
      const recvMs = Date.now();
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        tracker.errors.push('Received invalid JSON frame');
        return;
      }
      if (typeof parsed !== 'object' || parsed === null) {
        return;
      }
      const record = parsed as Record<string, unknown>;
      if (record['type'] === 'error') {
        tracker.errors.push(`WS error frame: ${String(record['error'])}`);
        return;
      }
      if (record['type'] !== 'ball') {
        return;
      }

      const ball = parsed as BallFrame;
      if (typeof ball.seq !== 'number' || !Number.isInteger(ball.seq)) {
        tracker.errors.push(`Invalid seq: ${String(ball.seq)}`);
        return;
      }

      if (tracker.seen.has(ball.seq)) {
        tracker.duplicates.push(ball.seq);
      } else {
        tracker.seen.add(ball.seq);
      }

      const prev = tracker.seqs[tracker.seqs.length - 1];
      if (prev !== undefined && ball.seq !== prev + 1) {
        tracker.gaps.push([prev, ball.seq]);
      }
      tracker.seqs.push(ball.seq);

      if (recordLatency && !tracker.reconnecting) {
        const tsRaw = ball.server_ts ?? ball.timestamp;
        if (typeof tsRaw === 'string') {
          const serverTsMs = Date.parse(tsRaw);
          if (!Number.isNaN(serverTsMs)) {
            tracker.latenciesMs.push(recvMs + clockOffsetMs - serverTsMs);
          }
        }
      }
    });

    socket.addEventListener('error', () => {
      if (!opened) {
        clearTimeout(openTimeout);
        reject(new Error(`Client ${String(tracker.id)} WebSocket error during connect`));
        return;
      }
      if (tracker.socket === socket && !tracker.reconnecting) {
        tracker.errors.push(`Client ${String(tracker.id)} WebSocket error while connected`);
      }
    });

    socket.addEventListener('close', (event) => {
      if (tracker.socket === socket && !tracker.reconnecting) {
        tracker.errors.push(
          `Client ${String(tracker.id)} closed unexpectedly (code=${String(event.code)})`,
        );
      }
    });
  });
}

function closeTrackerSocket(tracker: ClientTracker): Promise<void> {
  const socket = tracker.socket;
  if (!socket || socket.readyState === WebSocket.CLOSED) {
    tracker.socket = null;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (tracker.socket === socket) {
        tracker.socket = null;
      }
      resolve();
    };
    const timer = setTimeout(done, 2000);
    socket.addEventListener('close', done, { once: true });
    socket.close();
  });
}

function isContiguous(seqs: readonly number[]): boolean {
  for (let i = 1; i < seqs.length; i += 1) {
    const prev = seqs[i - 1];
    const curr = seqs[i];
    if (prev === undefined || curr === undefined || curr !== prev + 1) {
      return false;
    }
  }
  return true;
}

async function run(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { baseWsUrl, matchId, httpOrigin } = parseWsTarget(args.url);

  console.info(
    `Load test starting: target=${baseWsUrl}?matchId=${matchId} clients=${String(args.clients)} duration=${String(args.durationSeconds)}s maxLatency=${String(args.maxLatencyMs)}ms`,
  );

  const clock = await estimateClockOffsetMs(httpOrigin);
  console.info(
    `Clock offset: ${String(clock.offsetMs)}ms (minRtt=${String(clock.minRttMs)}ms, source=${clock.source})`,
  );

  const matchResp = await fetch(`${httpOrigin}/api/matches/${encodeURIComponent(matchId)}`);
  if (!matchResp.ok) {
    throw new Error(`GET /api/matches/${matchId} failed with HTTP ${String(matchResp.status)}`);
  }
  const matchJson = (await matchResp.json()) as { match: { latestSeq: number } };
  const startSeq = matchJson.match.latestSeq;
  console.info(`Starting live baseline at seq=${String(startSeq)}`);

  const trackers: ClientTracker[] = Array.from({ length: args.clients }, (_v, idx) => ({
    id: idx,
    socket: null,
    seqs: [],
    seen: new Set<number>(),
    duplicates: [],
    gaps: [],
    latenciesMs: [],
    reconnecting: false,
    disconnectedAtSeq: null,
    errors: [],
  }));

  try {
    const liveUrl = `${baseWsUrl}?matchId=${encodeURIComponent(matchId)}&since=${String(startSeq)}`;
    await Promise.all(
      trackers.map((tracker) => connectTracker(tracker, liveUrl, clock.offsetMs, true)),
    );
    console.info(`Connected ${String(trackers.length)} clients.`);

    await sleep(args.durationSeconds * 1000);

    // Phase 2: Disconnect 10 clients, wait for 3 new balls, reconnect with since=<lastSeq>, compare.
    const dropGroup = trackers.slice(0, DISCONNECT_COUNT);
    const stayGroup = trackers.slice(DISCONNECT_COUNT);

    let maxDisconnectSeq = startSeq;
    for (const tracker of dropGroup) {
      tracker.reconnecting = true;
    }
    await Promise.all(dropGroup.map((tracker) => closeTrackerSocket(tracker)));
    for (const tracker of dropGroup) {
      const last = tracker.seqs[tracker.seqs.length - 1] ?? startSeq;
      tracker.disconnectedAtSeq = last;
      if (last > maxDisconnectSeq) {
        maxDisconnectSeq = last;
      }
    }
    console.info(
      `Disconnected ${String(DISCONNECT_COUNT)} clients at seq<=${String(maxDisconnectSeq)}; waiting for ${String(WAIT_MISSED_BALLS)} new balls...`,
    );

    const targetAfterDrop = maxDisconnectSeq + WAIT_MISSED_BALLS;
    const waitDeadline = Date.now() + 30_000;
    while (Date.now() < waitDeadline) {
      const refLatest = stayGroup[0]?.seqs[stayGroup[0].seqs.length - 1] ?? startSeq;
      if (refLatest >= targetAfterDrop) {
        break;
      }
      await sleep(250);
    }

    const refAfterDropWait = stayGroup[0]?.seqs[stayGroup[0].seqs.length - 1] ?? startSeq;
    const missedEnoughBalls = refAfterDropWait >= targetAfterDrop;

    await Promise.all(
      dropGroup.map((tracker) => {
        const since = tracker.disconnectedAtSeq ?? startSeq;
        const reconnectUrl = `${baseWsUrl}?matchId=${encodeURIComponent(matchId)}&since=${String(since)}`;
        return connectTracker(tracker, reconnectUrl, clock.offsetMs, false);
      }),
    );

    // Wait for reconnected clients to catch up and receive at least 1 post-reconnect live ball.
    const refAfterReconnect = stayGroup[0]?.seqs[stayGroup[0].seqs.length - 1] ?? targetAfterDrop;
    const catchupTarget = refAfterReconnect + 1;
    const catchupDeadline = Date.now() + 20_000;
    while (Date.now() < catchupDeadline) {
      const allCaughtUp = trackers.every((t) => (t.seqs[t.seqs.length - 1] ?? 0) >= catchupTarget);
      if (allCaughtUp) {
        break;
      }
      await sleep(250);
    }

    // Compare common prefix across all 50 clients (up to the minimum final seq).
    const minFinalSeq = Math.min(...trackers.map((t) => t.seqs[t.seqs.length - 1] ?? 0));
    const expectedCommon = trackers[0]?.seqs.filter((s) => s <= minFinalSeq) ?? [];
    const baselineStartOk =
      expectedCommon.length > 0 &&
      expectedCommon[0] === startSeq + 1 &&
      isContiguous(expectedCommon);
    const catchupOk = missedEnoughBalls && minFinalSeq >= catchupTarget;

    let totalGaps = 0;
    let totalDuplicates = 0;
    let streamMismatches = 0;
    let totalErrors = 0;
    const allLatencies: number[] = [];

    for (const tracker of trackers) {
      totalGaps += tracker.gaps.length;
      totalDuplicates += tracker.duplicates.length;
      totalErrors += tracker.errors.length;
      allLatencies.push(...tracker.latenciesMs);

      const slice = tracker.seqs.filter((s) => s <= minFinalSeq);
      if (!isContiguous(tracker.seqs) || JSON.stringify(slice) !== JSON.stringify(expectedCommon)) {
        streamMismatches += 1;
      }
    }

    const p50 = round2(percentile(allLatencies, 50));
    const p95 = round2(percentile(allLatencies, 95));
    const maxLat = round2(percentile(allLatencies, 100));
    const minLat = round2(percentile(allLatencies, 0));

    // Phase 3: Full since=0 replay test (no truncation).
    const restResp = await fetch(
      `${httpOrigin}/api/matches/${encodeURIComponent(matchId)}/balls?since=0`,
    );
    const restJson = (await restResp.json()) as { balls: { seq: number }[] };
    const refAllSeqs = restJson.balls.map((b) => b.seq);
    const latestFromRest = refAllSeqs[refAllSeqs.length - 1] ?? 0;

    const replayTracker: ClientTracker = {
      id: -1,
      socket: null,
      seqs: [],
      seen: new Set<number>(),
      duplicates: [],
      gaps: [],
      latenciesMs: [],
      reconnecting: true,
      disconnectedAtSeq: null,
      errors: [],
    };
    await connectTracker(
      replayTracker,
      `${baseWsUrl}?matchId=${encodeURIComponent(matchId)}&since=0`,
      clock.offsetMs,
      false,
    );

    const replayDeadline = Date.now() + 20_000;
    while (Date.now() < replayDeadline) {
      if ((replayTracker.seqs[replayTracker.seqs.length - 1] ?? 0) >= latestFromRest) {
        break;
      }
      await sleep(200);
    }
    await closeTrackerSocket(replayTracker);

    const replayPrefix = replayTracker.seqs.filter((s) => s <= latestFromRest);
    const since0Ok =
      latestFromRest > 0 &&
      replayTracker.gaps.length === 0 &&
      replayTracker.duplicates.length === 0 &&
      replayTracker.errors.length === 0 &&
      JSON.stringify(replayPrefix) === JSON.stringify(refAllSeqs);

    console.info('\n=== LOAD TEST SUMMARY ===');
    console.info(`Clients:             ${String(args.clients)}`);
    console.info(`Duration:            ${String(args.durationSeconds)}s`);
    console.info(
      `Common final seq:    ${String(minFinalSeq)} (${String(expectedCommon.length)} balls)`,
    );
    console.info(`Live latency samples:${String(allLatencies.length)}`);
    console.info(
      `Latency min/p50/p95/max (ms): ${String(minLat)} / ${String(p50)} / ${String(p95)} / ${String(maxLat)}`,
    );
    console.info(`Total gaps:          ${String(totalGaps)}`);
    console.info(`Total duplicates:    ${String(totalDuplicates)}`);
    console.info(`Stream mismatches:   ${String(streamMismatches)}`);
    console.info(`Client errors:       ${String(totalErrors)}`);
    console.info(
      `Baseline start ok:   ${baselineStartOk ? 'PASS' : 'FAIL'} (expected first=${String(startSeq + 1)}, got=${String(expectedCommon[0] ?? 'none')})`,
    );
    console.info(
      `Reconnect catch-up:  ${catchupOk ? 'PASS' : 'FAIL'} (refAfterDrop=${String(refAfterDropWait)}, target=${String(targetAfterDrop)}, catchupTarget=${String(catchupTarget)}, minFinal=${String(minFinalSeq)})`,
    );
    console.info(
      `since=0 replay:      ${since0Ok ? 'PASS' : 'FAIL'} (${String(replayPrefix.length)}/${String(refAllSeqs.length)} balls, gaps=${String(replayTracker.gaps.length)}, dupes=${String(replayTracker.duplicates.length)})`,
    );

    const failed =
      allLatencies.length === 0 ||
      !baselineStartOk ||
      !catchupOk ||
      totalGaps > 0 ||
      totalDuplicates > 0 ||
      streamMismatches > 0 ||
      totalErrors > 0 ||
      !since0Ok ||
      maxLat > args.maxLatencyMs;

    if (failed) {
      console.error('RESULT: FAIL');
      process.exitCode = 1;
      return;
    }

    console.info('RESULT: PASS');
  } finally {
    for (const tracker of trackers) {
      tracker.reconnecting = true;
    }
    await Promise.all(trackers.map((tracker) => closeTrackerSocket(tracker)));
  }
}

run().catch((error: unknown) => {
  console.error('Load test crashed:', error);
  process.exit(1);
});

# Load Test and Failover Results

All measurements below are real outputs recorded against live Neon PostgreSQL (`ap-southeast-1`) and Upstash Redis (`ap-southeast-1`, `rediss://`). Temporary test matches and Redis locks were removed after each run.

---

## 1. Local 50-Client 60s WebSocket Load Test (Single API Instance)

Command:

```bash
npx tsx scripts/load-test-ws.ts --url "ws://127.0.0.1:4100/ws?matchId=<temp>" --clients 50 --duration 60
```

Measured output:

- **Clients:** `50`
- **Duration:** `60s`
- **Common final seq:** `28` (`27` live/reconnected balls after baseline `seq=1`)
- **Live latency samples:** `1310`
- **Latency min / p50 / p95 / max (ms):** `183.5 / 205.5 / 229.5 / 233.5` (clock offset `+67.5ms` via `X-Server-Time-Ms`; includes Upstash TLS pub/sub RTT)
- **Total gaps:** `0`
- **Total duplicates:** `0`
- **Stream mismatches:** `0`
- **Client errors:** `0`
- **Baseline start ok:** `PASS` (`expected first=2, got=2`)
- **Reconnect catch-up (10 clients dropped for 3 balls):** `PASS` (`refAfterDrop=27, target=27, catchupTarget=28, minFinal=28`)
- **`since=0` replay:** `PASS` (`28/28 balls, gaps=0, dupes=0`)
- **Result:** `PASS` (`exit 0`)

---

## 2. Local 50-Client Two-Instance Mid-Test Leader Restart

Two real compiled API processes (`api-1` on `:4101`, `api-2` on `:4102`) behind a round-robin HTTP/WS proxy (`:4100`) with upstream connection-refusal retry (matching NGINX `proxy_next_upstream`), killing and restarting the active leader (`api-1`) mid-test while 50 clients stayed active (25 per instance).

Measured output (`ha50-1798360828538`):

```json
{
  "matchId": "ha50-1798360828538",
  "clients": 50,
  "leaderKilled": "api-1",
  "survivor": "api-2",
  "startSeq": 1,
  "seqBeforeKill": 3,
  "minFinalSeq": 6,
  "ballsVerified": 5,
  "ballsAfterKill": 3,
  "reconnectEventsObserved": 25,
  "failoverMs": 11021,
  "latencyMinMs": 216.5,
  "latencyP50Ms": 224.5,
  "latencyP95Ms": 249.5,
  "latencyMaxMs": 251.5,
  "totalGaps": 0,
  "totalDuplicates": 0,
  "streamMismatches": 0,
  "contiguous": true,
  "clockOffsetMs": 62.5
}
```

Result: **`PASS` (`HA50_EXIT:0`)**

### Bugs Caught & Fixed During These Runs

1. `RedisMatchEventBus` cold-start race (`Stream isn't writeable and enableOfflineQueue options is false` with 50 simultaneous WS subscribers) → added shared per-client `ensureReady()` wait in `apps/api/src/realtime/eventBus.ts` (`a4f77a1`).
2. `web-push` Node 22 ESM default-export crash (`SyntaxError: The requested module 'web-push' does not provide an export named 'default'`) → switched to `import * as webpush from 'web-push'` in `apps/api/src/push/service.ts`.
3. `pg.Pool` saturation under 25 simultaneous cold WS connects (`timeout exceeded when trying to connect` at `2000ms` health timeout) → increased `createPostgresPool` `max` to `20` and floor `connectionTimeoutMillis` / `statement_timeout` to `10_000ms` in `apps/api/src/db.ts` while keeping `/api/health` probe timeout at `2000ms`.

---

## 3. Public URL Production Verification (`https://3.111.119.208.sslip.io`)

Deployed on AWS EC2 `t3.medium` (`ap-south-1`, Ubuntu 24.04 LTS, 2 vCPU, 4 GB RAM, 2 GB swap, 30 GB gp3) using `docker-compose.prod.yml` (self-hosted PostgreSQL 16 + backups, Redis 7 AOF `noeviction`, `api1` + `api2`, Next.js `web`, NGINX + Let's Encrypt TLS). All tests below ran externally from Windows over the public internet against `https://3.111.119.208.sslip.io`.

### 3.1 Edge, TLS, Web/PWA, and AI Checks

- `http://3.111.119.208.sslip.io/api/health` → `301 Moved Permanently` → `https://3.111.119.208.sslip.io/api/health`
- `https://3.111.119.208.sslip.io/api/health` → `200 OK` `{"status":"ok"}` (HSTS, CSP, `X-Server-Time-Ms` present)
- `GET /api/stats` load-balanced across both instances: `api-2` (`isLeader: true`) and `api-1` (`isLeader: false`)
- `GET /api/push/public-key` → `{"enabled":true,...}` (VAPID keys configured)
- Web & PWA assets: `/` `200`, `/manifest.webmanifest` `200`, `/sw.js` `200`, `/offline.html` `200`, `/icons/icon-192.png` `200`, `/icons/icon-512.png` `200`
- Let's Encrypt cert issued for `3.111.119.208.sslip.io` (expires `2027-03-27`), twice-daily renewal cron installed
- Live Gemini commentary (`gemini-3.1-flash-lite`): `api-2` recorded `ai=36 template=37 rejected=0` (`49.3%` AI share; free-tier `15 RPM` cap smoothly triggers `rate_limited_backoff` + template fallback without blocking balls); after failover, `api-1` logged `ai=3 template=5 rejected=0` and `Innings summary saved (ai) for demo cycle=3 innings=2`

### 3.2 Steady-State 50-Client 60s Public WebSocket Load Test

Command:

```bash
npx tsx scripts/load-test-ws.ts --url "wss://3.111.119.208.sslip.io/ws?matchId=demo" --clients 50 --duration 60
```

Measured output (clean run, zero concurrent side traffic):

- **Clients:** `50`
- **Duration:** `60s`
- **Common final seq:** `149` (`28` balls after baseline `seq=121`)
- **Live latency samples:** `1360`
- **Latency min / p50 / p95 / max (ms):** `28.5 / 58.5 / 239.5 / 277.5` (clock offset `75.5ms`, `minRtt=81ms`)
- **Total gaps:** `0`
- **Total duplicates:** `0`
- **Stream mismatches:** `0`
- **Client errors:** `0`
- **Baseline start ok:** `PASS` (`expected first=122, got=122`)
- **Reconnect catch-up (10 clients dropped for 3 balls):** `PASS` (`refAfterDrop=148, target=148, catchupTarget=149, minFinal=149`)
- **`since=0` replay:** `PASS` (`149/149 balls, gaps=0, dupes=0`)
- **Result:** **`PASS` (`exit 0`)**

_(Note: an earlier run overlapping with a manual `docker exec` Gemini probe into `api-2` passed integrity with `0` gaps/dupes/mismatches and `35.5 / 65.5 / 196.5 ms` min/p50/p95, but had a single `3765.5ms` max spike; the clean run above stayed under `277.5ms` max.)_

### 3.3 50-Client Public Failover Test (Restarting Active Leader `api2` Mid-Test)

With `api-2` holding the Redis leader lock (`isLeader: true`), 50 clients stayed connected to `wss://3.111.119.208.sslip.io/ws?matchId=demo` (reconnecting dropped sockets with `since=<lastSeq>`). After all 50 clients reached `seq >= 158`, `sudo docker compose -f /opt/krikbuzz/docker-compose.prod.yml restart api2` was triggered over SSH.

Measured output:

```json
{
  "url": "wss://3.111.119.208.sslip.io/ws?matchId=demo",
  "restartedService": "api2",
  "clients": 50,
  "startSeq": 156,
  "seqBeforeRestart": 158,
  "minFinalSeq": 161,
  "ballsVerified": 5,
  "ballsAfterRestart": 3,
  "reconnectEventsObserved": 24,
  "restartCommandMs": 2299,
  "recoveryWindowMs": 8005,
  "latencySamples": 178,
  "latencyMinMs": 43.5,
  "latencyP50Ms": 66.5,
  "latencyP95Ms": 95.5,
  "latencyMaxMs": 102.5,
  "totalGaps": 0,
  "totalDuplicates": 0,
  "streamMismatches": 0,
  "contiguous": true,
  "clockOffsetMs": 90.5
}
```

Result: **`PASS` (`exit 0`)** — `api-1` automatically took over leadership, all 24 clients dropped from `api-2` reconnected via NGINX with `since=<lastSeq>`, and all 50 clients received 3 post-restart balls within `8.0s` total recovery window with `0` gaps, `0` duplicates, and `102.5ms` max live latency.

### 3.4 Backup Verification and Post-Test Resource Snapshot

- Initial backup: `krikbuzz-krikbuzz-20261227T103005Z.dump` (`20704 bytes`), `sha256sum -c`: **`OK`**, `pg_restore --list`: **`42` TOC entries** (all 8 tables: `balls`, `chat_messages`, `innings_summaries`, `matches`, `predictions`, `push_subscriptions`, `schema_migrations`, `users`).
- Cron jobs installed: twice-daily Certbot renewal (`17 3,15 * * *`), daily PostgreSQL backup (`30 2 * * *`), hourly resource check (`5 * * * *`).
- Host disk: **`26%`** used (`21G` available of `29G`).
- Host memory: **`22%`** used (`859 MB` used, `2972 MB` available, `2047 MB` swap unused).
- Container memory snapshot: `postgres 42.62MiB/768MiB`, `redis 3.949MiB/256MiB`, `api-1 33.58MiB/512MiB`, `api-2 25.82MiB/512MiB`, `web 46.9MiB/512MiB`, `nginx 5.184MiB/128MiB` (all 6 running, `restarts=0` except planned `api2` test restart).

### Bugs Caught & Fixed During Live Deployment

1. `apps/web/Dockerfile` did not copy `apps/web/public` into the Next.js standalone runner (would have 404'd `/sw.js`, `/offline.html`, and PWA icons) → added `COPY --from=builder --chown=nextjs:nextjs /app/apps/web/public ./apps/web/public` (`2194636`).
2. `gemini-2.0-flash` returned `404` (deprecated on Google Gemini API) → switched `LLM_MODEL` to `gemini-3.1-flash-lite` (`200 OK`, ~`1.2s`).

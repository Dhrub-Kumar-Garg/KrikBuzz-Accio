# Krikbuzz Live

Real-time cricket match centre built with npm workspaces:

- `apps/web` — Next.js 15 App Router (TypeScript), flat editorial UI (`360px` mobile + `1440px` desktop), single-socket `MatchProvider`, TV sync delay buffer, offline PWA scorecard, Web Push opt-in, voice Ask input.
- `apps/api` — Express + `ws` API and WebSocket hub, Redis pub/sub fan-out, Redis leader-locked ball simulator (`demo`, 1 ball every `2.5s`), atomic Lua rate limiters, two-stage chat moderation, grounded AI commentary/intent/innings summary workers, Web Push (VAPID) wicket alerts.
- `packages/shared` — Shared contracts, Zod schemas, and pure T20 scoring engine.

Live deployment: **https://krikbuzz-livee.duckdns.org** (AWS EC2 `t3.medium`, `ap-south-1`).

---

## Quick start (local)

```bash
npm install
cp .env.example .env.local
# Set DATABASE_URL, REDIS_URL, JWT_SECRET (>=32 chars), ADMIN_EMAIL, ADMIN_PASSWORD (>=12 chars),
# and optional LLM_PROVIDER/LLM_API_KEY/LLM_MODEL (e.g. gemini / <key> / gemini-3.1-flash-lite)
docker compose up -d
npm run db:migrate
npm run db:seed
npm run dev
```

### Verification commands

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npx tsx scripts/load-test-ws.ts --url ws://127.0.0.1:4000/ws?matchId=demo --clients 50 --duration 60
```

See [DEPLOY.md](DEPLOY.md) for the production Docker Compose stack, TLS issuance, backups, cron jobs, and operations, and [docs/SCALING_AND_RETENTION.md](docs/SCALING_AND_RETENTION.md) for table partitioning and retention.

---

## Architecture

```mermaid
flowchart LR
    Fans["Fans (Web / Mobile PWA)"] -->|"HTTPS /api & WSS /ws"| Nginx["NGINX (TLS 1.2/1.3, 3600s WS timeout)"]
    Nginx --> Web["web (Next.js 15 standalone + SW)"]
    Nginx --> API1["api-1 (Express + ws)"]
    Nginx --> API2["api-2 (Express + ws)"]

    API1 <-->|"pub/sub match:{id}, Lua rate limits, leader lock"| Redis["Redis 7 (AOF, noeviction)"]
    API2 <-->|"pub/sub match:{id}, Lua rate limits, leader lock"| Redis

    API1 -->|"parameterised SQL"| PG["PostgreSQL 16"]
    API2 -->|"parameterised SQL"| PG
    PG --> Backup["postgres-backup (daily pg_dump -Fc + sha256)"]

    API1 -.->|"leader-only async workers"| Gemini["Gemini API (gemini-3.1-flash-lite)"]
    API2 -.->|"leader-only async workers"| Gemini
```

- **Leader election:** `SET key token NX PX <ttl>` renewed and released by token-checked Lua scripts. Only the lock holder runs the simulator, commentary worker, innings summary worker, and Web Push dispatcher.
- **Failover:** If the active leader dies or restarts, the standby acquires the lock on expiry and resumes from `matches.last_seq` with a `>= 2s` guard so failover never double-emits deliveries.
- **Contracts:** All request/response bodies and WebSocket frames are validated with Zod from `packages/shared`. Every SQL query is parameterised (`$1`, `$2`, ...).

---

## Replay and gap guard (`/ws?matchId=<id>&since=<seq>`)

Implemented in `apps/api/src/realtime/wsHub.ts` using a per-client state machine (`REPLAYING` → `LIVE` → `CLOSED`) and a serialised `sendChain` promise per socket so backfills can never be overtaken by live events:

1. **Subscribe first (`REPLAYING`):** Subscribe to Redis channel `match:{id}` _before_ querying Postgres, buffering any arriving pub/sub messages. This eliminates the window where a ball is published between DB read and subscribe.
2. **Batched DB replay:** Read balls with `seq > since` in ascending batches (`200` rows/batch, never truncating `since=0`), awaiting socket `drain` above `128 KB` so a large replay never drops a client.
3. **Buffer drain & dedupe:** Sort buffered ball events by `seq`, skip any `seq <= lastSentSeq`, and backfill from Postgres if `seq > lastSentSeq + 1`.
4. **Live + gap guard (`LIVE`):** Send live events in order. If a pub/sub frame arrives with `seq > lastSentSeq + 1`, hold it, backfill the missing range from Postgres (with short bounded retries for an uncommitted predecessor), then resume `LIVE`.
5. **Health & backpressure:** Server pings every `25s` and terminates unresponsive sockets. Slow `LIVE` clients exceeding `256 KB` buffered bytes are closed (`1008`) and catch up on reconnect via `since=<lastSeq>`.

On the client (`MatchProvider`), snapshots load first, then one shared WebSocket connects above all tabs with `since=lastSeq`, deduplicating by `seq`, patching asynchronous `commentary` updates, handling cycle rollovers, and reconnecting with exponential backoff + jitter capped at `15s`.

---

## Preventing invented stats (and the validator's limits)

### 1. "Ask the match" (`POST /api/matches/:id/ask`)

- The LLM **never writes answer prose or numbers**. It only classifies the question into a Zod-validated intent enum (`score`, `run_rate`, `target`, `top_scorer`, `batter_runs`, `bowler_wickets`, `best_bowler`, `last_wicket`, `boundaries`, `over_summary`, `current_batters`, `extras`, `partnership`, `unsupported`).
- Every stat is computed in TypeScript/SQL from the current cycle using `computeMatchScorecard()` in `packages/shared`.
- Deterministic TypeScript templates format the reply alongside up to `25` supporting ball `seq` numbers (`evidence`). Unknown player names are refused instead of reporting `0 runs`; prompt injections, trivia, and predictions return `unsupported`. If the LLM fails or times out, a keyword classifier takes over.

### 2. Per-ball AI commentary (`apps/api/src/commentary/validator.ts`)

- Runs asynchronously on the leader after ball broadcast (bounded queue, concurrency `2`, respects HTTP `429 Retry-After`, template fallback on timeout/error/rejection, plus a periodic sweeper for missing lines).
- `validateCommentaryLine` rejects:
  - Empty, multiline, or `> 160` character lines.
  - Decimals, ordinals (`1st`, `fourth`), milestone/quantity words (`fifty`, `hundred`, `hat-trick`, `half-century`, `five-for`, `twice`, `double`, `maiden`, `duck`), or any digit/number word (`single`, `couple`, `boundary`, `maximum`, `dot`, cardinals) not supported by the ball's `runsBat`, `extras`, `totalRuns`, or legality.
  - Any player/team name from the roster not involved on that ball, and any unknown mid-sentence capitalised proper noun (e.g. `Kohli`, `CSK`).
  - Match-total, chase, rate, form, streak, or history claims (`total`, `score`, `target`, `run rate`, `partnership`, `again`, `last over`, `season`, `collapse`, etc.).

### Real limits of the validator

- **Swapped run attribution:** On a combined ball (e.g. no-ball + 1 run), both `1` values are in `supportedNumbers`, so the regex cannot detect if the LLM confused which `1` came off the bat vs extras.
- **Unlisted synonyms & phrasing:** Creative idioms outside the blocklists (e.g. `"half-dozen"`, `"two in two"`, or lowercase unknown names like `"kohli"`) are not caught by word/capitalisation heuristics.
- **Sentence-start proper nouns:** An unknown capitalised word immediately following `.`, `!`, or `?` is allowed to avoid false positives on sentence starters.
- **Qualitative cricket details:** The simulator does not emit line, length, or shot type, so the validator cannot verify claims like `"cover drive"` or `"short ball"`.
- **Ask intent misrouting:** While Ask cannot invent a number, an ambiguous phrasing could route to the wrong intent and return a _true_ stat for the wrong question.

---

## What breaks first at 100,000 concurrent fans (and fixes)

| Bottleneck                       | Why it breaks first                                                                                                                                                                                                            | Concrete fix                                                                                                                                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **WebSocket sockets & memory**   | ~50k idle/active TLS sockets per Node process saturate OS file descriptors (`ulimit -n`), kernel TCP buffers, and V8 heap (~10–20 KB/socket).                                                                                  | Horizontally scale 10–20 stateless WS gateway pods behind L4/L7 LB; raise `nofile`/sysctl TCP limits; terminate TLS at ALB/NLB or Envoy edge.                                                                                                                 |
| **JSON fan-out CPU**             | `JSON.stringify(event)` executed once per client turns 1 ball into 100k serialisations and saturates the event loop.                                                                                                           | Serialise each ball payload **once** to a shared `Buffer` / string per room and broadcast pre-encoded frames; separate chat fan-out onto `match:{id}:chat` channels.                                                                                          |
| **Reconnect storms on Postgres** | After a network blip or node restart, 100k clients simultaneously hit `GET /api/matches/:id` and `GET /balls?since=<seq>`, exhausting Postgres connections and read IOPS.                                                      | Cache `snapshot:{matchId}:{lastSeq}` and recent replay windows (`last 200 balls`) in Redis/CDN; put PgBouncer + read replicas in front of Postgres; enforce exponential backoff with full jitter on clients (already implemented in `MatchProvider`).         |
| **LLM API quota & latency**      | Commentary scales per match (24 calls/min for `demo`), but chat moderation (`5/10s/user`) and Ask (`10/min/user`) scale linearly with active fans; Gemini free tier already caps at `15 RPM` (measured `49.3%` AI share live). | Upgrade to paid tiered API keys / self-hosted classifier for Stage 2 moderation, cache Ask answers by `(matchId, lastSeq, normalizedIntent)`, and rely on the existing non-blocking queue + `Retry-After` backoff + deterministic template/Stage-1 fallbacks. |

---

## Measured load test & failover results

All figures below are real outputs recorded in [docs/LOAD_TEST_RESULTS.md](docs/LOAD_TEST_RESULTS.md) — no synthetic estimates.

| Run                                                 | Clients | Balls verified          | Live latency min / p50 / p95 / max   | Gaps / Dupes / Mismatches | Extra checks                                      | Result     |
| --------------------------------------------------- | ------- | ----------------------- | ------------------------------------ | ------------------------- | ------------------------------------------------- | ---------- |
| Local 1-instance 60s (Neon + Upstash)               | `50`    | `27` (`seq 2..28`)      | `183.5 / 205.5 / 229.5 / 233.5 ms`   | `0 / 0 / 0`               | Reconnect catch-up + `since=0` (`28/28`) `PASS`   | `PASS`     |
| Local 2-instance leader kill (`api-1`)              | `50`    | `5` (`3` after kill)    | `216.5 / 224.5 / 249.5 / 251.5 ms`   | `0 / 0 / 0`               | `failoverMs: 11021`, `25` reconnects              | `PASS`     |
| **Public URL 60s (`wss://3.111.119.208.sslip.io`)** | `50`    | `28` (`seq 122..149`)   | **`28.5 / 58.5 / 239.5 / 277.5 ms`** | **`0 / 0 / 0`**           | Reconnect catch-up + `since=0` (`149/149`) `PASS` | **`PASS`** |
| **Public URL leader restart (`api2` mid-test)**     | `50`    | `5` (`3` after restart) | **`43.5 / 66.5 / 95.5 / 102.5 ms`**  | **`0 / 0 / 0`**           | `recoveryWindowMs: 8005`, `24` reconnects         | **`PASS`** |

_(An earlier public 60s run that overlapped with a manual `docker exec` Gemini probe into `api-2` had `0` gaps/dupes/mismatches and `35.5 / 65.5 / 196.5 ms` min/p50/p95, with a single `3765.5ms` spike. Live AI commentary logs on `api-2` measured `ai=36 template=37 rejected=0` (`49.3%` AI share on free-tier Gemini `15 RPM`); after failover, `api-1` saved `Innings summary saved (ai) for demo cycle=3 innings=2`.)_

---

## Live demo script (walkthrough)

1. **Open match centre** at `https://krikbuzz-livee.duckdns.org` — verify live charcoal scoreboard ticking every `2.5s`, `Commentary` newest-first, `Scorecard` semantic tables, and `Momentum` SVG chart + table toggle.
2. **Show replay & gap guard** — open **Under the hood**, inspect real `lastSeq`, delivery delay, serving instance (`api-1` or `api-2`), and click **Simulate lost network (10s)**. Confirm reconnect catches up with **While you were away** summary and **Jump to #seq** with zero missed balls.
3. **Auth, predictions & leaderboard** — sign up a fan account (server forces `role: "fan"`), predict the next unstarted over (`0-5`, `6-10`, or `11+`), try a duplicate (`409`), watch the **Fan call** split after lock and live `over_scored` leaderboard update (`10` exact / `3` adjacent / `0` otherwise).
4. **Fan chat & moderation** — post a normal message (e.g. `"What a class shot!"`, passes), post abuse/obfuscation (blocked `422`, draft preserved), send >5 messages in 10s (`429` inline message).
5. **Ask the match** — ask `"Who is the top scorer?"` (returns exact computed figure + `"Show the balls (N)"` evidence list) and `"Who will win the World Cup?"` (refused cleanly).
6. **Admin control** — log in as admin (`ADMIN_EMAIL`) and click **Bowl next ball** (`POST /api/matches/demo/simulate`; fans get `403`).
7. **TV sync** — switch `TV sync` to `10s` to show score, feed, commentary, summaries, and chat delaying together while predictions lock with explanation.

---

## Web Push (VAPID) wicket alerts

Generate a VAPID key pair once:

```bash
npx web-push generate-vapid-keys
```

Set these environment variables on `apps/api`:

```env
VAPID_PUBLIC_KEY=<public-key>
VAPID_PRIVATE_KEY=<private-key>
VAPID_SUBJECT=mailto:admin@example.com
```

Behavior:

- Opt-in is strictly button-driven (`Wicket alerts`); permission is never requested on load.
- Subscriptions are stored per user in `push_subscriptions`.
- Only the Redis leader lock holder dispatches wicket alerts, asynchronously after ball broadcast.
- Alerts fire once per wicket (`seq` dedupe in Redis) and at most once per 2 minutes per user because the demo match loops continuously.
- Endpoints returning HTTP `404` or `410` are automatically removed.
- Users can trigger a direct **`Send test`** alert (bypassing the 2-minute wicket cooldown) or **`Unsubscribe`** at any time.

### Platform limits & unverified real-device checks

- **iOS / iPadOS (Safari 16.4+):** Web Push only works after installing via **Share → Add to Home Screen**. Regular Safari tabs do not expose `PushManager`.
- **Android (Chrome, Edge, Firefox):** Requires **HTTPS** in production (`localhost` works locally). Battery optimization, Data Saver, or Do Not Disturb can delay background delivery.
- **Desktop browsers:** Works over HTTPS (or `localhost`). Revoking permission or clearing site data causes `404`/`410`, removing the endpoint server-side.
- **Development mode:** The service worker registers when `NODE_ENV=production` (or `NEXT_PUBLIC_ENABLE_SW=true`) so Next.js dev HMR assets are never cached stale.
- **Other Chromium browsers (Brave, forks, in-app WebViews):** Even when online and `Live`, Brave disables Google Push/FCM by default (`Registration failed - push service error`) and browsers without access to Google's cloud speech servers return `SpeechRecognition` `error: "network"`. Use Google Chrome on Android (or Safari Add-to-Home-Screen on iOS).
- **Real-device verification status (2026-12-27):** Verified working live on the original HTTPS deployment (since moved to **https://krikbuzz-livee.duckdns.org**) on a real mobile phone in **Google Chrome**:
  - Offline PWA scorecard in airplane mode (**PASS** — shows `Offline, last updated HH:MM`, recovers to `Live` when back online; fixed in `79b1376`).
  - Web Push wicket alerts (**PASS** in Chrome).
  - Voice "Ask the match" over HTTPS (**PASS** in Chrome).
    _(Physical iOS Safari Add-to-Home-Screen testing has not been run from this environment.)_

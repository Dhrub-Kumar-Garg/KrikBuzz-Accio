# Krikbuzz Live — Architecture

Krikbuzz Live is a real-time cricket match centre engineered around three invariants:

1. **Sub-second fan-out with zero gaps:** Every delivery receives a strictly monotonic `seq` under a PostgreSQL row lock, is broadcast over Redis pub/sub to every API instance, and is replayed in order on reconnect before switching to live delivery.
2. **Contract integrity:** Request/response payloads, WebSocket frames, and LLM JSON outputs are validated with Zod schemas from `packages/shared`. Every runtime SQL query is parameterised.
3. **Non-blocking, grounded AI:** LLM calls never sit on the live ball path. Commentary is validated against the single delivery's facts; "Ask the match" uses the LLM strictly to classify an intent enum while deterministic scoring computes every number.

---

## 1. Monorepo Layout

| Workspace         | Package            | Responsibilities                                                                                                                                                                                                                         |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | `@krikbuzz/shared` | Contract types, Zod schemas (`contracts.ts`), pure T20 scoring engine (`scoring.ts`).                                                                                                                                                    |
| `apps/api`        | `@krikbuzz/api`    | Express REST API (`createApp()`), `ws` replay hub, Redis event bus & Lua rate limiters, leader-locked simulator, AI workers (commentary, moderation, Ask intent, innings summaries), Web Push (VAPID) worker, SQL migrations & seed.     |
| `apps/web`        | `@krikbuzz/web`    | Next.js 15 App Router standalone client, flat editorial UI (`360px` / `1440px`), single-socket `MatchProvider`, TV sync delay buffer, offline PWA (`sw.js`, `offline.html`, icons), opt-in Web Push, Web Speech API (`en-IN` / `hi-IN`). |
| `scripts/`        | —                  | `load-test-ws.ts` (50-client latency, gap, duplicate, reconnect, and `since=0` replay verifier).                                                                                                                                         |
| `deploy/`         | —                  | NGINX bootstrap/TLS templates, `backup-postgres.sh`, `check-resources.sh`.                                                                                                                                                               |

---

## 2. Production Topology

Live deployment: **https://krikbuzz-livee.duckdns.org** on AWS EC2 `t3.medium` (`ap-south-1`, Ubuntu 24.04 LTS, 2 vCPU, 4 GB RAM, 2 GB swap, 30 GB gp3) via `docker-compose.prod.yml`.

```mermaid
flowchart LR
    Clients["Clients (Web & Mobile PWA)"] -->|"HTTPS :443 / WSS /ws"| Nginx["NGINX 1.27 (TLS 1.2/1.3, HSTS, 3600s WS timeout)"]
    Nginx -->|"/"| Web["web (Next.js 15 standalone + SW)"]
    Nginx -->|"/api & /ws (round-robin + proxy_next_upstream)"| API1["api-1 (Express + ws)"]
    Nginx -->|"/api & /ws (round-robin + proxy_next_upstream)"| API2["api-2 (Express + ws)"]

    API1 <-->|"pub/sub match:{id}, Lua rate limits, leader lock"| Redis["Redis 7 (AOF everysec, noeviction, 192mb)"]
    API2 <-->|"pub/sub match:{id}, Lua rate limits, leader lock"| Redis

    API1 -->|"parameterised SQL (pg pool max 20)"| PG["PostgreSQL 16"]
    API2 -->|"parameterised SQL (pg pool max 20)"| PG
    PG --> Backup["postgres-backup (daily pg_dump -Fc + sha256, 7d retention)"]

    API1 -.->|"leader-only async workers"| Gemini["Gemini API (gemini-3.1-flash-lite)"]
    API2 -.->|"leader-only async workers"| Gemini
    API1 -.->|"leader-only Web Push"| PushSvc["Browser Push Services (FCM / Web Push)"]
    API2 -.->|"leader-only Web Push"| PushSvc
```

- All runtime containers use `restart: unless-stopped`, memory limits, healthchecks, and JSON log rotation (`max-size: 10m`, `max-file: 5`).
- Only TCP `80` (ACME challenge + `301` redirect) and `443` are public; `3000`, `4000`, `5432`, and `6379` stay on the internal Docker bridge network.
- Both `api-1` and `api-2` serve HTTP and WebSockets identically. Only the Redis lock holder runs background workers (simulator, commentary, innings summaries, Web Push).
- Cron jobs handle twice-daily Certbot renewal, daily PostgreSQL custom-format backups (`pg_restore --list` + SHA-256 verification), and hourly disk/memory checks.

---

## 3. Data Model

Tracked by `schema_migrations` (`001_initial_schema.sql`, `002_align_schema.sql`). Reruns are no-ops.

```mermaid
erDiagram
    users ||--o{ predictions : places
    users ||--o{ chat_messages : posts
    users ||--o{ push_subscriptions : registers
    matches ||--o{ balls : records
    matches ||--o{ predictions : accepts
    matches ||--o{ chat_messages : hosts
    matches ||--o{ innings_summaries : summarizes

    users {
        uuid id PK
        text email UK "lowercase CHECK"
        text name
        text password_hash "bcrypt, never returned"
        text role "fan | admin (default fan)"
        timestamptz created_at
    }

    matches {
        text id PK
        text name
        text team_a
        text team_b
        text status "live | innings_break | completed"
        int total_overs
        int current_cycle
        smallint current_innings "1 | 2"
        int current_over
        int last_seq "monotonic, never resets"
        int target "nullable"
        jsonb roster_json
        timestamptz created_at
    }

    balls {
        text match_id PK,FK
        int seq PK "UNIQUE(match_id, seq)"
        int cycle
        smallint innings
        int over
        smallint ball "0..6"
        boolean is_legal
        text batting_team
        text bowling_team
        text batter
        text non_striker
        text bowler
        smallint runs_bat "0..6"
        smallint extras
        text extra_type "wide|noball|bye|legbye|null"
        smallint total_runs
        boolean is_wicket
        text wicket_type "nullable"
        text player_out "nullable"
        text commentary "nullable"
        text commentary_source "ai|template|null"
        int scoreboard_runs
        smallint scoreboard_wickets
        int scoreboard_legal_balls
        text scoreboard_overs
        numeric scoreboard_run_rate
        int scoreboard_target "nullable"
        timestamptz server_ts
        timestamptz created_at
    }

    predictions {
        uuid id PK
        text match_id FK
        uuid user_id FK
        int cycle
        smallint innings
        int over
        text bucket "0-5 | 6-10 | 11+"
        text status "open | scored | void"
        smallint points "0 | 3 | 10 | null"
        text actual_bucket "nullable"
        timestamptz created_at
        timestamptz scored_at "nullable"
    }

    chat_messages {
        uuid id PK
        text match_id FK
        uuid user_id FK
        text text
        timestamptz created_at
    }

    innings_summaries {
        text match_id PK,FK
        int cycle PK
        smallint innings PK
        text summary
        jsonb highlights "3 verified highlights"
        text source "ai | template"
        timestamptz created_at
    }

    push_subscriptions {
        uuid id PK
        uuid user_id FK
        text endpoint UK
        jsonb keys
        timestamptz created_at
    }
```

Key constraints and indexes:

- `balls`: `PRIMARY KEY (match_id, seq)` serves `GET /balls?since=` and WS replay; `idx_balls_match_cycle_innings_over` serves scoring, predictions, summaries, and Ask.
- `predictions`: `UNIQUE (user_id, match_id, cycle, innings, over)` prevents double predictions even under concurrent requests; `idx_predictions_scoring_lookup` speeds over settlement.
- `chat_messages`: `idx_chat_messages_match_created` serves recent `limit=50` loads.

---

## 4. Ball Lifecycle & Leader-Locked Simulator

`SimulatorRunner` ticks every `SIMULATOR_INTERVAL_MS` (`2500ms` default) when `ENABLE_SIMULATOR=true`.

1. **Distributed lock (`RedisLeaderLock`):** Acquired with `SET krikbuzz:sim:lock:demo <token> NX PX <ttl>`, renewed and released via token-checked Lua scripts so a stalled former leader can never delete the new leader's lock.
2. **Single-transaction advance (`advanceOneBall`):**
   - `BEGIN` → `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`
   - Optional failover double-speed guard: skip if the last ball is `< 2s` old.
   - Load current cycle's balls, run pure `computeMatchScorecard()` from `packages/shared`, generate a weighted random legal delivery.
   - Assign `seq = last_seq + 1`, insert into `balls`, update `matches.last_seq` (if the previous cycle completed, increment `current_cycle`; `seq` never resets).
   - If the ball finishes an over (or ends the innings mid-over / all-out / chase achieved), settle all `open` predictions for that over (`10` exact, `3` adjacent, `0` otherwise) and mark remaining open predictions in that innings `void` inside the same transaction.
   - `COMMIT`.
3. **Publish & non-blocking fan-out (after commit):**
   - Stamp `server_ts` just before publishing `type: "ball"` on Redis channel `match:{id}`.
   - If settled, publish `type: "over_scored"`.
   - Enqueue asynchronous leader-only jobs without awaiting them: `CommentaryWorker`, `InningsSummaryWorker` (if innings ended), and `WicketPushWorker` (if wicket fell).

Admin manual simulation (`POST /api/matches/:id/simulate`) reuses the exact same `advanceOneBall` + publish path.

---

## 5. Realtime WebSocket Protocol & Client Architecture

### 5.1 Server state machine (`apps/api/src/realtime/wsHub.ts`)

Each `/ws?matchId=<id>&since=<seq>` connection owns a state machine (`REPLAYING` → `LIVE` → `CLOSED`) and a serialised `sendChain` promise so database backfills can never be overtaken by live pub/sub events.

```mermaid
stateDiagram-v2
    [*] --> REPLAYING: Connect /ws?matchId=&since=
    REPLAYING --> REPLAYING: Buffer live pub/sub events
    REPLAYING --> REPLAYING: Batch SELECT seq > lastSentSeq (200/batch, drain > 128 KB)
    REPLAYING --> LIVE: Drain buffer sorted by seq (dedupe <= lastSentSeq, backfill gaps)
    LIVE --> LIVE: Forward contiguous seq == lastSentSeq + 1
    LIVE --> REPLAYING: Gap guard (seq > lastSentSeq + 1 -> hold & backfill from Postgres)
    LIVE --> CLOSED: Slow client (> 256 KB buffered) or missed 25s ping/pong
    REPLAYING --> CLOSED: Socket close/error
```

### 5.2 Reconnect replay sequence

```mermaid
sequenceDiagram
    participant C as Client (MatchProvider)
    participant N as NGINX
    participant A as API Instance (wsHub)
    participant R as Redis Pub/Sub
    participant P as PostgreSQL

    C->>N: GET /api/matches/demo
    N->>A: Proxy snapshot request
    A->>P: Read match + current cycle balls
    A-->>C: Snapshot (latestSeq = 140)

    C->>N: WSS /ws?matchId=demo&since=140
    N->>A: Upgrade (3600s timeout, buffering off)
    A->>R: SUBSCRIBE match:demo (buffer live frames first)
    A->>P: SELECT balls WHERE match_id='demo' AND seq > 140 ORDER BY seq ASC
    P-->>A: Missed balls [141, 142]
    A-->>C: Send 141, 142 (respecting socket drain)
    Note over A,R: Buffered frame 142 skipped (already sent), frame 143 sent next
    A-->>C: Send live ball 143 (state = LIVE)
```

### 5.3 Client state (`apps/web/src/providers/MatchProvider.tsx`)

- One `MatchConnection` WebSocket lives above all desktop (`70/30`) and mobile (`360px` all-tabs) panels; switching tabs never disconnects the socket.
- Handles `ball` dedupe by `seq`, asynchronous `commentary` patching (including a pending buffer when commentary arrives ahead of its ball), cycle rollover resets + snapshot refresh, `over_scored`, `chat`, and `summary`/`innings_summary`.
- Reconnects with exponential backoff + jitter capped at `15s` across `connecting` / `live` / `reconnecting` / `offline`.
- **TV sync delay (`Live` / `10s` / `20s` / `30s`):** Buffers timestamped `MatchState` snapshots so scoreboard, commentary, summaries, and chat delay together while disabling predictions with explanation and keeping diagnostics real-time.
- **While you were away:** Captures replayed deliveries in a `2.5s` window post-reconnect and summarises missed runs, wickets, and boundaries with a jump-to-ball button.

---

## 6. Auth, Rate Limits, Predictions & Chat Moderation

- **Auth & RBAC:** `bcrypt` password hashing (min 8 chars on signup, min 12 chars for `ADMIN_PASSWORD` in production), lowercase unique email, role hard-coded to `'fan'` on signup (payload role ignored), `24h` HS256 JWT, `requireAuth` (`401`) and `requireRole` (`403`). `app.set('trust proxy', 1)` ensures `req.ip` reflects the client behind NGINX.
- **Atomic Redis rate limiting:** Lua scripts guarantee check-and-increment atomicity across `api-1` and `api-2`, returning `429` + `Retry-After`:
  - Login: `10 / min` per IP + email.
  - Chat: `5 / 10s` per user.
  - Ask: `10 / min` per user.
  - Push test: `5 / min` per user.
- **Predictions race safety:** Submission runs under the **same `FOR UPDATE` match row lock** as `advanceOneBall`, rejecting any over that already has a delivery (including a wide). Over settlement runs inside the transaction of the over's finishing delivery and only touches rows with `status = 'open'`.
- **Two-stage chat moderation:**
  - _Stage 1 (deterministic):_ lowercases, strips zero-width characters, maps leetspeak, collapses repeated letters, matches English, Hindi, and Hinglish blocklists using Unicode word boundaries (so harmless words like `"class"` pass).
  - _Stage 2 (LLM classifier):_ `1.5s` timeout returning Zod-validated `{ flagged, reason }`, treating fan text strictly as data. Abuse returns `422` (neither stored nor broadcast); LLM timeout/failure falls back to Stage 1 and logs it.

---

## 7. Grounded AI Pipelines

```mermaid
flowchart TD
    Ball["Committed Ball"] -->|"after WS broadcast"| CQ["CommentaryWorker (bounded queue=20, concurrency=2)"]
    CQ -->|"JSON facts only"| LLM1["Gemini / Groq Adapter (AbortController, 429 Retry-After)"]
    LLM1 --> Val["validateCommentaryLine() (<=160 chars, no unsupported nums/names/claims)"]
    Val -->|"pass"| SaveAI["UPDATE balls SET commentary_source='ai'"]
    Val -->|"reject / timeout / 429 / full"| Tpl["Template Fallback ('template')"]
    SaveAI --> PubC["Publish type='commentary'"]
    Tpl --> PubC

    Q["User Question (/ask)"] --> Intent["classifyAskIntent() (LLM returns intent enum only)"]
    Intent -->|"Zod fail / timeout"| KW["Keyword Fallback Classifier"]
    Intent --> Score["computeMatchScorecard() / SQL on current cycle"]
    KW --> Score
    Score --> Render["Deterministic TS Template + <=25 evidence seqs"]
```

- **Commentary sweeper:** Runs periodically on the leader to backfill any recent delivery still missing commentary.
- **Innings summaries:** Computed in SQL (`top scorer`, `best bowling`, `biggest over`), optionally phrased by the LLM with number/name validation and template fallback, stored once per `(match_id, cycle, innings)`.
- **Known validator limits:** See [README.md](README.md#real-limits-of-the-validator) for exact edge cases (swapped attribution on combined balls, unlisted idioms, lowercase unknown names, sentence-start proper nouns, qualitative cricket claims, and Ask intent misrouting).

---

## 8. Offline PWA & Web Push (VAPID)

- **Service Worker (`apps/web/public/sw.js`):**
  - Navigation (`/`): network-first, updating cached shell so deployments roll out on reload; falls back to cached `/` or `/offline.html`.
  - Public match snapshot (`GET /api/matches/:id` without `Authorization`): network-first with `X-Krikbuzz-Offline-Cache: 1` header on fallback. `api.ts` intercepts that header so cached data is **never** displayed as live.
  - Strict exclusions: never caches `/api/auth/*`, `Authorization`-bearing requests, mutations, `/api/health`, `/api/stats`, or `/ws`.
  - **Airplane-mode resilience:** `MatchConnection` keeps `connectionState = 'offline'` (`Offline, last updated HH:MM`) on offline cache hits, whenever cached data is displayed, and after 2 failed reconnect attempts even when mobile browsers leave `navigator.onLine === true`, while quietly retrying in the background to auto-recover to `Live`.
- **Web Push (`apps/api/src/push/`):**
  - Opt-in strictly by button click (`Wicket alerts`). Subscriptions persist in `push_subscriptions` per user.
  - Leader-only async `WicketPushWorker` enforces Redis `SET NX EX` per-wicket dedupe and a `120s` per-user cooldown (demo loops continuously). Endpoints returning `404`/`410` are deleted automatically.

---

## 9. Scaling & Verified Performance

- **Measured production results:** See [docs/LOAD_TEST_RESULTS.md](docs/LOAD_TEST_RESULTS.md) — 50-client public URL steady-state test passed at **`28.5 / 58.5 / 239.5 / 277.5 ms`** (`min/p50/p95/max`, `0` gaps/dupes/mismatches), and restarting the active leader (`api2`) mid-test recovered all 50 clients in **`8005ms`** with **`0` gaps/dupes/mismatches** and **`102.5ms`** max live latency.
- **Table growth & 100k-fan evolution:** See [docs/SCALING_AND_RETENTION.md](docs/SCALING_AND_RETENTION.md) for monthly/cycle partitioning, S3 cold archive preserving `matches.last_seq`, pre-serialised frame fan-out, Redis snapshot caching, PgBouncer + read replicas, and tiered LLM quotas.
- **Operations & runbook:** See [DEPLOY.md](DEPLOY.md).

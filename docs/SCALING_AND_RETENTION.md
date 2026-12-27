# Table Growth, Retention, and Scaling Plan

This plan keeps every `BRIEF.md` contract route and invariant intact as data and fan traffic grow:

- `GET /api/matches/:id/balls?since=<seq>` returns `{ "balls": [...] }` strictly after `seq` in ascending order without gaps.
- `/ws?matchId=<id>&since=<seq>` replays missed deliveries in order before switching to `LIVE`.
- `matches.last_seq` is strictly monotonic and never resets across demo cycles.

## 1. Projected Row Growth

Assuming the always-live `demo` match runs continuously at 1 delivery every `2.5s`:

| Table                | Write cadence                       | Rows / day | Rows / year | Approximate size / year |
| -------------------- | ----------------------------------- | ---------- | ----------- | ----------------------- |
| `balls`              | 1 every 2.5s (~24/min)              | ~34,560    | ~12.6M      | ~8–12 GB (with indexes) |
| `predictions`        | 1/user/over (~100 fans × ~5,760 ov) | ~576,000   | ~210M       | ~40–60 GB (if unpruned) |
| `chat_messages`      | Fan dependent (capped 5/10s/user)   | ~10k–1M    | ~3.6M–360M  | ~1–80 GB                |
| `innings_summaries`  | 1 per innings (~5 overs ≈ 25 balls) | ~1,380     | ~500k       | ~300 MB                 |
| `push_subscriptions` | Opt-in devices only                 | Bounded    | Bounded     | < 100 MB                |

`balls` and `predictions` dominate storage growth.

## 2. Phase 1 — Current Scale (0 to ~1M rows)

- Primary lookup indexes already in place:
  - `UNIQUE (match_id, seq)` on `balls` (serves `GET /balls?since=` and WS replay via index-only/range scan).
  - `(match_id, cycle, innings, over)` on `balls` (serves scoring, predictions, summaries, and Ask).
  - `UNIQUE (user_id, match_id, cycle, innings, over)` on `predictions`.
- Daily compressed `pg_dump -Fc` backups via `postgres-backup` with 7-day retention and SHA-256 checksums (`deploy/scripts/backup-postgres.sh`).
- Docker JSON log rotation (`max-size: 10m`, `max-file: 5`) caps container logs at `50 MB` per service.

## 3. Phase 2 — Partitioning & Cold Archive (1M to 50M+ rows)

### Keeping the contract intact

1. **Range-partition `balls` by `created_at` (monthly) or `cycle` (e.g., 500 cycles/partition)** while keeping the logical `balls` table name and `UNIQUE (match_id, seq)` constraint (note: PostgreSQL requires the partition key inside unique constraints, so enforce global `seq` uniqueness via `matches.last_seq` inside `SELECT ... FOR UPDATE` and add `(match_id, cycle, seq)` as the partitioned unique key).
2. **Keep hot data online in Postgres:** Always retain the current cycle plus the most recent `N` cycles (e.g., 30 days) on SSD so live scoring, `Ask the match`, `innings_summaries`, and normal reconnects (`since=<recentSeq>`) execute in single-digit milliseconds.
3. **Archive cold partitions without deleting `matches.last_seq`:**
   - Run `ALTER TABLE balls DETACH PARTITION balls_archive_YYYY_MM CONCURRENTLY;` during low load.
   - Export detached partition to object storage (S3) as compressed Parquet or `COPY ... TO PROGRAM 'gzip'`, verify checksum, then drop the local partition.
   - **What happens to `GET /api/matches/:id/balls?since=0`?**
     - Current-cycle and hot-window deliveries stay directly in Postgres and return verbatim with zero truncation.
     - For older matches whose cold partitions were archived to S3, stream archived chunks before the hot Postgres rows (or expose `archive` restore fallback) so contract semantics (`every ball after seq` in ascending `seq` order) stay valid without growing primary SSD indefinitely.
4. **Apply the same lifecycle to `predictions` and `chat_messages`:**
   - Roll up finalized per-user totals from old cycles into a compact `match_user_stats` aggregate table before archiving raw `predictions` rows older than 30 days, keeping `GET /api/matches/:id/leaderboard` exact and tiny.
   - Partition `chat_messages` monthly and keep the latest 30 days online (recent chat reads only ask for `limit=50`).

## 4. Phase 3 — What Breaks First at 100,000 Concurrent Fans

1. **WebSocket fan-out on 2 Node processes:** At ~50k sockets per Node instance, OS file descriptors (`ulimit -n`), kernel TCP buffers, and V8 heap (JSON serialization per socket) saturate first. **Fix:** Serialize each ball JSON string **once** per event, scale horizontally to 10–20 stateless WS gateway nodes behind L4/L7 LB with Redis Cluster pub/sub (or NATS/Kafka fan-out).
2. **Snapshot read storm (`GET /api/matches/:id`):** 100k fans refreshing or connecting simultaneously hits Postgres directly. **Fix:** Cache the public match snapshot in Redis keyed by `snapshot:{matchId}:{lastSeq}` with short TTL (updated on every ball publish) and put a CDN in front of read-only REST endpoints.
3. **Postgres connection count & write lock contention:** `SELECT ... FOR UPDATE` on `matches` is fine for `demo` (1 write / 2.5s), while 100k reads must never touch the primary. **Fix:** PgBouncer transaction pooling + read replicas for replay queries (`GET /balls?since=`).
4. **Redis single-thread pub/sub ceiling:** Fanning out to dozens of WS gateway nodes still handles ~24 msgs/min effortlessly; CPU saturates only when thousands of chat messages/sec collide with pub/sub. **Fix:** Shard chat channels per match room (`match:{id}:chat`) separately from authoritative ball frames (`match:{id}:ball`).

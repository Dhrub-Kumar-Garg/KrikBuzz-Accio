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

## 3. Public URL Production Verification (Pending Deployment)

Not yet executed from this workspace because Docker is not installed locally and no EC2 host, SSH key, or public domain URL has been provisioned here.

Once deployed via [DEPLOY.md](../DEPLOY.md), run from an external machine and append the output here:

```bash
# Steady-state 50-client 60s test
npx tsx scripts/load-test-ws.ts --url "wss://<your-domain>/ws?matchId=demo" --clients 50 --duration 60

# Full-stack health, resource check, and backup verification on EC2
docker compose -f docker-compose.prod.yml ps
./deploy/scripts/check-resources.sh
docker compose -f docker-compose.prod.yml --profile backup run --rm postgres-backup
```

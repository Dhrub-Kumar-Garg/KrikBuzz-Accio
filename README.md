# Krikbuzz Live

Real-time cricket match centre built with npm workspaces:

- `apps/web` — Next.js App Router (TypeScript), editorial flat UI, PWA offline scorecard, single-socket `MatchProvider`, Web Push opt-in.
- `apps/api` — Express + `ws` API and WebSocket hub, Redis pub/sub fan-out, leader-locked simulator, AI commentary/moderation/intent classifier, SQL innings summaries, Web Push (VAPID) wicket alerts.
- `packages/shared` — Shared contracts, Zod schemas, and pure T20 scoring engine.

## Quick start

```bash
npm install
cp .env.example .env.local
# Set DATABASE_URL, REDIS_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run db:migrate
npm run db:seed
npm run dev
```

## Verification commands

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npx tsx scripts/load-test-ws.ts --url ws://127.0.0.1:4000/ws?matchId=demo --clients 50 --duration 60
```

See [DEPLOY.md](DEPLOY.md) for production Docker Compose, two-instance API failover, NGINX reverse proxy, and TLS setup.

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

### Platform limits

- **iOS / iPadOS (Safari 16.4+):** Web Push only works after the user installs the app via **Share → Add to Home Screen**. Regular Safari browser tabs do not expose `PushManager` for web push, and notifications require granting permission inside the installed app.
- **Android (Chrome, Edge, Firefox):** Requires **HTTPS** in production (`localhost` works for local testing). Battery optimization, Data Saver, or Do Not Disturb can delay background delivery when the app is closed.
- **Desktop browsers:** Works over HTTPS (or `localhost`). Users who clear site data or revoke OS/browser notification permissions will cause the push service to return `404`/`410`, at which point the server removes the stored endpoint.
- **Development mode:** The service worker registers when `NODE_ENV=production` (or `NEXT_PUBLIC_ENABLE_SW=true`) so Next.js dev HMR assets are never cached stale.

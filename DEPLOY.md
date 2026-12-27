# Krikbuzz Live — Production Deployment Guide

Single-host Docker Compose production stack (`docker-compose.prod.yml`):

- **`postgres`** (`postgres:16-alpine`): primary PostgreSQL database with persistent volume, `restart: unless-stopped`, memory limit (`768m`), healthcheck, and JSON log rotation (`10m × 5`).
- **`postgres-backup`** (`postgres:16-alpine`, `backup` profile): runs `deploy/scripts/backup-postgres.sh` (`pg_dump -Fc`, `pg_restore --list` verification, SHA-256 checksum, 7-day retention pruning) into the `postgres_backups` volume.
- **`redis`** (`redis:7-alpine`): AOF persistence (`appendonly yes`, `appendfsync everysec`), `maxmemory 192mb`, `maxmemory-policy noeviction` (prevents losing leader locks or rate-limit counters), password auth, healthcheck, log rotation.
- **`api1` & `api2`** (`apps/api/Dockerfile`): two Node 22 Express API + production `/ws` match replay hub instances (`INSTANCE_ID=api-1`, `api-2`), sharing Postgres and Redis for pub/sub, rate limits, and leader lock (only the lock holder runs simulator, commentary, innings summary, and Web Push workers). `mem_limit: 512m`, log rotation.
- **`web`** (`apps/web/Dockerfile`): Next.js 15 standalone server with PWA manifest, icons, and service worker. `mem_limit: 512m`, log rotation.
- **`nginx`** (`nginx:1.27-alpine`): TLS termination, HTTP → HTTPS `301` redirect, upstream load balancing across `api1:4000` and `api2:4000` with `proxy_next_upstream` failover, `/api`, `/ws` (upgrade headers, `3600s` timeouts, buffering disabled), and `/`. `mem_limit: 128m`, log rotation.
- **`certbot`** (`certbot/certbot:v3.1.0`, `certbot` profile): Let's Encrypt certificate issuance and renewal via webroot challenge.

> **Security:** Never commit `.env` or `.env.prod`. Rotate any credentials previously pasted into chat (Upstash Redis password, admin password) before exposing the stack publicly.

See [docs/SCALING_AND_RETENTION.md](docs/SCALING_AND_RETENTION.md) for the table-growth and partitioning plan that keeps all `BRIEF.md` contracts intact.

---

## 1. Provision EC2 & DNS

1. Launch an **Ubuntu 24.04 LTS** instance (`t3.small` minimum; `t3.medium` recommended for the full stack including local Postgres + Redis + 2 APIs + Next.js build).
2. Attach an **Elastic IP**.
3. Security Group inbound rules:
   - TCP `22` — your IP only (SSH)
   - TCP `80` — `0.0.0.0/0`, `::/0` (HTTP redirect + Let's Encrypt)
   - TCP `443` — `0.0.0.0/0`, `::/0` (HTTPS + WSS)
   - Do **not** expose `3000`, `4000`, `5432`, or `6379`.
4. Point DNS `A` record (`live.example.com`) to the Elastic IP and verify with `dig +short live.example.com`.

---

## 2. Install Docker & Swap on EC2

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

---

## 3. Configure `.env` and `.env.prod`

```bash
sudo mkdir -p /opt/krikbuzz
sudo chown "$USER:$USER" /opt/krikbuzz
git clone https://github.com/Dhrub-Kumar-Garg/KrikBuzz-Accio.git /opt/krikbuzz
cd /opt/krikbuzz

export DOMAIN="live.example.com"
export CERTBOT_EMAIL="you@example.com"
export PG_PASS="$(openssl rand -hex 24)"
export REDIS_PASS="$(openssl rand -hex 24)"

cat > /opt/krikbuzz/.env <<EOF
DOMAIN=${DOMAIN}
POSTGRES_USER=krikbuzz
POSTGRES_PASSWORD=${PG_PASS}
POSTGRES_DB=krikbuzz
BACKUP_RETENTION_DAYS=7
REDIS_PASSWORD=${REDIS_PASS}
EOF
chmod 600 /opt/krikbuzz/.env

cat > /opt/krikbuzz/.env.prod <<EOF
NODE_ENV=production
PORT=4000
HOST=0.0.0.0
CORS_ORIGIN=https://${DOMAIN}
BODY_LIMIT=100kb
HEALTH_CHECK_TIMEOUT_MS=2000

DATABASE_URL=postgresql://krikbuzz:${PG_PASS}@postgres:5432/krikbuzz
DATABASE_URL_UNPOOLED=postgresql://krikbuzz:${PG_PASS}@postgres:5432/krikbuzz
REDIS_URL=redis://:${REDIS_PASS}@redis:6379

JWT_SECRET=$(openssl rand -hex 32)
JWT_EXPIRES_IN=24h

ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=REPLACE_WITH_12_PLUS_CHAR_PASSWORD
ADMIN_NAME=Match Admin

ENABLE_SIMULATOR=true
SIMULATOR_INTERVAL_MS=2500
DEMO_MATCH_ID=demo
DEMO_OVERS_PER_INNINGS=5

CHAT_RATE_LIMIT_MAX=5
CHAT_RATE_LIMIT_WINDOW_SECONDS=10

LLM_PROVIDER=gemini
LLM_API_KEY=REPLACE_WITH_REAL_KEY
LLM_MODEL=gemini-3.1-flash-lite
LLM_TIMEOUT_MS=10000

# Optional Web Push (generate via: npx web-push generate-vapid-keys)
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:${CERTBOT_EMAIL}
EOF
chmod 600 /opt/krikbuzz/.env.prod
```

_(Note: if you prefer keeping cloud Neon + Upstash instead of local Postgres/Redis containers, point `DATABASE_URL`/`REDIS_URL` in `.env.prod` to those endpoints.)_

---

## 4. Build, Migrate, Seed, and Start

```bash
cd /opt/krikbuzz
chmod +x deploy/scripts/backup-postgres.sh deploy/scripts/check-resources.sh

docker compose -f docker-compose.prod.yml up -d --build postgres redis api1 api2 web

docker compose -f docker-compose.prod.yml exec api1 node apps/api/dist/scripts/migrate.js
docker compose -f docker-compose.prod.yml exec api1 node apps/api/dist/scripts/seed.js

docker compose -f docker-compose.prod.yml ps
```

---

## 5. Issue Let's Encrypt SSL Certificate

```bash
cd /opt/krikbuzz

NGINX_TEMPLATES_DIR=./deploy/nginx/bootstrap \
  docker compose -f docker-compose.prod.yml up -d --force-recreate nginx

docker compose -f docker-compose.prod.yml --profile certbot run --rm certbot certonly \
  --webroot \
  --webroot-path /var/www/certbot \
  --email "${CERTBOT_EMAIL}" \
  --agree-tos \
  --no-eff-email \
  -d "${DOMAIN}"

docker compose -f docker-compose.prod.yml up -d --force-recreate nginx
docker compose -f docker-compose.prod.yml exec nginx nginx -t
```

---

## 6. Backups, Resource Checks, and Cron

Run an immediate backup and verify archive integrity:

```bash
cd /opt/krikbuzz
docker compose -f docker-compose.prod.yml --profile backup run --rm postgres-backup
```

Restore drill (into a temporary database so production stays untouched):

```bash
LATEST="$(docker compose -f docker-compose.prod.yml exec -T postgres sh -c 'ls -1t /backups/krikbuzz-*.dump | head -n 1' 2>/dev/null || true)"
# Or run via the backup container sharing postgres_backups volume:
docker compose -f docker-compose.prod.yml --profile backup run --rm --entrypoint sh postgres-backup -c \
  'LATEST=$(ls -1t /backups/krikbuzz-*.dump | head -n 1); sha256sum -c "${LATEST}.sha256" && pg_restore --list "$LATEST" | head -n 20'
```

Run the host/container disk and memory check:

```bash
./deploy/scripts/check-resources.sh
```

Add automated cron jobs (`crontab -e`):

```cron
# Renew TLS cert twice daily
17 3,15 * * * cd /opt/krikbuzz && docker compose -f docker-compose.prod.yml --profile certbot run --rm certbot renew --quiet && docker compose -f docker-compose.prod.yml exec -T nginx nginx -s reload

# Daily PostgreSQL custom-format backup with 7-day retention
30 2 * * * cd /opt/krikbuzz && docker compose -f docker-compose.prod.yml --profile backup run --rm postgres-backup >> /var/log/krikbuzz-backup.log 2>&1

# Hourly disk and memory check
5 * * * * /opt/krikbuzz/deploy/scripts/check-resources.sh >> /var/log/krikbuzz-resources.log 2>&1
```

---

## 7. Public URL Verification (50-Client Load Test + Mid-Test Restart)

From an external machine:

```bash
# 1. HTTP -> HTTPS redirect and health check
curl -sS -i "http://${DOMAIN}/api/health"
curl -sS -i "https://${DOMAIN}/api/health"
curl -sS "https://${DOMAIN}/api/stats"

# 2. Steady-state 50-client 60s load test + reconnect + since=0 replay
npx tsx scripts/load-test-ws.ts --url "wss://${DOMAIN}/ws?matchId=demo" --clients 50 --duration 60

# 3. 50-client test while restarting api1 mid-flight (reconnects dropped sockets with since=<lastSeq>)
npx tsx scripts/load-test-ws.ts --url "wss://${DOMAIN}/ws?matchId=demo" --clients 50 --duration 60
# (In a second terminal on EC2 at ~20s:)
docker compose -f docker-compose.prod.yml restart api1
```

For automated failover proof (reconnecting any dropped socket with `since=<lastSeq>` while measuring failover gap and zero missing/duplicate deliveries across all 50 clients), see `docs/LOAD_TEST_RESULTS.md`.

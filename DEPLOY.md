# Krikbuzz Live — Production EC2 Deployment Guide

Single EC2 instance deployment running:

- **`api1` & `api2`** (`apps/api/Dockerfile`): two Node 22 Express API + `/ws` hub instances (`INSTANCE_ID=api-1` and `INSTANCE_ID=api-2`), sharing cloud Neon PostgreSQL and Upstash Redis (`rediss://`) for pub/sub, rate limits, and leader lock (only the lock holder runs the simulator, commentary, and innings summary workers).
- **`web`** (`apps/web/Dockerfile`): Next.js 15 standalone server.
- **`nginx`** (`nginx:1.27-alpine`): TLS termination, HTTP → HTTPS `301` redirect, load balancing across `api1:4000` and `api2:4000` with `proxy_next_upstream` failover, `/api`, `/ws` (WebSocket upgrade headers, `3600s` read/send timeouts, buffering disabled), and `/` routing.
- **`certbot`** (`certbot/certbot:v3.1.0`): Let's Encrypt certificate issuance and renewal via webroot challenge.

> **Security:** Never commit `.env.prod` or real secrets to Git. Rotate any credentials previously pasted into chat (Upstash Redis password, admin password) before deploying.

---

## 1. Provision EC2 & DNS

1. Launch an **Ubuntu 24.04 LTS** EC2 instance (`t3.small` recommended; `t3.micro` works if you add 2 GB swap below).
2. Attach an **Elastic IP** to the instance.
3. Configure **Security Group** inbound rules:
   - TCP `22` — your IP only (SSH)
   - TCP `80` — `0.0.0.0/0` and `::/0` (HTTP redirect + Let's Encrypt validation)
   - TCP `443` — `0.0.0.0/0` and `::/0` (HTTPS + WSS)
   - Do **not** expose ports `3000` or `4000`.
4. Create a DNS **`A` record** pointing your domain (e.g. `live.example.com`) to the Elastic IP. Confirm propagation before running Certbot:
   ```bash
   dig +short live.example.com
   ```

---

## 2. Install Docker & Swap on EC2

SSH into the instance and run:

```bash
# Optional on t3.micro (prevents OOM during next build)
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Install Docker Engine + Compose plugin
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

Log out and back in so the `docker` group takes effect, then verify:

```bash
docker --version
docker compose version
```

---

## 3. Clone Repository & Configure `.env.prod`

```bash
sudo mkdir -p /opt/krikbuzz
sudo chown "$USER:$USER" /opt/krikbuzz
git clone https://github.com/Dhrub-Kumar-Garg/KrikBuzz-Accio.git /opt/krikbuzz
cd /opt/krikbuzz
```

Export your domain and email once in your shell session (replace with your real values):

```bash
export DOMAIN="live.example.com"
export CERTBOT_EMAIL="you@example.com"
```

Create `/opt/krikbuzz/.env.prod` (mode `600`). Because `apps/api/src/env.ts` fails fast in `NODE_ENV=production` when any required variable is missing, populate every field below:

```bash
cat > /opt/krikbuzz/.env.prod <<EOF
NODE_ENV=production
PORT=4000
HOST=0.0.0.0
CORS_ORIGIN=https://${DOMAIN}
BODY_LIMIT=100kb
HEALTH_CHECK_TIMEOUT_MS=2000

DATABASE_URL=postgresql://USER:PASSWORD@HOST/DB?sslmode=verify-full
DATABASE_URL_UNPOOLED=postgresql://USER:PASSWORD@HOST/DB?sslmode=verify-full
REDIS_URL=rediss://default:PASSWORD@HOST:6379

JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" 2>/dev/null || openssl rand -hex 32)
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

# Required by production env validation (use a real provider key)
LLM_PROVIDER=gemini
LLM_API_KEY=REPLACE_WITH_REAL_KEY
LLM_MODEL=gemini-2.0-flash
LLM_TIMEOUT_MS=10000
EOF
chmod 600 /opt/krikbuzz/.env.prod
```

Edit `/opt/krikbuzz/.env.prod` with `nano /opt/krikbuzz/.env.prod` and replace every placeholder (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `REDIS_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `LLM_*`).

Also write `DOMAIN` to `/opt/krikbuzz/.env` so Docker Compose substitutes `${DOMAIN}` on every command automatically:

```bash
echo "DOMAIN=${DOMAIN}" > /opt/krikbuzz/.env
```

---

## 4. Build App Containers, Migrate, and Seed

```bash
cd /opt/krikbuzz

# Build and start api1, api2 + web (wait until healthy)
docker compose -f docker-compose.prod.yml build api1 api2 web
docker compose -f docker-compose.prod.yml up -d api1 api2 web

# Run database migrations and seed demo match + admin account
docker compose -f docker-compose.prod.yml exec api1 node apps/api/dist/scripts/migrate.js
docker compose -f docker-compose.prod.yml exec api1 node apps/api/dist/scripts/seed.js
```

Confirm both containers report `healthy`:

```bash
docker compose -f docker-compose.prod.yml ps
```

---

## 5. Issue Let's Encrypt SSL Certificate (First Time)

NGINX cannot load `/etc/letsencrypt/live/${DOMAIN}/fullchain.pem` until Certbot creates it, so start NGINX once with the HTTP-only bootstrap config:

```bash
cd /opt/krikbuzz

# 1. Start NGINX on port 80 with the ACME challenge template
NGINX_TEMPLATES_DIR=./deploy/nginx/bootstrap \
  docker compose -f docker-compose.prod.yml up -d --force-recreate nginx

# 2. Request the certificate via webroot validation
docker compose -f docker-compose.prod.yml --profile certbot run --rm certbot certonly \
  --webroot \
  --webroot-path /var/www/certbot \
  --email "${CERTBOT_EMAIL}" \
  --agree-tos \
  --no-eff-email \
  -d "${DOMAIN}"

# 3. Switch NGINX to the production HTTPS template (HTTP -> HTTPS redirect, /api, /ws, /)
docker compose -f docker-compose.prod.yml up -d --force-recreate nginx

# 4. Validate NGINX configuration
docker compose -f docker-compose.prod.yml exec nginx nginx -t
```

### Automatic Certificate Renewal (cron)

Add a twice-daily renewal job:

```bash
crontab -e
```

Add this line (replacing `/opt/krikbuzz` if cloned elsewhere):

```cron
17 3,15 * * * cd /opt/krikbuzz && docker compose -f docker-compose.prod.yml --profile certbot run --rm certbot renew --quiet && docker compose -f docker-compose.prod.yml exec -T nginx nginx -s reload
```

---

## 6. External Verification (Run From Your Laptop, Not EC2)

Replace `live.example.com` with your real domain:

```bash
# 1. HTTP -> HTTPS redirect (expect HTTP/1.1 301 and Location: https://live.example.com/api/health)
curl -sS -i http://live.example.com/api/health

# 2. HTTPS API health check (expect HTTP/2 200 and {"status":"ok"})
curl -sS -i https://live.example.com/api/health

# 3. Web frontend route (expect HTTP/2 200 and "Backend status: API healthy")
curl -sS -I https://live.example.com/

# 4. WSS echo test (type a message and confirm it echoes back verbatim)
npx --yes wscat -c wss://live.example.com/ws
```

Non-interactive WSS echo verification using Node 22:

```bash
node -e "
const ws = new WebSocket('wss://live.example.com/ws');
ws.addEventListener('open', () => ws.send('hello-krikbuzz'));
ws.addEventListener('message', (e) => { console.log('ECHO:', e.data); ws.close(); });
ws.addEventListener('error', (e) => { console.error(e); process.exit(1); });
"
```

---

## 7. Updating & Operations

```bash
cd /opt/krikbuzz
git pull origin main
docker compose -f docker-compose.prod.yml up -d --build api1 api2 web
docker compose -f docker-compose.prod.yml exec api1 node apps/api/dist/scripts/migrate.js
docker compose -f docker-compose.prod.yml logs -f --tail=100 api1 api2 web nginx
```

Note: `/ws` currently serves the temporary echo handler in `apps/api/src/ws.ts` for deployment smoke testing; Milestone M3 replaces it with the match fan-out and replay hub.

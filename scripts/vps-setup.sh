#!/usr/bin/env bash
# Provisions and (re)deploys the backend on an Ubuntu VPS. Run as root ON THE
# SERVER from the app directory. Safe to run again: the first run installs
# everything; later runs just rebuild, migrate and restart.
#
# Normally invoked by scripts/deploy-vps.sh from your machine. Required env:
#   API_DOMAIN     e.g. api.example.com   (DNS A record must point at this VPS)
#   FRONTEND_URL   e.g. https://example.com  (comma-separate several origins)
#   ADMIN_EMAIL    super admin login + Let's Encrypt contact
#
# Installs: Node.js 20, PostgreSQL, nginx, PM2, certbot, ufw.
set -euo pipefail

: "${API_DOMAIN:?set API_DOMAIN}"
: "${FRONTEND_URL:?set FRONTEND_URL}"
: "${ADMIN_EMAIL:?set ADMIN_EMAIL}"

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="caliphate"
APP_NAME="caliphate-api"
DB_NAME="caliphate"
DB_USER="caliphate"
PORT=3001
CREDS_FILE="/root/caliphate-credentials.txt"

log() { printf '\n\033[1;32m→ %s\033[0m\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Run as root"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

# ── System packages ──────────────────────────────────────────────────
log "Installing system packages"
apt-get update -y
apt-get install -y curl ca-certificates gnupg nginx postgresql postgresql-contrib \
  certbot python3-certbot-nginx ufw rsync openssl

NODE_MAJOR=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || echo 0)
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  log "Installing Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
command -v pm2 >/dev/null || { log "Installing PM2"; npm install -g pm2; }

# ── App user and folders ─────────────────────────────────────────────
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash "$APP_USER"
mkdir -p "$APP_DIR/uploads" "$APP_DIR/tmp-uploads"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
as_app() { sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && $*"; }

# ── PostgreSQL ───────────────────────────────────────────────────────
systemctl enable --now postgresql
FIRST_RUN=0
if [ ! -f "$APP_DIR/.env" ]; then
  FIRST_RUN=1
  log "First run: creating database and .env"
  DB_PASS=$(openssl rand -hex 24)
  sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';
  ELSE
    ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASS';
  END IF;
END \$\$;
SQL
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
    || sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"

  ADMIN_PASS=$(openssl rand -base64 18 | tr -d '/+=' )Aa1!
  cat > "$APP_DIR/.env" <<ENV
NODE_ENV=production
PORT=$PORT
TRUST_PROXY=1
DATABASE_URL=postgresql://$DB_USER:$DB_PASS@localhost:5432/$DB_NAME?schema=public
JWT_SECRET=$(openssl rand -hex 48)
FRONTEND_URL=$FRONTEND_URL
API_URL=https://$API_DOMAIN
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_EMAIL=$ADMIN_EMAIL
SEED_ADMIN_EMAIL=$ADMIN_EMAIL
SEED_ADMIN_PASSWORD=$ADMIN_PASS
ENV
  chmod 600 "$APP_DIR/.env"
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  umask 077
  printf 'Super admin: %s\nPassword:    %s\nDB password: %s\n' "$ADMIN_EMAIL" "$ADMIN_PASS" "$DB_PASS" > "$CREDS_FILE"
else
  # Keep secrets; just make sure the URLs match what was passed in
  sed -i "s|^FRONTEND_URL=.*|FRONTEND_URL=$FRONTEND_URL|; s|^API_URL=.*|API_URL=https://$API_DOMAIN|" "$APP_DIR/.env"
fi

# ── Build ────────────────────────────────────────────────────────────
log "Installing dependencies and building"
as_app "npm ci --no-audit --no-fund"
as_app "npm run build"

if grep -q '^VAPID_PUBLIC_KEY=$' "$APP_DIR/.env"; then
  log "Generating VAPID keys for push notifications"
  KEYS=$(as_app "node -e \"const k=require('web-push').generateVAPIDKeys();console.log(k.publicKey+' '+k.privateKey)\"")
  sed -i "s|^VAPID_PUBLIC_KEY=.*|VAPID_PUBLIC_KEY=${KEYS% *}|; s|^VAPID_PRIVATE_KEY=.*|VAPID_PRIVATE_KEY=${KEYS#* }|" "$APP_DIR/.env"
fi

log "Applying database migrations"
as_app "set -a && . ./.env && set +a && npx prisma migrate deploy"

# The seed creates the super admin plus sample data and is not idempotent
if [ ! -f "$APP_DIR/.seeded" ]; then
  log "Seeding database (first run only)"
  as_app "set -a && . ./.env && set +a && npx prisma db seed && touch .seeded"
fi

# ── PM2 ──────────────────────────────────────────────────────────────
log "Starting the API with PM2"
cat > "$APP_DIR/ecosystem.config.js" <<JS
module.exports = {
  apps: [{
    name: '$APP_NAME',
    cwd: '$APP_DIR',
    script: 'dist/main.js',
    node_args: '--env-file=.env',
    instances: 1,
    max_memory_restart: '700M',
    time: true,
  }],
};
JS
chown "$APP_USER:$APP_USER" "$APP_DIR/ecosystem.config.js"
as_app "pm2 startOrReload ecosystem.config.js --update-env && pm2 save"
env PATH="$PATH" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null

# ── nginx ────────────────────────────────────────────────────────────
log "Configuring nginx"
NGINX_SITE="/etc/nginx/sites-available/$APP_NAME"
if [ ! -f "$NGINX_SITE" ]; then
  cat > "$NGINX_SITE" <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name $API_DOMAIN;

    # Volume uploads go up to 500 MB
    client_max_body_size 520M;
    proxy_request_buffering off;

    location / {
        proxy_pass         http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header   Host              \$host;
        proxy_set_header   X-Real-IP         \$remote_addr;
        proxy_set_header   X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto \$scheme;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }
}
NGINX
  ln -sf "$NGINX_SITE" "/etc/nginx/sites-enabled/$APP_NAME"
  rm -f /etc/nginx/sites-enabled/default
fi
nginx -t
systemctl enable nginx
systemctl reload nginx

# ── Firewall ─────────────────────────────────────────────────────────
ufw allow OpenSSH >/dev/null
# Also allow whatever port sshd really listens on, so a custom port can't lock you out
for p in $(ss -tlnpH 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -u); do
  ufw allow "$p/tcp" >/dev/null
done
ufw allow 'Nginx Full' >/dev/null
ufw --force enable >/dev/null

# ── HTTPS ────────────────────────────────────────────────────────────
if [ ! -d "/etc/letsencrypt/live/$API_DOMAIN" ]; then
  log "Requesting SSL certificate"
  certbot --nginx -d "$API_DOMAIN" --non-interactive --agree-tos -m "$ADMIN_EMAIL" --redirect \
    || echo "⚠ certbot failed. Check that $API_DOMAIN points at this server, then run the deploy again."
fi

# ── Health check ─────────────────────────────────────────────────────
sleep 3
CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api" || true)
log "Done. API answered HTTP $CODE on localhost (404 on /api itself is normal)."
echo "Public URL: https://$API_DOMAIN/api"
echo "Logs:       sudo -u $APP_USER pm2 logs $APP_NAME"
if [ "$FIRST_RUN" -eq 1 ]; then
  echo
  echo "Credentials saved to $CREDS_FILE on the server:"
  cat "$CREDS_FILE"
fi

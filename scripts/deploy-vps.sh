#!/usr/bin/env bash
# One command, run from your machine: copies the backend to the VPS and runs
# scripts/vps-setup.sh there (installs everything on the first run; rebuilds,
# migrates and restarts on later runs).
#
# Usage:  npm run deploy:vps
# The SSH login must be root, or a user with passwordless sudo.
# Config: deploy/vps.env (created with prompts the first time, gitignored)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONF="$ROOT/deploy/vps.env"
REMOTE_DIR="/opt/caliphate-backend"

if [ ! -f "$CONF" ]; then
  mkdir -p "$ROOT/deploy"
  echo "First deploy: a few questions (saved to deploy/vps.env)."
  read -rp "VPS SSH login (e.g. root@203.0.113.10): " SERVER
  read -rp "API domain (e.g. api.example.com):       " API_DOMAIN
  read -rp "Frontend URL (e.g. https://example.com): " FRONTEND_URL
  read -rp "Admin email (login + SSL notices):       " ADMIN_EMAIL
  printf 'SERVER=%q\nAPI_DOMAIN=%q\nFRONTEND_URL=%q\nADMIN_EMAIL=%q\n' \
    "$SERVER" "$API_DOMAIN" "$FRONTEND_URL" "$ADMIN_EMAIL" > "$CONF"
fi
# shellcheck disable=SC1090
. "$CONF"

echo "→ Copying code to $SERVER:$REMOTE_DIR"
ssh "$SERVER" "sudo mkdir -p $REMOTE_DIR && (command -v rsync >/dev/null || (sudo apt-get update -y && sudo apt-get install -y rsync))"
rsync -az --delete --rsync-path="sudo rsync" \
  --exclude node_modules --exclude dist --exclude .git --exclude deploy --exclude legacy-data \
  --exclude .env --exclude '.env.*' --exclude uploads --exclude tmp-uploads \
  --exclude .seeded --exclude ecosystem.config.js --exclude '*.log' --exclude .DS_Store \
  "$ROOT/" "$SERVER:$REMOTE_DIR/"

echo "→ Running setup on the server"
ssh -t "$SERVER" "sudo API_DOMAIN=$(printf %q "$API_DOMAIN") FRONTEND_URL=$(printf %q "$FRONTEND_URL") \
  ADMIN_EMAIL=$(printf %q "$ADMIN_EMAIL") bash $REMOTE_DIR/scripts/vps-setup.sh"

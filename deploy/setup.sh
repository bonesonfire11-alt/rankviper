#!/usr/bin/env bash
# RankViper — one-shot setup for Oracle Cloud Always Free VM (Ubuntu 22.04 ARM64).
# Usage: curl -fsSL https://raw.githubusercontent.com/bonesonfire11-alt/rankviper/main/deploy/setup.sh | bash
#    or: bash deploy/setup.sh  (after cloning)
set -euo pipefail

APP_DIR=/opt/rankviper
APP_USER=rankviper

echo "==> system packages"
sudo apt-get update -y
sudo apt-get install -y git curl ca-certificates python3 python3-venv python3-pip

echo "==> node 20"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "==> caddy (TLS + reverse proxy)"
if ! command -v caddy >/dev/null 2>&1; then
  sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
  sudo apt-get update -y && sudo apt-get install -y caddy
fi

echo "==> app user + code"
sudo useradd -r -m -d "$APP_DIR" -s /bin/bash "$APP_USER" 2>/dev/null || true
if [ ! -d "$APP_DIR/app/.git" ]; then
  sudo -u "$APP_USER" git clone https://github.com/bonesonfire11-alt/rankviper.git "$APP_DIR/app"
else
  sudo -u "$APP_USER" git -C "$APP_DIR/app" pull --ff-only
fi

echo "==> node deps + playwright chromium"
cd "$APP_DIR/app"
sudo -u "$APP_USER" npm ci --omit=dev
sudo -u "$APP_USER" npx playwright install --with-deps chromium || sudo -u "$APP_USER" npx playwright install chromium
sudo npx playwright install-deps chromium || true

echo "==> solver venv"
sudo -u "$APP_USER" python3 -m venv "$APP_DIR/solver-venv"
sudo -u "$APP_USER" "$APP_DIR/solver-venv/bin/pip" install -q -r "$APP_DIR/app/solver/requirements.txt"

echo "==> systemd units"
for unit in rankviper-api rankviper-worker rankviper-solver; do
  sudo cp "$APP_DIR/app/deploy/$unit.service" /etc/systemd/system/
done
sudo cp "$APP_DIR/app/deploy/Caddyfile" /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now rankviper-solver rankviper-api rankviper-worker caddy

echo ""
echo "==> DONE. Next:"
echo "   1. Put your env in $APP_DIR/app/.env  (DATABASE_URL, OPENROUTER_API_KEY, INDEXNOW_KEY, ADMIN_KEY, DL_IMAP_*, PUBLIC_BASE_URL=https://rankviper.com)"
echo "   2. Point rankviper.com A record at this VM's public IP"
echo "   3. sudo systemctl restart rankviper-api rankviper-worker"
echo "   4. Open https://rankviper.com"

#!/usr/bin/env bash
# Instala el agente en un VPS Ubuntu LTS limpio.
# Uso (como root, desde la copia del repo en /opt/whatsapp-agent):
#   sudo bash deploy/setup.sh tu-subdominio.ejemplo.com
set -euo pipefail

DOMAIN="${1:?Uso: sudo bash deploy/setup.sh <dominio>}"
APP_DIR=/opt/whatsapp-agent
DATA_DIR=/var/lib/whatsapp-agent

if [[ "$(pwd)" != "$APP_DIR" ]]; then
  echo "Corre este script desde $APP_DIR (clona o copia el repo ahí primero)." >&2
  exit 1
fi

echo "==> Paquetes del sistema"
apt-get update -y
apt-get install -y curl git sqlite3 build-essential ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https ufw

echo "==> Node.js LTS"
if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi

echo "==> Caddy (HTTPS automático)"
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

echo "==> Usuario y carpetas"
id agent >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin agent
mkdir -p "$DATA_DIR"
chown -R agent:agent "$APP_DIR" "$DATA_DIR"
chmod 700 "$DATA_DIR"

echo "==> Dependencias y compilación"
sudo -u agent npm ci
sudo -u agent npm run build

echo "==> Configuración"
if [[ ! -f "$APP_DIR/.env" ]]; then
  cp .env.example .env
  sed -i "s|^DATA_DIR=.*|DATA_DIR=$DATA_DIR|" .env
  sed -i "s|^SEND_TOKEN=.*|SEND_TOKEN=$(openssl rand -hex 32)|" .env
  chown agent:agent .env
  chmod 600 .env
  CREATED_ENV=1
fi

echo "==> Servicio"
cp deploy/whatsapp-agent.service /etc/systemd/system/whatsapp-agent.service
systemctl daemon-reload
systemctl enable whatsapp-agent

echo "==> HTTPS"
sed "s|DOMAIN_PLACEHOLDER|$DOMAIN|" deploy/Caddyfile > /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

echo "==> Respaldo diario"
install -m 755 deploy/backup.sh /usr/local/bin/whatsapp-agent-backup
echo "30 3 * * * root DATA_DIR=$DATA_DIR /usr/local/bin/whatsapp-agent-backup" > /etc/cron.d/whatsapp-agent-backup

echo "==> Firewall"
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo
if [[ "${CREATED_ENV:-0}" == 1 ]]; then
  echo "Listo. Falta llenar $APP_DIR/.env (OWNER_PHONE, AI_API_KEY, AI_MODEL)."
  echo "SEND_TOKEN ya se generó. Para verlo: sudo grep SEND_TOKEN $APP_DIR/.env"
  echo "Luego: sudo systemctl start whatsapp-agent && sudo journalctl -u whatsapp-agent -f"
else
  echo "Listo. Reinicia con: sudo systemctl restart whatsapp-agent"
fi

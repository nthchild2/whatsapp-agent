#!/usr/bin/env bash
# Respaldo diario: base de datos (copia consistente) + sesión de WhatsApp. Guarda 7 días.
set -euo pipefail
DATA_DIR="${DATA_DIR:-/var/lib/whatsapp-agent}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/whatsapp-agent}"
STAMP="$(date +%F)"

mkdir -p "$BACKUP_DIR"
sqlite3 "$DATA_DIR/agent.db" ".backup '$BACKUP_DIR/agent-$STAMP.db'"
tar -czf "$BACKUP_DIR/auth-$STAMP.tgz" -C "$DATA_DIR" auth
chmod 600 "$BACKUP_DIR"/*-"$STAMP".*
find "$BACKUP_DIR" -type f -mtime +7 -delete

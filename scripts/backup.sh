#!/usr/bin/env bash
# Nightly Postgres backup for the production stack. Keeps 14 days.
# crontab:  0 3 * * *  cd /opt/callwell && ./scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail
mkdir -p backups
docker compose -f docker-compose.prod.yml exec -T db pg_dump -U callwell callwell | gzip > "backups/callwell-$(date +%F).sql.gz"
find backups -name 'callwell-*.sql.gz' -mtime +14 -delete
echo "$(date -Is) backup ok"

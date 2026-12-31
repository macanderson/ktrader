#!/bin/bash
# A backup to S3: a full one on Sundays and when there is none, else what changed since. As postgres.
set -euo pipefail
type="diff"
[[ $(date -u +%u) != 7 ]] || type="full"
pgbackrest --stanza=main --type=$type backup
touch /var/lib/ktrader-database/backup

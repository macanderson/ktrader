#!/bin/bash
# Once a minute, as postgres: a sign of life while the database and its backups are well. Silence is
# the alarm (`unwell` in database.tf). `journalctl -u ktrader-database-health` has the reason.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/database.conf
state=${STATE:-/var/lib/ktrader-database}
unwell() { echo "Not well: $*" >&2; exit 1; }

[[ $(timeout 10 psql -Atc 'select 1' 2>&1) == 1 ]] || unwell "Postgres does not answer."
used=$(df --output=pcent /srv/postgres | tail -1 | tr -dc 0-9)
((used < 80)) || unwell "the disk is $used% full."
waits=$(timeout 10 psql -Atc "select coalesce(last_failed_time > coalesce(last_archived_time, '-infinity'), false) from pg_stat_archiver")
[[ $waits == f ]] || unwell "changes do not reach S3."
[[ -n $(find "$state/backup" -mmin -1560 2>/dev/null) ]] || unwell "the newest backup is older than 26 hours."
[[ -n $(find "$state/restore-test" -mtime -8 2>/dev/null) ]] || unwell "no backup was restored for 8 days."
aws cloudwatch put-metric-data --region "$REGION" --namespace ktrader/database --metric-name Heartbeat --value 1

#!/bin/bash
# Runs the door of the lake (apps/lake/door) with this machine's settings, and copies the log of reads to
# the bucket. After every start of ClickHouse, because an emptied disk has no logins left, once an hour, and
# within a minute after a new table (tables.sh). By hand, after a new HOLD_DAYS: sudo systemctl restart ktrader-lake-door
# (`start` would only wait for a run that is already going, and that one may have missed the table).
set -euo pipefail
set -a
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
AWS_REGION=$REGION
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/default)
AUTHOR_PASSWORD=$(</etc/ktrader/login/author)
JUDGE_PASSWORD=$(</etc/ktrader/login/judge)
LOADER_PASSWORD=$(</etc/ktrader/login/loader)
set +a
# `set -a` has exported these already. The shellcheck of CI (0.9.0) does not see that and calls
# each of them unused (SC2034), so they are named once more.
export AWS_REGION CLICKHOUSE_USER CLICKHOUSE_PASSWORD AUTHOR_PASSWORD JUDGE_PASSWORD LOADER_PASSWORD
for _ in {1..60}; do
  if clickhouse-client --query 'SELECT 1' &>/dev/null; then break; fi
  sleep 1
done
# What the door is about to see. Also when it fails: tables.sh would else run it again every minute.
ktrader-lake-tables list >"$STATE_DIRECTORY/tables.new"
mv "$STATE_DIRECTORY/tables.new" "$STATE_DIRECTORY/tables"
# The log is copied also when the door names a problem, and either one makes the unit fail.
failed=0
/usr/local/libexec/ktrader-lake-door/door.sh || failed=$?
/usr/local/libexec/ktrader-lake-door/log.sh || failed=$?
exit "$failed"

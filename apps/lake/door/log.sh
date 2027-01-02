#!/bin/bash
# Copies the log of reads (`lake_log.reads`) to the lake's bucket, because the server's disk does not
# last: log/reads/date=<UTC>/<id of the log's table>.parquet, today's and the two days before, whole
# each time. A server that lost its disk has a log with another id, so it never writes over older files.
#
#   LAKE_BUCKET, AWS_REGION                                where to
#   CLICKHOUSE_USER, CLICKHOUSE_PASSWORD, CLICKHOUSE_PORT  the login `loader`, or one with more rights
#   CLICKHOUSE                                             the program, when it is not on the path
set -euo pipefail
export CLICKHOUSE_USER CLICKHOUSE_PASSWORD
: "${LAKE_BUCKET:?says where the log goes}"
ask() { "${CLICKHOUSE:-clickhouse}" client --host 127.0.0.1 --port "${CLICKHOUSE_PORT:-9000}" --log_comment "the copy of the log, apps/lake/door/log.sh" "$@"; }
file=$(mktemp)
trap 'rm -f "$file"' EXIT

ask --query "SYSTEM FLUSH LOGS query_log"
id=$(ask --query "SELECT uuid FROM system.tables WHERE database = 'system' AND name = 'query_log'")
[[ -n $id ]] || { echo "The server keeps no log of queries: system.query_log is missing." >&2; exit 1; }
day="toDate(fromUnixTimestamp64Milli(at_ms, 'UTC'))"
days=$(ask --query "SELECT DISTINCT $day AS day FROM lake_log.reads WHERE day >= toDate(now('UTC')) - 2 ORDER BY day")
for date in $days; do
  ask --query "SELECT * FROM lake_log.reads WHERE $day = '$date' ORDER BY at_ms FORMAT Parquet" >"$file"
  aws s3 cp --only-show-errors "$file" "s3://$LAKE_BUCKET/log/reads/date=$date/$id.parquet"
done

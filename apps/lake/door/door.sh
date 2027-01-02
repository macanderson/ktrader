#!/bin/bash
# The lake's door: makes the logins `author`, `judge` and `loader` and says which rows each may read.
# README.md has the rules. Run it again at any time: it looks at the tables that are there, a table that
# it has not seen yet is shut, and a login that reads meanwhile is not disturbed.
#
#   HOLD_DAYS                                             how long held rows stay shut for `author`
#   AUTHOR_PASSWORD, JUDGE_PASSWORD, LOADER_PASSWORD      the logins' passwords
#   CLICKHOUSE_USER, CLICKHOUSE_PASSWORD, CLICKHOUSE_PORT a login that may make logins
#   CLICKHOUSE                                            the program, when it is not on the path
#
# Without a HOLD_DAYS that is a whole number it shuts every held row, and ends with 78.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export CLICKHOUSE_USER CLICKHOUSE_PASSWORD
ask() { "${CLICKHOUSE:-clickhouse}" client --host 127.0.0.1 --port "${CLICKHOUSE_PORT:-9000}" --log_comment "the door, apps/lake/door/door.sh" "$@"; }
hash() { printf %s "$1" | sha256sum | cut -d ' ' -f 1; }

for name in AUTHOR_PASSWORD JUDGE_PASSWORD LOADER_PASSWORD; do
  [[ -n ${!name:-} ]] || { echo "$name is not set. No login goes without a password." >&2; exit 78; }
done
hold=${HOLD_DAYS:-}
[[ $hold =~ ^[0-9]{1,5}$ ]] || hold=none

ask --multiquery <<SQL
CREATE DATABASE IF NOT EXISTS lake;
CREATE DATABASE IF NOT EXISTS lake_sealed;
CREATE DATABASE IF NOT EXISTS lake_log;
-- The policies below ask it. The very statement of ../hidden.go, which says what the empty name means.
CREATE DATABASE IF NOT EXISTS lake_load;
CREATE TABLE IF NOT EXISTS lake_load.unsorted (src_key String) ENGINE = MergeTree ORDER BY src_key AS SELECT '' AS src_key;

-- Reading only, and the one setting that a reader may choose is the purpose. Nothing else can be
-- changed, the settings of the log among them. ALTER and not REPLACE: a replaced profile would leave
-- its logins without one for a moment.
CREATE SETTINGS PROFILE IF NOT EXISTS door;
-- s3_allow_server_credentials_in_user_queries: the loader makes \`<table>_older\` (ENGINE = S3) with the
-- machine's own role, and ClickHouse 26.12 lets a login read such a table only with this setting on. It opens
-- no other way to S3: the logins have no right to \`s3()\`. apps/lake/pass_test.go has the test.
-- cancel_http_readonly_queries_on_client_close: \`lake ask\` comes over HTTP, and a question whose asker is
-- gone would otherwise run to its end. apps/lake/ask/ask.test.mjs has the test.
ALTER SETTINGS PROFILE door SETTINGS readonly = 1, log_queries = 1 CONST, log_comment = '' CHANGEABLE_IN_READONLY,
    s3_allow_server_credentials_in_user_queries = 1 CONST, cancel_http_readonly_queries_on_client_close = 1 CONST;
CREATE USER IF NOT EXISTS author IDENTIFIED WITH sha256_hash BY '$(hash "$AUTHOR_PASSWORD")' HOST LOCAL SETTINGS PROFILE door;
CREATE USER IF NOT EXISTS judge IDENTIFIED WITH sha256_hash BY '$(hash "$JUDGE_PASSWORD")' HOST LOCAL SETTINGS PROFILE door;
CREATE USER IF NOT EXISTS loader IDENTIFIED WITH sha256_hash BY '$(hash "$LOADER_PASSWORD")' HOST LOCAL;
ALTER USER author IDENTIFIED WITH sha256_hash BY '$(hash "$AUTHOR_PASSWORD")' HOST LOCAL SETTINGS PROFILE door;
ALTER USER judge IDENTIFIED WITH sha256_hash BY '$(hash "$JUDGE_PASSWORD")' HOST LOCAL SETTINGS PROFILE door;
ALTER USER loader IDENTIFIED WITH sha256_hash BY '$(hash "$LOADER_PASSWORD")' HOST LOCAL;
GRANT SELECT, INSERT, ALTER, CREATE, DROP, TRUNCATE, OPTIMIZE, SHOW, SYSTEM, KILL QUERY, dictGet ON *.* TO loader;
GRANT READ, WRITE ON S3 TO loader;

-- The server makes the table of the log when it first writes to it.
-- This one alone: the others can be minutes behind while much is sorted, and then a flush of all ends with 159.
SYSTEM FLUSH LOGS query_log;
-- What was read, by whom and for what. A login gets no right to it but \`loader\`: the numbers of rows
-- that \`judge\` was given would tell something of the held days.
CREATE OR REPLACE VIEW lake_log.reads SQL SECURITY INVOKER AS
SELECT
    toUnixTimestamp64Milli(event_time_microseconds) AS at_ms,
    user AS login,
    log_comment AS purpose,
    query,
    tables,
    read_rows AS rows_read,
    result_rows AS rows_given,
    exception AS error
FROM system.query_log
WHERE type != 'QueryStart' AND (user IN ('author', 'judge') OR query_kind = 'Select');
SQL

# First the policies of every table, then the rights. One statement gives all rights of a login anew,
# so a table that is no longer to be read loses its right in the same moment.
statements=$(ask --param_hold "$hold" --queries-file "$here/door.sql" --format TSVRaw)
ask --multiquery <<<"$statements"

# What stayed shut although it lies in the lake's own database: somebody has to look.
ask --query "SELECT concat('Shut for author and judge: lake.', name, ' (', engine, '). README.md, \"What it can open\".')
  FROM system.tables WHERE database = 'lake'
    AND name NOT IN (SELECT table FROM system.grants WHERE user_name = 'author' AND database = 'lake')"

[[ $hold != none ]] || {
  echo "HOLD_DAYS is '${HOLD_DAYS:-}' and has to be a whole number of days. Every held row is shut for author until it is." >&2
  exit 78
}

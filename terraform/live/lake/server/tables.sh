#!/bin/bash
# A table that the loader or `lake rebuild` just made is shut for `author` and `judge` until the door has
# run. So this looks once a minute whether the lake has other tables than the door saw last, and runs the
# door when it has. Cheap: one question, and the door itself (with its copy of the log) only after a change.
#
#   ktrader-lake-tables         looks, and runs the door when it has to
#   ktrader-lake-tables list    what the lake has now. door.sh writes that down before each run
set -euo pipefail
# A unit has no HOME, so the client finds no password by itself.
export CLICKHOUSE_USER=default CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/default)
list() {
  clickhouse-client --log_comment "the lake's server: has the door seen every table, server/tables.sh" --query "
    SELECT name, engine, match(create_table_query, 'SQL SECURITY (DEFINER|NONE)')
    FROM system.tables WHERE database = 'lake' AND NOT endsWith(name, '_new') ORDER BY name"
}
if [[ ${1:-} == list ]]; then
  list
  exit
fi
# Without ClickHouse there is nothing to open, and the sign of life says that it is gone.
systemctl is-active --quiet clickhouse-server || exit 0
now=$(list)
if [[ $now != "$(cat /var/lib/ktrader-lake-door/tables 2>/dev/null)" ]]; then
  echo "The lake has other tables than the door saw last: the door runs again."
  systemctl restart ktrader-lake-door
fi

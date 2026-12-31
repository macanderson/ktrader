#!/bin/bash
# A backup counts only when it can be restored. Takes the newest one from S3 into an empty
# folder, starts a second Postgres on it and reads every table. As postgres.
set -euo pipefail
to=/srv/postgres/restore-test
bin=/usr/lib/postgresql/18/bin
stop() {
  if [[ -e $to/postmaster.pid ]]; then "$bin/pg_ctl" -D "$to" -m immediate stop >/dev/null || true; fi
  rm -rf "$to"
}
stop
trap stop EXIT
mkdir -m 0700 "$to"
pgbackrest --stanza=main --pg1-path="$to" --archive-mode=off restore

# It listens on a socket of its own only, so nobody can take it for the real one.
cat >"$to/test.conf" <<X
data_directory = '$to'
hba_file = '$to/test_hba.conf'
listen_addresses = ''
unix_socket_directories = '$to'
port = 5433
max_connections = 200
archive_mode = off
X
echo 'local all all peer' >"$to/test_hba.conf"
"$bin/pg_ctl" -D "$to" -o "-c config_file=$to/test.conf" -l "$to/test.log" -w -t 900 start >/dev/null ||
  { tail -50 "$to/test.log" >&2; exit 1; }
for _ in {1..300}; do
  [[ $(psql -h "$to" -p 5433 -d postgres -Atc 'select pg_is_in_recovery()') == t ]] || break
  sleep 2
done
[[ $(psql -h "$to" -p 5433 -d postgres -Atc 'select pg_is_in_recovery()') == f ]]

# pg_dump reads every row of every table, and with checksums every damaged page stops it.
psql -h "$to" -p 5433 -d postgres -Atc 'select datname from pg_database where datallowconn' | while read -r name; do
  pg_dump -h "$to" -p 5433 -d "$name" >/dev/null
  echo "$name: every table can be read."
done
touch /var/lib/ktrader-database/restore-test

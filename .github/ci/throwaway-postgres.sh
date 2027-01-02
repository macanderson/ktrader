#!/bin/bash
# A new, empty Postgres for the browser test that commits a rule (`DATABASE` in
# apps/web/e2e/backtest-sample.ts). It is the one that the machine of GitHub brings along, so
# nothing is downloaded, and it starts in two seconds. Its version is not that of production:
# migrations.sh tries the migrations on that one. It ends with the machine.
#   throwaway-postgres.sh >> "$GITHUB_ENV"
set -euo pipefail
shopt -s nullglob
programs=(/usr/lib/postgresql/*/bin)
if [ ${#programs[@]} -eq 0 ]; then
  echo "This machine has no Postgres in /usr/lib/postgresql. Install it here, or start the image of .github/checks/migrations.sh." >&2
  exit 1
fi
bin=${programs[-1]}
folder=$(mktemp -d /tmp/postgres-XXXXXX)
port=${1:-55432}
{
  "$bin/initdb" --pgdata "$folder/data" --auth trust --username postgres
  "$bin/pg_ctl" --pgdata "$folder/data" --log "$folder/log" --wait \
    --options "-p $port -k $folder -c listen_addresses=127.0.0.1" start || { cat "$folder/log"; exit 1; }
} >&2
echo "E2E_DATABASE_URL=postgres://postgres@127.0.0.1:$port/postgres"

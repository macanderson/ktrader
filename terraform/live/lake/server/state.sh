#!/bin/bash
# ktrader-lake-state: tells the app how the lake is, every ten minutes. It writes one JSON object to
# lake/health.json in the app's documents, which `system_health` reads: LakeState in
# apps/web/server/capabilities/lake.ts. Counts, days and problems: never a row, a market or a price.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
DOCUMENTS_BUCKET=${DOCUMENTS_BUCKET:-ktrader-documents-${LAKE_BUCKET#ktrader-lake-}}
export CLICKHOUSE_USER=loader CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/loader)
# It ends with 1 when something is wrong, and says what in the same object.
health=$(lake health) || true
# The days with files of the tape. None while the tables are made anew.
loaded=$(clickhouse-client --log_comment "terraform/live/lake/server/state.sh: the days that are loaded" --query "
  SELECT toString(toDate(parseDateTimeBestEffort(_partition_id))) AS day, toUInt32(count()) AS files, toFloat64(sum(rows)) AS rows
  FROM lake.loaded_fast WHERE startsWith(src_key, 'tape/') GROUP BY _partition_id ORDER BY day FORMAT JSONEachRow" 2>/dev/null) || loaded=
counted=$(
  cd /var/lib/ktrader-lake/days 2>/dev/null || exit 0
  for day in ????-??-??; do
    [[ ! -e $day ]] || jq --raw-input --arg day "$day" 'split("\t") | {day: $day, at: .[0], state: .[1]}' "$day"
  done
)
file=$(mktemp)
trap 'rm -f "$file"' EXIT
jq --null-input --compact-output --arg first "${LAKE_SINCE:-2026-12-30}" --arg at "$(date --utc +%FT%TZ)" \
  --argjson health "$health" --slurpfile loaded <(printf %s "$loaded") --slurpfile counted <(printf %s "$counted") \
  '{version: 1, at: $at, first: $first, health: $health, loaded: $loaded, counted: $counted}' >"$file"
aws s3 cp --only-show-errors --content-type application/json "$file" "s3://$DOCUMENTS_BUCKET/lake/health.json"

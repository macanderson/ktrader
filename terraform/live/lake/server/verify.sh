#!/bin/bash
# ktrader-lake-verify <check> ...: one point of "Done when" of the package S6, on the lake's server that runs.
# ../up.mjs asks for each, and a person can: sudo ktrader-lake-verify units
#
#   units                      what has to run does, once: ClickHouse, one loader, the door, the timers
#   list <sha256>              the list of sealed series here is the one whose hash is given
#   second                     a second loader and a rebuild beside the loader are refused
#   health                     `lake health` and the reference recorder's own page are ok
#   backlog <first day>        the loader has come down to this day. 3: not yet
#   day <UTC day>              `lake check` of the day is clean. Once clean it is not read again by the same loader
#   fresh <minutes>            the newest row is under 15 minutes old for so many minutes on end
#   speed <UTC day>            a query over a day of all trades within 10 s: from the fast disk, and from S3
#   shut                       sealed rows are on this machine, in a database that no reader has a right to
#   log <purpose>              the log of reads has both logins with this purpose, and its copy is in the bucket
#   sizes <UTC day>            what the day takes, and whether the days of fast-days.conf fit on the disk
#
# It prints what it found and ends with 0 for a pass, 1 for a fail, 3 for "not yet". Counts, sizes, names of
# tables and of raw files: never a row, a market, a price or a line of the list. Of sealed rows it says only
# that there are some: nobody is to summarise them before their test.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# shellcheck source=/dev/null
. /etc/ktrader/fast-days.conf
# Systems Manager gives no HOME, so the client finds no password by itself.
export CLICKHOUSE_USER=default CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/default)
purpose="all-data S6: the checks of the lake's server, terraform/live/lake"
ask() { clickhouse-client --log_comment "$purpose" --query "$1" "${@:2}"; }
fail() {
  echo "$*"
  exit 1
}
a_day() { [[ ${1:-} =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail "Name a UTC day, like 2026-12-31."; }

case ${1:-} in
units)
  for unit in clickhouse-server ktrader-lake ktrader-lake-reference ktrader-lake-door.timer ktrader-lake-heartbeat.timer ktrader-lake-seal.timer ktrader-lake-tables.timer ktrader-lake-days.timer ktrader-lake-state.timer; do
    systemctl is-active --quiet "$unit" || fail "$unit does not run: systemctl status $unit"
    systemctl is-enabled --quiet "$unit" || fail "$unit does not come back after a restart of the machine."
  done
  for unit in ktrader-lake-door ktrader-lake-seal ktrader-lake-tables; do
    ! systemctl is-failed --quiet "$unit" || fail "$unit failed: journalctl -u $unit -n 20"
  done
  loaders=$(pgrep --count --full '^/usr/local/libexec/ktrader-lake load$' || true)
  [[ $loaders == 1 ]] || fail "$loaders loaders run, and it has to be one."
  echo "ClickHouse $(ask 'SELECT version()'), one loader, the door and its timers run."
  ;;
list)
  [[ $(sha256sum </etc/ktrader/sealed.tsv | cut -d ' ' -f 1) == "${2:?}" ]] ||
    fail "The list here is another one than the list that was applied: systemctl start ktrader-lake-seal"
  echo "The list of sealed series is the one that was applied."
  ;;
second)
  systemctl is-active --quiet ktrader-lake || fail "No loader runs, so nothing can be refused beside it."
  # A rebuild is tried only when a loader was refused: a rebuild that was let in would do harm.
  for command in load rebuild; do
    code=0
    runuser -u ktrader-lake -- timeout 20 lake "$command" >/dev/null 2>&1 || code=$?
    [[ $code == 75 ]] || fail "lake $command beside the loader ended with $code and had to be refused with 75."
  done
  echo "A second loader and a rebuild beside the loader are refused."
  ;;
health)
  said=$(runuser -u ktrader-lake -- lake health) || fail "lake health: $said"
  curl --silent --show-error --fail --max-time 10 --output /dev/null http://127.0.0.1:8789/health 2>/dev/null ||
    fail "The recorder of reference data is not well: curl -s 127.0.0.1:8789/health"
  echo "lake health is ok: $(jq --raw-output '"\(.behindMinutes) minutes behind, \(.unknownFields) unknown fields"' <<<"$said"). The reference recorder is ok."
  ;;
backlog)
  a_day "${2:-}"
  # The loader goes back a day a round and leaves a day when nothing is left to do there (pass.go). Only the
  # tape says how far it is: other sources have files of any day at any time (apps/lake/sources.go).
  oldest=$(ask "SELECT if(count() = 0, '', min(_partition_id)) FROM lake.loaded_fast WHERE startsWith(src_key, 'tape/')" 2>/dev/null || true)
  [[ -n $oldest ]] || {
    echo "No file is loaded yet."
    exit 3
  }
  # That day too is done when two questions, minutes apart, find the same number of files.
  seen=/run/ktrader-lake-backlog files=$(ask "SELECT count() FROM lake.loaded_fast WHERE _partition_id = '${2//-/}'")
  if [[ $oldest > ${2//-/} || $files != "$(cat "$seen" 2>/dev/null)" ]]; then
    echo "$files" >"$seen"
    echo "The loader has come back to $oldest."
    exit 3
  fi
  # After an update or with another list the loader sorts files again that were loaded before, newest first, and
  # until then `author` and `judge` read none of their rows (apps/lake/hidden.go).
  again=$(ask "SELECT count() FROM lake_load.unsorted WHERE src_key = '' OR src_key IN (SELECT src_key FROM lake.loaded_fast)")
  [[ $again == 0 ]] || {
    echo "The loader has come back to $2, and $again files are still to be sorted again."
    exit 3
  }
  echo "The loader has come back to $2, $files files of that day."
  ;;
day)
  a_day "${2:-}"
  # Another loader, another list or a rebuild: the day is checked anew (rebuild.sh deletes these).
  clean=/var/lib/ktrader-lake-disk/clean-$2-$(cat /usr/local/libexec/ktrader-lake /etc/ktrader/sealed.tsv | sha256sum | head -c 12)
  if [[ -s $clean ]]; then
    cat "$clean"
    exit 0
  fi
  said=$(runuser -u ktrader-lake -- lake check "$2" 2>&1) || fail "$(tail --lines 30 <<<"$said")"
  tail --lines 1 <<<"$said" | tee "$clean"
  ;;
fresh)
  minutes=${2:?}
  # Three times the span, and then it has not been so. A trade over REST is received long after it happened.
  on_end=-1 worst=0 highest=0
  for ((waited = 0; waited <= 3 * minutes; waited++)); do
    age=$(ask "SELECT intDiv(toUnixTimestamp64Nano(now64(9)) - toInt64(greatest(
        (SELECT max(recv_ns) FROM lake.trades_fast WHERE node != 'rest' AND _partition_id >= toString(toYYYYMMDD(now('UTC') - INTERVAL 1 DAY))),
        (SELECT max(recv_ns) FROM lake.index_1s_fast WHERE _partition_id >= toString(toYYYYMMDD(now('UTC') - INTERVAL 1 DAY))))), 1000000000)")
    ((age <= highest)) || highest=$age
    if ((age < 900)); then
      on_end=$((on_end + 1))
      ((age <= worst)) || worst=$age
    else
      on_end=-1 worst=0
    fi
    if ((on_end >= minutes)); then
      echo "The newest row was under 15 minutes old for $minutes minutes on end, at most $((worst / 60)) min $((worst % 60)) s."
      exit 0
    fi
    sleep "${KTRADER_TEST_MINUTE:-60}"
  done
  fail "The newest row was up to $((highest / 60)) minutes old, and never under 15 for $minutes minutes on end."
  ;;
speed)
  a_day "${2:-}"
  # As `author`, over HTTP, as `lake ask` does. Question 3 of apps/lake/README.md, once from the view and
  # once from the Parquet in the bucket, whatever lies on the fast disk.
  at=$(mktemp -d)
  trap 'rm -rf "$at"' EXIT
  (umask 077 && printf 'X-ClickHouse-User: author\nX-ClickHouse-Key: %s\n' "$(</etc/ktrader/login/author)" >"$at/login")
  slow=
  measure() { # what, from
    local took read
    took=$(curl --silent --max-time 600 --header "@$at/login" --dump-header "$at/head" --output "$at/body" --write-out '%{time_total}' \
      "http://127.0.0.1:8123/?wait_end_of_query=1&log_comment=$(jq --null-input --raw-output --arg p "$purpose" '$p | @uri')" --data-binary "
      SELECT splitByChar('-', ticker)[1] AS series, uniqExact(ticker), count(), sum(contracts) AS contracts
      FROM (SELECT ticker, any(qty) AS contracts FROM $2 AND trade_id != ''
          AND ts_ms >= toUnixTimestamp64Milli(toDateTime64('$day', 3, 'UTC')) AND ts_ms < toUnixTimestamp64Milli(toDateTime64(toDate('$day') + 1, 3, 'UTC'))
        GROUP BY ticker, trade_id, ts_ms)
      GROUP BY series ORDER BY contracts DESC LIMIT 20") || fail "$1: no answer within 10 minutes."
    grep --quiet '^HTTP/1.1 200' "$at/head" || fail "$1: $(head --bytes 600 "$at/body")"
    read=$(tr --delete '\r' <"$at/head" | sed --quiet 's/^X-ClickHouse-Summary: //p' | jq --raw-output .read_rows)
    [[ ${read:-0} != 0 && -s $at/body ]] || fail "$1: no trade of $day was read."
    echo "$1: $took s over $read rows."
    awk --assign "took=$took" 'BEGIN { exit !(took <= 10) }' || slow=yes
  }
  day=$2
  measure "From S3" "lake.trades_older WHERE extract(_path, 'date=([0-9]{4}-[0-9]{2}-[0-9]{2})') = '$day'"
  measure "Through the view" "lake.trades_heard WHERE 1"
  [[ -z $slow ]] || fail "One of the two took more than 10 seconds."
  ;;
shut)
  is_there=$(ask "SELECT sum(total_rows) > 0 FROM system.tables WHERE database = 'lake_sealed' AND endsWith(name, '_fast')")
  rights=$(ask "SELECT count() FROM system.grants WHERE user_name IN ('author', 'judge') AND (database IS NULL OR (database != 'lake' AND NOT (database = 'lake_load' AND table = 'unsorted')))")
  # `lake_load.unsorted` names the files that the door's policies leave out (apps/lake/hidden.go), and no row.
  [[ $rights == 0 ]] || fail "author or judge has $rights rights outside the database lake."
  [[ $is_there == 1 ]] || fail "No sealed row is on this machine, so this shows nothing yet: has the loader the right list?"
  echo "There are sealed rows on the fast disk, and neither author nor judge has a right outside the database lake."
  ;;
log)
  wanted=${2:?}
  [[ $wanted =~ ^[A-Za-z0-9\ :,.-]{20,}$ ]] || fail "A purpose has 20 characters or more."
  ask "SYSTEM FLUSH LOGS query_log"
  logins=$(ask "SELECT arrayStringConcat(arraySort(groupUniqArray(login)), ' ') FROM lake_log.reads WHERE purpose = '$wanted'")
  [[ $logins == "author judge" ]] || fail "The log of reads names only: ${logins:-nobody}."
  systemctl restart ktrader-lake-door || fail "The door failed: journalctl -u ktrader-lake-door -n 20"
  copies=$(aws s3 ls --region "$REGION" "s3://$LAKE_BUCKET/log/reads/date=$(date --utc +%F)/" | awk '$3 > 0' | wc --lines)
  ((copies > 0)) || fail "No copy of today's log of reads is in the bucket."
  echo "Both logins stand in the log of reads, and its copy is in the bucket."
  ;;
sizes)
  a_day "${2:-}"
  # LAKE_S3: another S3 than Amazon's, as the loader has it. Only ../tests/boot.sh sets it.
  url() { if [[ -n ${LAKE_S3:-} ]]; then echo "$LAKE_S3/$1/$2"; else echo "https://$1.s3.$REGION.amazonaws.com/$2"; fi; }
  # Named one by one, so that only this day's folders are listed.
  tables=$(ask "SELECT arrayStringConcat(groupArray(replaceOne(name, '_fast', '')), ',') FROM system.tables WHERE database = 'lake' AND endsWith(name, '_fast')")
  # The format `One` opens no file: this lists names and sizes.
  ask "SELECT concat('raw, node ', extract(_path, 'node=([^/]+)')) AS what, formatReadableSize(sum(_size)) AS size, count() AS files
    FROM s3('$(url "$TAPE_BUCKET" "tape/v1/node={a,b}/date=$2/**")', 'One') GROUP BY what ORDER BY what SETTINGS s3_allow_server_credentials_in_user_queries = 1" ||
    fail "The raw files of $2 cannot be listed."
  ask "CREATE OR REPLACE TABLE lake_load.sizes ENGINE = Memory AS
    SELECT table, is_sealed, sum(parquet) AS parquet, sum(fast) AS fast, sum(rows) AS rows FROM (
      SELECT extract(_path, '/v1(?:-sealed)?/([^/]+)/date=') AS table, position(_path, '/v1-sealed/') > 0 AS is_sealed, sum(_size) AS parquet, 0 AS fast, 0 AS rows
      FROM s3('$(url "$LAKE_BUCKET" "{v1,v1-sealed}/{$tables}/date=$2/**.parquet")', 'One') GROUP BY table, is_sealed
      UNION ALL
      SELECT replaceRegexpOne(table, '_fast\$', ''), database = 'lake_sealed', 0, sum(bytes_on_disk), sum(rows) FROM system.parts
      WHERE active AND database IN ('lake', 'lake_sealed') AND partition_id = '${2//-/}' GROUP BY table, database)
    GROUP BY table, is_sealed SETTINGS s3_allow_server_credentials_in_user_queries = 1"
  ask "SELECT table, formatReadableSize(parquet) AS parquet, formatReadableSize(fast) AS fast_disk, rows FROM lake_load.sizes WHERE NOT is_sealed ORDER BY lake_load.sizes.parquet DESC FORMAT PrettyCompactNoEscapes"
  ask "SELECT concat('Converting the day took ', toString(round(sum(ms) / 60000)), ' minutes of one worker. Its Parquet costs \$',
      toString(round((SELECT ceil(sum(parquet) / 1e9) FROM lake_load.sizes) / 1000 * 23, 2)), ' in its first month.')
    FROM lake.loaded_fast WHERE _partition_id = '${2//-/}'"
  disk=$(df --output=size --block-size=1 /var/lib/clickhouse | tail -1)
  # Tables with no row on the fast disk are the order book, while LAKE_FAST_BOOK_DAYS does not reach the day.
  read -r a_day_bytes book_bytes < <(ask "SELECT sum(disk), sumIf(files, disk = 0) FROM (SELECT sum(fast) AS disk, sum(parquet) AS files FROM lake_load.sizes GROUP BY table)")
  ask "DROP TABLE lake_load.sizes"
  wanted=$((a_day_bytes * LAKE_FAST_DAYS)) room=$((disk * 8 / 10))
  # The sums hold the sealed rows too, so they are said in whole GB of the day, rounded up, and nothing finer.
  a_day_gb=$(((a_day_bytes + 999999999) / 1000000000)) book_gb=$(((book_bytes + 999999999) / 1000000000)) room_gb=$((room / 1000000000))
  rest_gb=$((room_gb - a_day_gb * LAKE_FAST_DAYS)) verdict="The day takes $a_day_gb GB of the fast disk with everything in it. $LAKE_FAST_DAYS days like it take at most $((a_day_gb * LAKE_FAST_DAYS)) GB, and $room_gb GB may be full"
  ((a_day_bytes > 0)) || fail "No row of $2 is on the fast disk."
  ((wanted < room)) || fail "$verdict: set a lower LAKE_FAST_DAYS in server/fast-days.conf."
  echo "$verdict. Beside them fit $((book_gb > 0 && rest_gb > 0 ? rest_gb / book_gb : 0)) days of what is read from the bucket only (LAKE_FAST_BOOK_DAYS, now $LAKE_FAST_BOOK_DAYS)."
  ;;
*)
  sed -n '2,/^set -/p' "$0" | sed '$d' >&2
  exit 64
  ;;
esac

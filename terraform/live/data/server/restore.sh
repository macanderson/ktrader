#!/bin/bash
# Brings the database back from its backups in S3. As root. docs/restore.md says which one helps when.
# A time is read as UTC, such as '2027-01-15 12:00'. Without one it goes up to the last change that reached S3.
#
#   ktrader-restore beside [<time>]  a second Postgres next to the one that runs, to take rows out of it
#   ktrader-restore beside-done      removes that one
#   ktrader-restore whole [<time>]   in place of the one that runs, whose files stay in a folder of their own
#   ktrader-restore test             the newest backup into an empty folder, every table read. A timer does it
#   ktrader-restore kept             "yes" or "no": whether S3 holds a backup. install.sh asks it
#   ktrader-restore fill             everything that reached S3, into the empty folder of the database. For install.sh
set -euo pipefail
home=/srv/postgres
data=$home/main
unit=postgresql@18-main
bin=/usr/lib/postgresql/18/bin
fail() {
  echo "ktrader-restore: $*" >&2
  exit 1
}

# Fills `target` for pgbackrest with what leads to the seconds $1, or to the last change without them. As postgres or root.
# `put_back` is when the database was itself put back after that time, or empty: for `explain`, in the process it calls too.
target=()
size=0
export put_back=${put_back:-}
choose() {
  local found
  found=$(if ((EUID == 0)); then runuser -u postgres -- ktrader-restore-from "$@"; else ktrader-restore-from "$@"; fi) ||
    fail "nothing was changed."
  [[ $found != none ]] || fail "there is no backup in S3."
  mapfile -t target <<<"$found"
  size=${target[0]} put_back=${target[1]}
  target=("${target[@]:2}")
}

# Looks for what would fail only after the work has begun.
prepare() {
  local time=${1:-} free at=()
  if [[ -n $time ]]; then
    at=("$(date -u -d "$time" +%s)") || fail "write the time like '2027-01-15 12:00'. It is UTC."
    ((at[0] <= $(date +%s))) || fail "$time UTC is still to come."
  fi
  choose "${at[@]}"
  free=$(df --output=avail --block-size=1 "$home" | tail -n 1)
  # A tenth more, for the changes that it replays.
  ((free > size + size / 10)) ||
    fail "the disk has $((free >> 30)) GB free, and the database needs $((size >> 30)) GB and a tenth more. \"The disk is full\" in terraform/live/data/README.md says how to make it larger."
}

# What went wrong, from the log of a Postgres that did not come up. It is read from byte $2 on.
explain() {
  local log
  log=$(tail -c "+${2:-1}" "$1" 2>/dev/null) || return 0
  tail -n 30 <<<"$log" >&2
  if grep -q "recovery ended before configured recovery target was reached" <<<"$log"; then
    if [[ -n $put_back ]]; then
      echo "Nothing was changed between that time and $put_back, when the database was put back. Write an earlier time." >&2
    else
      echo "Nothing was changed after that time. Leave the time out." >&2
    fi
  fi
}

# A Postgres of its own in the folder $1, on the port $2. It listens on a socket in that folder only, so nobody
# can take it for the real one, and it sends nothing to S3. As postgres.
open_second() {
  local to=$1 port=$2
  shift 2
  close_second "$to"
  mkdir -m 0700 "$to"
  pgbackrest --stanza=main --pg1-path="$to" --archive-mode=off "$@" restore
  cat >"$to/second.conf" <<X
data_directory = '$to'
hba_file = '$to/second_hba.conf'
listen_addresses = ''
unix_socket_directories = '$to'
port = $port
max_connections = 200
archive_mode = off
X
  echo 'local all all peer' >"$to/second_hba.conf"
  "$bin/pg_ctl" -D "$to" -o "-c config_file=$to/second.conf" -l "$to/second.log" -w -t 3600 start >/dev/null || return 1
  while [[ $(in_recovery -h "$to" -p "$port") == t ]]; do sleep 2; done
  [[ $(in_recovery -h "$to" -p "$port") == f ]]
}
close_second() {
  if [[ -e $1/postmaster.pid ]]; then "$bin/pg_ctl" -D "$1" -m immediate stop >/dev/null || true; fi
  rm -rf "$1"
}
in_recovery() { psql "$@" -d postgres -Atc 'select pg_is_in_recovery()' 2>/dev/null || true; }

beside() {
  local to=$home/beside
  trap 'code=$?; if ((code != 0)); then explain '"$to"'/second.log; close_second '"$to"'; fi' EXIT
  open_second "$to" 5434 "$@"
  grep -o 'last completed transaction was at log time.*' "$to/second.log" | tail -n 1 || true
  echo "It answers to: sudo -u postgres psql -h $to -p 5434 -d ktrader"
  echo "When you have what you need: sudo ktrader-restore beside-done"
}

# A backup counts only when it can be restored.
try() {
  local to=$home/restore-test name
  trap 'code=$?; if ((code != 0)); then explain '"$to"'/second.log; fi; close_second '"$to" EXIT
  choose
  open_second "$to" 5433 "${target[@]}"
  # pg_dump reads every row of every table, and with checksums every damaged page stops it.
  psql -h "$to" -p 5433 -d postgres -Atc 'select datname from pg_database where datallowconn' | while read -r name; do
    pg_dump -h "$to" -p 5433 -d "$name" >/dev/null
    echo "$name: every table can be read."
  done
  touch /var/lib/ktrader-database/restore-test
}

# Every step says when it fails, and then the files from before go back. As root.
whole() {
  local before log=/var/log/postgresql/postgresql-18-main.log from ran=0
  before=$data-before-$(date -u +%Y%m%dT%H%M%SZ)
  prepare "$@"
  # Nothing may read the folder while it changes, and no backup may begin of a half-restored one.
  systemctl stop ktrader-backup.timer ktrader-restore-test.timer ktrader-backup.service ktrader-restore-test.service
  trap 'systemctl start ktrader-backup.timer ktrader-restore-test.timer' EXIT
  if systemctl is-active --quiet $unit; then ran=1; fi
  # A change dated now. A restore to a time stops at the first change after it, so without this one
  # no time after the last change before the stop could ever be asked for again.
  runuser -u postgres -- psql -d postgres -Atc 'select pg_current_xact_id()' >/dev/null || true
  # A Postgres that ends cleanly sends its last changes to S3 first.
  systemctl stop $unit
  if [[ -e $data ]]; then mv "$data" "$before"; fi
  install -d -o postgres -g postgres -m 0700 "$data"
  : >>"$log"
  from=$(($(stat -c %s "$log") + 1))
  if runuser -u postgres -- pgbackrest --stanza=main "${target[@]}" restore && systemctl start $unit && answers; then
    tail -c "+$from" "$log" | grep -o 'last completed transaction was at log time.*' | tail -n 1 || true
    echo "The database is back. Its files from before are in $before: remove them once somebody has looked at the result."
    systemctl start --no-block ktrader-backup
    return
  fi
  explain "$log" "$from"
  systemctl stop $unit
  rm -rf "$data"
  [[ -e $before ]] || fail "nothing was restored, and there were no files from before."
  mv "$before" "$data"
  ((ran == 0)) || systemctl start $unit
  fail "nothing was restored. The files from before are back in their place."
}
# Waits for the end of the replay. False when Postgres ends before that.
answers() {
  local state
  while systemctl is-active --quiet $unit; do
    state=$(runuser -u postgres -- "$0" in-recovery)
    [[ $state != f ]] || return 0
    sleep 2
  done
  return 1
}

command=${1:-}
shift || true
cd "$home"
case $command in
whole | beside)
  ((EUID == 0)) || fail "run it with sudo."
  (($# <= 1)) || fail "write the time as one word: '2027-01-15 12:00'."
  if [[ $command == whole ]]; then whole "$@"; else
    prepare "$@"
    runuser -u postgres -- "$0" open-beside "${target[@]}"
  fi
  ;;
*)
  # The rest works as postgres, whoever asks.
  if ((EUID == 0)); then exec runuser -u postgres -- "$0" "$command" "$@"; fi
  case $command in
  open-beside) beside "$@" ;;
  beside-done) close_second "$home/beside" ;;
  test) try ;;
  in-recovery) in_recovery ;;
  kept)
    found=$(ktrader-restore-from)
    if [[ $found == none ]]; then echo no; else echo yes; fi
    ;;
  fill)
    choose
    pgbackrest --stanza=main "${target[@]}" restore
    ;;
  *) sed -n '2,11s/^# \{0,1\}//p' "$0" ;;
  esac
  ;;
esac

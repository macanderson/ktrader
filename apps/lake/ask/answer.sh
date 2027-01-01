#!/bin/bash
# The lake's answer to one question of `lake ask`, on the lake's server. `lake` beside this file sends
# the request, and the answer goes back between two marks, packed, because it travels as text.
#
#   answer.sh <request>    1.<question>.<purpose>.<format>.<database>[.<name>=<value>]..., base64 after each dot
#
# Nobody says which login asks. It is the one whose password this user of the machine can read:
# `author` first, then `judge`, never `loader`. terraform/live/lake makes one user for each
# (`lake-author`, `lake-judge`) and says which role on AWS may start this file as which of them.
#
#   LAKE_LOGINS          the folder of the passwords. /etc/ktrader/login
#   LAKE_ASK_MAX_BYTES   the largest answer. 268435456
#   CLICKHOUSE, CLICKHOUSE_PORT   the program and its port, when they are not `clickhouse` and 9000
#
# It ends with 0 for an answer, 1 when ClickHouse refused or failed, 2 when the request was wrong.
set -euo pipefail
logins=${LAKE_LOGINS:-/etc/ktrader/login}
limit=${LAKE_ASK_MAX_BYTES:-268435456}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# give <status> <file>: the only thing this program prints.
give() {
  echo "-----BEGIN LAKE ANSWER-----"
  echo "status $1"
  gzip --stdout "$2" | base64 --wrap 76
  echo "-----END LAKE ANSWER-----"
  exit "$1"
}
refuse() {
  printf '%s\n' "$*" >"$work/error"
  give 2 "$work/error"
}
decode() { printf %s "$1" | base64 --decode 2>/dev/null; }

request=${1:-}
# The same form as the session's document allows: nothing in it means anything to a shell.
[[ $request =~ ^1(\.[A-Za-z0-9+/=]*){4,}$ ]] ||
  refuse "This is no request of lake ask. Send the question with apps/lake/ask/lake."
IFS=. read -r -a field <<<"$request"
if ! { sql=$(decode "${field[1]}") && purpose=$(decode "${field[2]}") && format=$(decode "${field[3]}") &&
  database=$(decode "${field[4]}"); }; then
  refuse "A part of the request is no base64."
fi
[[ $format =~ ^[A-Za-z0-9]+$ ]] || refuse "The format has to be a name of ClickHouse, such as TSVWithNames or Parquet."
[[ $database =~ ^[A-Za-z0-9_]+$ ]] || refuse "The database has to be a name, such as lake."
arguments=()
for part in "${field[@]:5}"; do
  pair=$(decode "$part") || refuse "A parameter of the request is no base64."
  [[ $pair =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || refuse "A parameter is --param_<name>=<value>, and the question names it as {<name>:<type>}."
  arguments+=("--param_$pair")
done

login=
for name in author judge; do
  if [[ -r $logins/$name ]]; then
    login=$name
    break
  fi
done
[[ -n $login ]] ||
  refuse "The user $(id -un) of this machine has no login of the lake: it reads neither $logins/author nor $logins/judge. On the server: sudo lake ask."
export CLICKHOUSE_USER=$login CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(<"$logins/$login")
# No settings of a person: root's own name `default`, which has every right.
export HOME=$work
cd "$work"

# The question runs as the login and as nothing else. `ulimit -f 0`: the program that asks can write no
# file on this machine, so `INTO OUTFILE` fails. Its two outputs are pipes, which the limit leaves alone.
#
# Every value that the asker wrote hangs on its option with `=`, in one word. ClickHouse's client takes a
# word of its own that begins with a dash for an option, also where a value is due: a purpose
# `--pager=<command>` after `--log_comment` ran that command as this user, who reaches more than the
# login does. Never hand a value over as a word of its own.
status=0
{
  (
    ulimit -f 0
    exec "${CLICKHOUSE:-clickhouse}" client --host=127.0.0.1 --port="${CLICKHOUSE_PORT:-9000}" \
      --database="$database" --format="$format" --log_comment="$purpose" "${arguments[@]}" --query="$sql"
  ) 2>&1 >&3 3>&- | head --bytes 65536 >"$work/error"
} 3>&1 | head --bytes "$((limit + 1))" >"$work/answer" || status=$?

(($(stat --format %s "$work/answer") <= limit)) ||
  refuse "The answer is larger than $limit bytes. Ask for less: fewer columns, a shorter time, or sums in place of rows."
if ((status != 0)); then
  # Stopped by the limit above, the program says nothing itself.
  [[ -s $work/error ]] ||
    echo "The question ended with $status and no message. It cannot write a file on the server (INTO OUTFILE): the answer comes back to whoever asked." >"$work/error"
  give 1 "$work/error"
fi
give 0 "$work/answer"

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
#   LAKE_SEALED          the list of the series that are kept shut. /etc/ktrader/sealed.tsv
#   LAKE_ASK_MAX_BYTES   the largest answer. 268435456
#   CLICKHOUSE, CLICKHOUSE_PORT   the program and its port, when they are not `clickhouse` and 9000
#
# It ends with 0 for an answer, 1 when ClickHouse refused or failed, 2 when the request was wrong or this
# machine cannot answer: no list, no login.
set -euo pipefail
logins=${LAKE_LOGINS:-/etc/ktrader/login}
list=${LAKE_SEALED:-/etc/ktrader/sealed.tsv}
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

# The list of the series that are kept shut is a file of macanderson/ktrader-data, handed to this machine
# (README.md, "Sealed rows"). This program sorts no row by it: the loader did, and the door holds the
# sealed database shut. But a machine without the list was told of nothing to keep shut, so nobody is
# answered there: no list is never "nothing is sealed".
#
# list_problem <file>: what is wrong with it, and nothing when it is a list. A wrong line is named by its
# number and never by its text, which may be a line of the real list: an answer is read and kept.
list_problem() {
  local LC_ALL=C line tabs number=0 head=no series=0
  local a_series='^KX[A-Z0-9]*[A-Z0-9][*]?$' a_moment='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
  if [[ ! -f $1 || ! -r $1 ]]; then
    echo "there is no such file that $(id -un) can read"
    return
  fi
  while IFS= read -r line || [[ -n $line ]]; do
    number=$((number + 1))
    line=${line%$'\r'}
    [[ $line =~ [^[:space:]] && $line != \#* ]] || continue
    if [[ $head == no ]]; then
      if [[ $line != $'series\tfrom\topens_when\tsource' ]]; then
        echo "line $number has to name the columns: series, from, opens_when, source, with tabs between"
        return
      fi
      head=yes
      continue
    fi
    tabs=${line//[^$'\t']/}
    if [[ ${#tabs} != 3 || ! ${line%%$'\t'*} =~ $a_series || ! $(cut -f 2 <<<"$line") =~ $a_moment ]]; then
      echo "line $number is no series (with * at its end for all that begin so), its first moment as 2027-01-01T00:00:00Z, what opens it and who says so"
      return
    fi
    series=$((series + 1))
  done <"$1"
  ((series > 0)) || echo "it names no series"
}
problem=$(list_problem "$list")
[[ -z $problem ]] ||
  refuse "This machine has no list of the series that are kept shut, so nothing is answered: $list, $problem. The list is notes/platform/all-data/sealed.tsv of macanderson/ktrader-data, and terraform/live/lake/README.md says how it gets here."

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

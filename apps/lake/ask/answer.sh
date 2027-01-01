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
#   CLICKHOUSE_URL       ClickHouse's HTTP interface. http://127.0.0.1:8123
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
values=()
for part in "${field[@]:5}"; do
  # The dot keeps a line end at the end of a value, which the shell would take away.
  pair=$(decode "$part" && printf .) || refuse "A parameter of the request is no base64."
  pair=${pair%.}
  [[ $pair =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || refuse "A parameter is --param_<name>=<value>, and the question names it as {<name>:<type>}."
  values+=("$pair")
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
  refuse "This machine has no list of the series that are kept shut, so nothing is answered: $list, $problem. The list is notes/platform/all-data/sealed.tsv of macanderson/ktrader-data: terraform/live/lake/README.md, \"Who may ask\"."

login=
for name in author judge; do
  if [[ -r $logins/$name ]]; then
    login=$name
    break
  fi
done
[[ -n $login ]] ||
  refuse "The user $(id -un) of this machine has no login of the lake: it reads neither $logins/author nor $logins/judge. On the server: sudo lake ask."
# The question goes to ClickHouse's HTTP interface, where the server alone reads it, as the login and as
# nothing else. Never through ClickHouse's own client (decision of 1 January 2027, no ADR number: cloud
# session): that is a program for a person at the machine. It has options, commands and clauses of its own,
# and does them as this user, who reaches more than the login does.
#
# curl is given no word that the asker wrote: each lies in a file of its own.
say() { printf %s "$2" >"$work/$1"; }
percent() { printf %s "$1" | od --address-radix=n --format=x1 --output-duplicates | tr --delete ' \n' | sed 's/../%&/g'; }
say login "X-ClickHouse-User: $login
X-ClickHouse-Key: $(<"$logins/$login")"
say question "$sql"
form=(--form "query=<$work/question")
for pair in "${values[@]}"; do
  # ClickHouse reads a value as a field of TSV, so these three are written as it writes them. A list, a
  # tuple or a map it reads as SQL writes one, with the signs as they stand.
  value=${pair#*=}
  nested="[{][[:space:]]*${pair%%=*}[[:space:]]*:[[:space:]]*(Array|Tuple|Map)[[:space:]]*[(]"
  if [[ ! $sql =~ $nested ]]; then
    value=${value//\\/\\\\}
    value=${value//$'\t'/'\t'}
    value=${value//$'\n'/'\n'}
  fi
  file=value-${#form[@]}
  say "$file" "$value"
  form+=(--form "param_${pair%%=*}=<$work/$file")
done
say address "url = \"${CLICKHOUSE_URL:-http://127.0.0.1:8123}/?database=$database&default_format=$format&log_comment=$(percent "$purpose")\""

# The last line of curl's error output: the status, and the word that marks ClickHouse's message when a
# question fails after the first rows of its answer were sent.
status=0
curl --disable --config "$work/address" --proto '=http' --noproxy '*' --globoff --silent --show-error \
  --header "@$work/login" "${form[@]}" --write-out '%{stderr}\n%{http_code} %header{x-clickhouse-exception-tag}\n' \
  2>"$work/said" | head --bytes "$((limit + 1))" >"$work/answer" || status=$?
read -r code mark < <(tail --lines 1 "$work/said") || true

(($(stat --format %s "$work/answer") <= limit)) ||
  refuse "The answer is larger than $limit bytes. Ask for less: fewer columns, a shorter time, or sums in place of rows."
((status != 0)) || [[ $code != 200 ]] || give 0 "$work/answer"
if [[ $code != 200 && -s $work/answer ]]; then
  head --bytes 65536 "$work/answer" >"$work/error"
elif [[ $mark =~ ^[a-z]+$ ]]; then
  # Only the message: none of the rows that came before it.
  tail --bytes 65536 "$work/answer" | tr --delete '\r' | LC_ALL=C sed --quiet "/^$mark\$/,\$p" | sed "1d;/^[0-9]* $mark\$/,\$d" >"$work/error"
fi
[[ -s $work/error ]] || {
  echo "ClickHouse gave no whole answer:"
  sed '$d' "$work/said"
} >"$work/error"
give 1 "$work/error"

#!/bin/bash
# ktrader-lake-days: counts one finished UTC day of the lake against its raw files (`lake check`) and notes what
# came of it in /var/lib/ktrader-lake/days/<day>: when, `verified` or `differs`, and the check's last line. state.sh
# tells the app. Once an hour, the newest day first that nobody has counted, then the ones that differed.
#
# It reads a whole day of raw files again, which takes many minutes: one day a run, and behind everybody else.
# A day that was verified is not counted again when the program changes: the loader itself compares each file
# that it loads anew. The folder is on the small disk and stays when the machine is stopped.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
days=/var/lib/ktrader-lake/days
mkdir -p "$days"
first=${LAKE_SINCE:-2026-12-30}
# A day is counted from three hours after its end: a job brings the last of our bots' records until then.
newest=$(date --utc --date '27 hours ago' +%F)
pick() { # 1 for the days that differed when they were counted, a day ago or longer
  local day
  for ((back = 0; ; back++)); do
    day=$(date --utc --date "$newest -$back day" +%F)
    [[ ! $day < $first ]] || return 1
    if [[ ! -e $days/$day ]]; then
      [[ $1 == 1 ]] || { echo "$day" && return; }
    elif [[ $1 == 1 && $(cut -f 2 "$days/$day") == differs && -n $(find "$days/$day" -mmin +1440) ]]; then
      echo "$day" && return
    fi
  done
}
day=$(pick 0) || day=$(pick 1) || {
  echo "Every day from $first to $newest is counted."
  exit 0
}
code=0
said=$(nice --adjustment 15 lake check "$day" 2>&1) || code=$?
last=$(tail --lines 1 <<<"$said")
# 0: nothing differs. Of the other ends only this line says that the day was counted: apps/lake/check.go.
if ((code == 0)); then
  state=verified
elif [[ $last == "$day: "*" differ" || $last == "$day: no raw file"* ]]; then
  state=differs
else
  echo "$day could not be counted: $(tail --lines 5 <<<"$said")" >&2
  exit 1
fi
printf '%s\t%s\t%s\n' "$(date --utc +%FT%TZ)" "$state" "$last" >"$days/$day.new"
mv "$days/$day.new" "$days/$day"
echo "$said"

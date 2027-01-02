#!/bin/bash
# Tries ../wait.sh and ../heartbeat.sh with stand-ins for the program, `aws` and `systemctl`. Nothing leaves
# this machine. Run it: bash terraform/live/past/tests/scripts.sh
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
fail() {
  echo "$*" >&2
  exit 1
}
mkdir "$folder/bin" "$folder/settings" "$folder/is"
# What a walk is stands in $IS/<name>.ended, .updated and .unit.
cat >"$folder/bin/ktrader-past" <<'X'
#!/bin/bash
case $1 in
  ended) [[ -e $IS/$PAST_NAME.ended ]] ;;
  status) [[ -e $IS/$PAST_NAME.updated ]] && echo "{\"version\":1,\"trades\":5,\"updated\":\"$(<"$IS/$PAST_NAME.updated")\"}" ;;
esac
X
cat >"$folder/bin/systemctl" <<'X'
#!/bin/bash
name=${2#ktrader-past@}
state=$(<"$IS/$name.unit")
if [[ $* == *ActiveState* ]]; then echo "${state%/*}"; else echo "${state#*/}"; fi
X
cat >"$folder/bin/aws" <<'X'
#!/bin/bash
echo "$*" >>"$IS/calls"
X
chmod +x "$folder"/bin/*
export PATH="$folder/bin:$PATH" IS=$folder/is PAST_SETTINGS=$folder/settings
for name in one two; do
  printf '%s\n' "AWS_REGION=us-east-2" "PAST_DIR=$folder/$name" "PAST_NAME=$name" \
    "PAST_ONLY_CANDLES=$([[ $name == two ]] && echo yes || echo no)" \
    "PAST_AFTER=$([[ $name == two ]] && echo one)" >"$folder/settings/$name.env"
done

sent() { # What one run of the sign of life tells CloudWatch.
  : >"$IS/calls"
  bash "$here/heartbeat.sh" >"$folder/said"
  sed -n 's/^cloudwatch put-metric-data .*--namespace ktrader\/tape --metric-name \([A-Za-z]*\) --dimensions Node=past --value 1$/\1/p' "$IS/calls" | xargs
}
waits() ( # One start of a walk.
  set -a
  # shellcheck disable=SC1090 # Made above.
  . "$folder/settings/$1.env"
  PAST_ASK_AGAIN=0.1 timeout 10 bash "$here/wait.sh"
)

mkdir "$folder/one"
touch "$folder/one/past-1.tsv.zst"
waits one
[[ -e $folder/one/begun && ! -e $folder/one/past-1.tsv.zst ]] || fail "A start has to clear what a crash left, and to note when the walk began."
waits two &
second=$!
sleep 0.5
[[ ! -e $folder/two/begun ]] || fail "The second walk did not wait for the first."

echo active/running >"$IS/one.unit"
echo activating/start-pre >"$IS/two.unit"
[[ $(sent) == Heartbeat ]] || fail "A walk that began and one that waits for it are well."
touch --date "2 days ago" "$folder/one/begun"
[[ -z $(sent) ]] || fail "A walk that stored nothing for two days stands still."
grep -q "one has had no answer from Kalshi for 48 hours" "$folder/said" || fail "The log does not say what is wrong."
touch "$folder/one/answered"
[[ -z $(sent) ]] || fail "A walk for trades that gets answers and stored nothing for two days stands still."
grep -q "one gets answers and has stored nothing for 48 hours" "$folder/said" || fail "The log does not say what is wrong."
date --utc --date "1 hour ago" +%FT%TZ >"$IS/one.updated"
[[ $(sent) == Heartbeat ]] || fail "A walk that stored something an hour ago is well."
date --utc --date "2 days ago" +%FT%TZ >"$IS/one.updated"
[[ -z $(sent) ]] || fail "A walk whose last hour is two days old stands still."
date --utc +%FT%TZ >"$IS/one.updated"
for state in activating/auto-restart failed/failed inactive/dead; do
  echo "$state" >"$IS/one.unit"
  [[ -z $(sent) ]] || fail "A walk in the state $state must not look alive."
  grep -q "one does not run: $state" "$folder/said" || fail "The log does not say which walk does not run."
done

touch "$IS/one.ended"
wait "$second" || fail "The second walk did not begin when the first had ended."
[[ -e $folder/two/begun ]] || fail "The second walk has no time of its start."
echo active/running >"$IS/two.unit"
[[ $(sent) == Heartbeat ]] || fail "A walk that has ended is no fault, and the other one still runs."
# A day of candles that takes 30 hours.
date --utc --date "30 hours ago" +%FT%TZ | tee "$IS/two.updated" | xargs -I{} touch --date {} "$folder/two/begun"
touch --date "2 hours ago" "$folder/two/answered"
[[ $(sent) == Heartbeat ]] || fail "A walk for candles that gets answers and has been at one day for 30 hours is well."
touch --date "4 hours ago" "$folder/two/answered"
[[ -z $(sent) ]] || fail "Kalshi has not answered the walk for candles for four hours."
touch "$folder/two/answered"
date --utc --date "4 days ago" +%FT%TZ | tee "$IS/two.updated" | xargs -I{} touch --date {} "$folder/two/begun"
[[ -z $(sent) ]] || fail "A walk for candles that asks for four days and stores nothing stands still."
# A new start keeps both times.
touch "$folder/two/past-1.tsv.zst"
waits two
[[ -e $folder/two/answered && ! -e $folder/two/past-1.tsv.zst ]] || fail "A start has to keep the time of the last answer."
touch "$IS/two.ended"
echo inactive/dead >"$IS/two.unit"
[[ $(sent) == "Heartbeat Finished" ]] || fail "The end of all walks has to be told."
echo "The walks wait, tell how they are, and tell their end."

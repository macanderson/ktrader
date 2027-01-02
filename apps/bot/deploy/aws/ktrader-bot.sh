#!/bin/bash
# Runs the bot on its server in AWS. `ktrader-bot help` says how.
# docs/bot-on-aws.md has the steps in order. No secret is ever printed or
# written to the disk: the keys come from Parameter Store at every start and
# live in memory only.
set -euo pipefail

CODE=/opt/ktrader
HERE=$CODE/apps/bot/deploy/aws
PARAMETERS=/ktrader/bot
# CI puts an image here for every commit of main that has passed all checks, and for no other.
IMAGES=ghcr.io/macanderson/ktrader-bot
# With the parameter BOT_IMAGES the server takes them from a private registry instead, where
# they have ktrader's private package in them: docs/bot-private-package.md. The login to it is
# written here, into memory, and removed after each fetch.
LOGIN=/run/ktrader/registry-login
# What the bot is made of. A commit that changes nothing here is no new version.
PARTS=(apps/bot packages/contracts packages/core packages/db packages/feeds
  packages/kalshi packages/live packages/vault pnpm-lock.yaml)
PROBLEM=/run/ktrader/release-problem
# What a second bot may take while it waits for the lease, in MB. It is the sum of
# memory.test.mjs beside this file, for as many bots as the docs promise.
ROOM=980
# .github/checks/bot-releases.sh names a file of its own.
MEMORY_INFO=${MEMORY_INFO:-/proc/meminfo}
# What the owner was told already, and the messages that wait to be sent. systemd names
# the folder for the heartbeat. It is on the disk, so that a restart repeats nothing.
MESSAGES=${STATE_DIRECTORY:-/var/lib/ktrader-bot}

say() { echo "ktrader-bot: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

parameter() {
  aws ssm get-parameter --region "$REGION" --with-decryption \
    --name "$PARAMETERS/$1" --query Parameter.Value --output text
}

# The same for one that need not be there: empty when it is missing. Anything else
# that goes wrong stops the start, so that the bot never trades with the other key
# because AWS did not answer.
optional_parameter() {
  local why
  parameter "$1" 2>/dev/null && return
  why=$(parameter "$1" 2>&1 >/dev/null || true)
  [[ $why == *ParameterNotFound* ]] ||
    fail "$1 could not be read from Parameter Store."
}

# For a parameter of the private images, which most servers never had. Sets ANSWER, empty
# when it is not there. A file of the second name in $MESSAGES remembers that it was there:
# when Parameter Store does not answer, this ends with 1 where the file is, and else goes on
# with an empty answer, as on a server that never had it. Asked once and not for long,
# because a start or a move waits for the answer.
read_if_there() {
  local mark=$MESSAGES/$2 said
  ANSWER=""
  said=$(mktemp)
  if ANSWER=$(AWS_MAX_ATTEMPTS=1 aws ssm get-parameter --region "$REGION" \
    --cli-connect-timeout 5 --cli-read-timeout 10 --with-decryption \
    --name "$PARAMETERS/$1" --query Parameter.Value --output text 2>"$said"); then
    rm -f "$said"
    if ! { mkdir -p "$MESSAGES" && touch "$mark"; }; then say "$1 could not be remembered." >&2; fi
    return 0
  fi
  ANSWER=""
  if grep -q ParameterNotFound "$said"; then
    rm -f "$said" "$mark"
    return 0
  fi
  rm -f "$said"
  [[ ! -e $mark ]]
}

# An environment file has one line for each setting, and a PEM file has many.
one_line() {
  if [[ $1 == -----BEGIN* ]]; then base64 -w0 <<<"$1"; else echo "$1"; fi
}

# Called by systemd before every start.
secrets() {
  local file=/run/ktrader/bot-$1.env id key trade_id trade_key trade_subaccount bucket token="" database authority packages
  id=$(parameter KALSHI_API_KEY_ID)
  key=$(parameter KALSHI_PRIVATE_KEY)
  # The S3 bucket of the web app's documents, in the region of this server. With it the
  # token stays out of the file: a version that knows no bucket then refuses to start,
  # where with the token it would trade by the old books in the Blob store.
  bucket=$(optional_parameter DOCUMENTS_BUCKET)
  if [[ -z $bucket ]]; then token=$(parameter BLOB_READ_WRITE_TOKEN); fi
  database=$(parameter DATABASE_URL)
  # The certificate of the private authority behind our own Postgres. Neon needs none.
  authority=$(one_line "$(optional_parameter DATABASE_CA)")
  key=$(one_line "$key")
  # Another key for real orders, for whoever wants one.
  trade_id=$(optional_parameter KALSHI_TRADE_API_KEY_ID)
  trade_key=$(optional_parameter KALSHI_TRADE_PRIVATE_KEY)
  trade_key=$(one_line "$trade_key")
  # The subaccount that real money trades in. Empty: the main account.
  trade_subaccount=$(optional_parameter KALSHI_TRADE_SUBACCOUNT)
  # The packages of contract types. An image without them is not changed by it. A server
  # that had the setting does not start without an answer, and systemd tries again.
  read_if_there CONTRACT_PACKAGES contract-packages ||
    fail "CONTRACT_PACKAGES could not be read from Parameter Store."
  packages=$ANSWER
  umask 077
  mkdir -p "$(dirname "$file")"
  rm -f "$file"
  {
    echo "KALSHI_API_KEY_ID=$id"
    echo "KALSHI_PRIVATE_KEY=$key"
    echo "KALSHI_TRADE_API_KEY_ID=$trade_id"
    echo "KALSHI_TRADE_PRIVATE_KEY=$trade_key"
    echo "KALSHI_TRADE_SUBACCOUNT=$trade_subaccount"
    if [[ -n $bucket ]]; then
      echo "DOCUMENTS_BUCKET=$bucket"
      echo "AWS_REGION=$REGION"
    else
      echo "BLOB_READ_WRITE_TOKEN=$token"
    fi
    # In quotes, because a "#" would start a comment.
    echo "DATABASE_URL='$database'"
    if [[ -n $authority ]]; then echo "DATABASE_CA=$authority"; fi
    if [[ -n $packages ]]; then echo "CONTRACT_PACKAGES=$packages"; fi
  } >"$file"
  # 1000 is the user "node" in the container, which reads it. Nobody can change it.
  chown 1000:1000 "$file"
  chmod 400 "$file"
}

# Whether this place starts with the server. systemd notes it as this link. Asked
# itself, it can fail to answer, and that would look like a no.
is_enabled() { [[ -L /etc/systemd/system/multi-user.target.wants/ktrader-bot@$1.service ]]; }

# The place in use: the one that systemd starts with the server.
place() {
  if is_enabled b; then echo b; else echo a; fi
}

other_place() {
  if [[ $(place) == a ]]; then echo b; else echo a; fi
}

# The images are "a" and "b", one for each place, and "next", the newest version that
# is on this server. This says from which commit one of them was made.
commit_in() {
  docker image inspect --format '{{index .Config.Labels "commit"}}' "ktrader-bot:$1" 2>/dev/null || true
}

# The version of the private package in one of them, empty for a public image. Without the
# mark no private image was ever fetched here, and Docker is not asked.
package_in() {
  [[ -e $MESSAGES/private-images ]] || return 0
  docker image inspect --format '{{index .Config.Labels "package"}}' "ktrader-bot:$1" 2>/dev/null || true
}

# What follows the commit in a line for the owner.
package_words() {
  local package
  package=$(package_in "$1")
  [[ -z $package ]] || echo ", package $package"
}

build() {
  docker build -f "$CODE/apps/bot/deploy/Dockerfile" \
    --label "commit=$(git -C "$CODE" rev-parse HEAD)" -t ktrader-bot:next "$CODE"
}

# Puts "next" into a place that is not in use. The one that was there is gone after this.
fill() {
  docker tag ktrader-bot:next "ktrader-bot:$1"
  docker image prune -f >/dev/null
  # The layers of old builds are no images. Left alone, they fill the disk update by update.
  docker builder prune -f --filter until=168h >/dev/null ||
    say "the layers of old builds could not be removed. The update goes on."
}

setup() {
  command -v jq >/dev/null || dnf install -y jq
  install -m 755 "$HERE/ktrader-bot.sh" /usr/local/bin/ktrader-bot
  install -m 644 "$HERE/ktrader-bot@.service" \
    "$HERE/ktrader-bot-heartbeat.service" "$HERE/ktrader-bot-heartbeat.timer" \
    "$HERE/ktrader-bot-releases.service" "$HERE/ktrader-bot-releases.timer" \
    /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now ktrader-bot-heartbeat.timer ktrader-bot-releases.timer
}

# Whoever changes the version does it alone. The lock lasts until this process ends,
# also when it goes on as another script. "now" gives up when another one is at it.
take_turn() {
  # The keys are in this folder, so nobody else looks into it.
  install -d -m 700 /run/ktrader
  exec 9>/run/ktrader/release.lock
  if [[ ${1:-} == now ]]; then flock --nonblock 9 || return 1; else flock 9; fi
  # One that was cut off can have left these behind. Nobody else uses them now.
  docker rm -f ktrader-bot-release >/dev/null 2>&1 || true
  rm -rf "$LOGIN"
}

# Called by systemd once a minute. It tells AWS that both bots are alive, and stays
# silent when one is not: an alarm waits for that silence. See stack.yaml. It also sends
# the owner a message about what is new: apps/bot/deploy/aws/messages.mjs.
heartbeat() {
  local now news code=0
  now=$(place)
  # The same version as the bot, in a container of its own, so that it takes nothing
  # from the bot's memory. It ends with an error when a bot shows no sign of life.
  # --mount and not --volume: that one would make a folder in the place of a missing file.
  news=$(docker run --rm --interactive --name ktrader-bot-heartbeat \
    --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --log-driver none \
    --mount "type=bind,source=/run/ktrader/bot-$now.env,target=/run/ktrader/bot.env,readonly" \
    "ktrader-bot:$now" \
    node --env-file=/run/ktrader/bot.env --import tsx deploy/aws/heartbeat.mjs messages \
    < <(server_facts "$now")) || code=1
  # The sign of life comes first. Nothing about a message may keep it back.
  if ((code == 0)); then
    aws cloudwatch put-metric-data --region "$REGION" \
      --namespace ktrader/bot --metric-name Heartbeat --value 1 || code=1
  fi
  tell_owner "$news" || say "a message could not be sent. It is tried again in a minute." >&2
  # Last, because an address can take its time. The next look reads the answers.
  ask_health "$news" || say "the health of the jobs and the recorder could not be asked for." >&2
  return "$code"
}

# What only the server knows, and what the owner was told already.
server_facts() {
  local restarts health=/dev/null
  restarts=$(systemctl show --property NRestarts --value "ktrader-bot@$1" || true)
  [[ $restarts =~ ^[0-9]+$ ]] || restarts=0
  # Written in one step, so it is whole or not there.
  [[ -e $MESSAGES/health.json ]] && health=$MESSAGES/health.json
  jq -n --arg boot "$(cat /proc/sys/kernel/random/boot_id)" --arg place "$1" \
    --argjson restarts "$restarts" --arg memory "$(cat "$MESSAGES/memory.json" 2>/dev/null || true)" \
    --slurpfile health "$health" \
    '{memory: $memory, health: ($health[0] // null), server: {boot: $boot, place: $place, restarts: $restarts}}'
}

# Asks one health address and prints its status and what the owner may have to hear of.
# Status 0 stands for no answer. The rest are the settings of curl.
health_of() {
  local answer body
  answer=$(curl --silent --max-time 10 --max-filesize 2000000 --write-out '\n%{http_code}' "$@") || answer=$'\n0'
  body=$(jq -c '{ok, late, problems, news, recording, server: (.server | if . then {ok} else null end)}' \
    <<<"${answer%$'\n'*}" 2>/dev/null) || body=null
  jq -n --argjson status "$((10#${answer##*$'\n'}))" --argjson body "${body:-null}" '{status: $status, body: $body}'
}

# Asks a health address of the web app. The secret goes through the input and never into
# the list of processes, and curl follows no address that the answer names.
web_health() {
  printf 'Authorization: Bearer %s' "$2" | health_of --proto '=https' --header @- "$1"
}

# Whether a recorder records for good on this server. Then it is asked itself. Its trial is not.
records_here() { grep -qs '^RECORDER_DATA_DIR=.*/live$' /etc/ktrader/mode.env; }

# Every five minutes: how the scheduled jobs and the recorder are doing, how fast the bots
# are, and how far the server's clock is behind Kalshi's. The last two come from the
# answer of heartbeat.mjs. Without the address
# of the web app and the secret of its jobs in Parameter Store nobody asks the web app.
ask_health() {
  local address secret speed gap jobs=null recorder=null
  [[ -z $(find "$MESSAGES/health.json" -mmin -4.5 2>/dev/null) ]] || return 0
  address=$(optional_parameter WEB_ADDRESS) && secret=$(optional_parameter JOBS_SECRET) || return 1
  address=${address%/}
  if [[ -n $address && $address != https://* ]]; then
    say "WEB_ADDRESS in Parameter Store has to begin with https://, so the web app is not asked." >&2
    # The secret never goes there. To the owner it is an address that does not answer.
    address=""
    [[ -z $secret ]] || jobs='{"status":0,"body":null}'
  fi
  if [[ -n $address && -n $secret ]]; then
    jobs=$(web_health "$address/api/jobs/health" "$secret") || return 1
  fi
  if records_here; then
    recorder=$(health_of http://127.0.0.1:8787/health) || return 1
  elif [[ -n $address && $jobs != null ]]; then
    recorder=$(web_health "$address/api/recorder/health" "$secret") || return 1
    # Without an answer nobody knows. The message about the jobs says that the web app is away.
    [[ $(jq .status <<<"$recorder") != 0 ]] || recorder=null
  fi
  # A version of the bot that does not say these may answer something that is no JSON.
  speed=$(jq -c '.speed // null' <<<"$1" 2>/dev/null) || speed=null
  gap=$(jq -c '.clockGapMs // null' <<<"$1" 2>/dev/null) || gap=null
  mkdir -p "$MESSAGES" || return 1
  jq -n --argjson ts "$(date +%s)000" --argjson jobs "$jobs" --argjson recorder "$recorder" \
    --argjson speed "${speed:-null}" --argjson gap "${gap:-null}" \
    '{ts: $ts, jobs: $jobs, recorder: $recorder, speed: $speed, clockGapMs: $gap}' \
    >"$MESSAGES/health.part" || return 1
  mv "$MESSAGES/health.part" "$MESSAGES/health.json"
}

# Where messages go: the topic that the stack has made. Empty while the stack is older
# than that, or while nobody has opened the link in the first e-mail of AWS. AWS would
# throw away what is sent before then.
open_topic() {
  local topic count
  # Each stack names its own, so that both can live in one account. Only the recorder's has a bucket.
  topic=$(
    [[ -z ${BUCKET:-} ]] || PARAMETERS=/ktrader/recorder
    optional_parameter ALARM_TOPIC
  ) || return 1
  [[ -n $topic ]] || return 0
  count=$(aws sns get-topic-attributes --region "$REGION" --topic-arn "$topic" \
    --query Attributes.SubscriptionsConfirmed --output text) || return 1
  if [[ $count != 0 ]]; then echo "$topic"; fi
}

# Sends what is new. A message is on the disk before the memory says that it was told, and
# it leaves the disk once AWS has it. So nothing is lost when this is cut off or AWS does
# not answer, and the next minute goes on from there.
tell_owner() {
  local news=$1 topic="" file
  # A version from before there were messages says something else.
  jq -e 'type == "object" and has("memory")' <<<"$news" >/dev/null 2>&1 || news=""
  mkdir -p "$MESSAGES/waiting" || return 1
  if [[ -n $news ]] && jq -e '.messages | length > 0' <<<"$news" >/dev/null ||
    [[ -n $(ls "$MESSAGES/waiting") ]]; then
    topic=$(open_topic) || return 1
    # Nothing is remembered, so it is told once there is somebody to tell.
    if [[ -z $topic ]]; then
      say "there is something to tell the owner, and no confirmed e-mail address: docs/bot-on-aws.md."
      return 0
    fi
  fi
  if [[ -n $news ]]; then
    while read -r message; do
      file=$MESSAGES/waiting/$(jq -r .id <<<"$message")
      echo "$message" >"$file.part" || return 1
      mv "$file.part" "$file.json" || return 1
    done < <(jq -c '.messages[]' <<<"$news")
    jq -c .memory <<<"$news" >"$MESSAGES/memory.part" || return 1
    mv "$MESSAGES/memory.part" "$MESSAGES/memory.json" || return 1
  fi
  for file in "$MESSAGES"/waiting/*.json; do
    [[ -e $file ]] || continue
    send "$topic" "$(jq -r .subject "$file")" "$(jq -r .text "$file")" || return 1
    rm "$file"
  done
}

send() {
  aws sns publish --region "$REGION" --topic-arn "$1" --subject "$2" --message "$3" >/dev/null || return 1
  say "sent the owner a message: $2"
}

pid_of() { systemctl show --property MainPID --value "ktrader-bot@$1"; }

# "active" while it runs, "activating" while it ends and starts again and again,
# "failed" after wrong settings, and "inactive" after somebody has stopped it.
state_of() { systemctl show --property ActiveState --value "ktrader-bot@$1"; }

# Which of the two bots in this place, "paper" and "real", have read their books
# since then. Each of them says so, because it holds the lease or waits for it: the texts
# of `takeOver` in apps/bot/src/trader.ts. Every other bot of the list says the same with
# its name in front (`prefixOf` in apps/bot/src/start.ts), and is not counted.
ready_sides() {
  journalctl --unit "ktrader-bot@$1" --since "@$2" --output cat |
    jq -rR 'fromjson? | objects | select(.event == "lease_taken" or .event == "lease_waiting")
      | .message
      | if startswith("Real money: ") then "real"
        elif startswith("Took the lease.") or startswith("Another process trades.") then "paper"
        else empty end' |
    sort -u | paste -sd ' ' -
}

# True once both bots in this place are ready and have then stayed up for a while. By
# then they have heard enough prices to know their odds, so they miss no decision when
# they take over.
comes_up() {
  local since=$2 pid
  for _ in {1..90}; do
    if [[ $(ready_sides "$1" "$since") == "paper real" ]]; then
      pid=$(pid_of "$1")
      sleep 45
      [[ $pid != 0 && $(pid_of "$1") == "$pid" ]]
      return
    fi
    sleep 1
  done
  return 1
}

# True when both bots trade in a process that started then or later. It takes up to
# three minutes to find out: apps/bot/src/release.ts. 3 when they do not.
trades() { tell trades "${1}000" </dev/null; }

# Ends the version in use and starts the one in the other place. That one starts first
# and waits for the lease, so that nothing that cuts this off leaves nobody to trade.
put_back() {
  local bad good
  bad=$(place)
  good=$(other_place)
  systemctl start "ktrader-bot@$good" || true
  systemctl enable "ktrader-bot@$good" || true
  systemctl disable "ktrader-bot@$bad" || true
  systemctl stop "ktrader-bot@$bad" || true
}

# Whether the version in use trades since then. 2 when it does not: then the other one
# was started again. 3 when nobody can tell, because the store does not answer.
settle() {
  local code=0
  trades "$1" || code=$?
  if ((code == 0)); then return 0; fi
  if ((code != 3)); then return 3; fi
  # Somebody has stopped it by hand meanwhile. The version is in its place, and stays stopped.
  if [[ $(state_of "$(place)") == inactive ]]; then return 0; fi
  put_back
  return 2
}

# Whether a second bot fits beside everything that runs, in memory and swap. Without room
# the kernel ends the process that learns, and then maybe the bot that trades. The sign of
# life takes its memory for some seconds only, so this looks for a minute.
has_room() {
  local free
  for _ in {1..7}; do
    free=$(awk '/^(MemAvailable|SwapFree):/ { sum += $2 } END { print int(sum / 1024) }' "$MEMORY_INFO")
    ((free < ROOM)) || return 0
    sleep 10
  done
  say "a second bot needs $ROOM MB for a minute or two, and $free MB are free." >&2
  return 1
}

# Starts the version in the place that is not in use and moves the trading there.
# 1 when it did not come up, and 4 when there was no room to start it: then the old one has
# never stopped trading. 2 and 3 as in "settle".
change_over() {
  local old new since second
  old=$(place)
  new=$(other_place)
  has_room || return 4
  since=$(date +%s)
  if ! systemctl start "ktrader-bot@$new" || ! comes_up "$new" "$since"; then
    systemctl stop "ktrader-bot@$new" || true
    return 1
  fi
  # The bot decides when a minute begins. The lease changes hands between two decisions.
  for _ in {1..60}; do
    second=$(date +%-S)
    ((second < 10 || second > 35)) || break
    sleep 1
  done
  if ! systemctl enable "ktrader-bot@$new"; then
    systemctl stop "ktrader-bot@$new" || true
    return 1
  fi
  systemctl disable "ktrader-bot@$old" || true
  # The old one gives the lease back, and the new one takes it within some seconds.
  systemctl stop "ktrader-bot@$old" ||
    say "the old version did not end cleanly. The new one takes over when its lease runs out." >&2
  settle "$since"
}

# What the owner reads about a move that did not work: the answer of change_over.
why_not() {
  case $1 in
  2) echo "The other version started, but it did not trade. The one from before was started again, and nothing was traded for some minutes." ;;
  3) echo "The other version has started. Nobody can tell yet whether it trades, because file storage does not answer." ;;
  4) echo "The server has too little free memory to run two versions at once, so the other one was not started. The one that trades never stopped. Try it again. If it happens again, see \"How much memory it has\" in docs/bot-on-aws.md." ;;
  *) echo "The other version did not start, so the one that trades never stopped." ;;
  esac
}

# Whoever has the lock knows that nobody is at a move. So what still runs in the other
# place was left there by a move that was cut off. It could take the lease one day.
clear_other() {
  local other state
  # Never the only one that runs.
  [[ $(state_of "$(place)") == active ]] || return 0
  other=$(other_place)
  state=$(state_of "$other")
  if [[ $state != inactive && $state != failed ]] || is_enabled "$other"; then
    say "ending the version in place $other, which a move has left behind."
    systemctl disable "ktrader-bot@$other" || true
    systemctl stop "ktrader-bot@$other" || true
  fi
}

# True when both commits make the same bot.
same() { git -C "$CODE" diff --quiet "$1" "$2" -- "${PARTS[@]}"; }

# True when the first version of the package is later than the second. A public image has
# none, which is the earliest. "~" puts 1.0.0-rc before 1.0.0.
later_package() {
  [[ $1 != "$2" && $(printf '%s\n%s\n' "${2/-/\~}" "${1/-/\~}" | sort -V | tail -1) == "${1/-/\~}" ]]
}

# True when the first is a later version than the second: other code of the bot on a later
# commit, or the same code with a later package. The packages may be left out for public images.
is_newer() {
  [[ -n $1 && -n $2 ]] || return 1
  if [[ $1 == "$2" ]] || same "$1" "$2"; then
    later_package "${3:-}" "${4:-}"
  else
    git -C "$CODE" merge-base --is-ancestor "$2" "$1"
  fi
}

# True when both bots trade what this commit makes, with the package that an update to it
# would bring (the second argument), so the update would only stop them for some seconds.
# When anybody has doubts, the answer is no: a needless move does less harm than a missing one.
already_trades() {
  local current
  current=$(commit_in "$(place)")
  [[ -n $current ]] && same "$1" "$current" && [[ $(package_in "$(place)") == "${2:-}" ]] &&
    # One that was stopped by hand would only be waited for.
    [[ $(state_of "$(place)") == active ]] && trades 0
}

# Fetches the image that CI made of this commit, as "next". 1 when there is none,
# 2 when GitHub does not hand it out, 3 when it does not answer.
fetch_image() {
  local image=$IMAGES:$1 why
  if ! why=$(docker pull --quiet "$image" 2>&1); then
    case $why in
    *denied* | *unauthorized*) return 2 ;;
    *"manifest unknown"* | *"not found"*) return 1 ;;
    *)
      say "$why" >&2
      return 3
      ;;
    esac
  fi
  if [[ $(docker image inspect --format '{{index .Config.Labels "commit"}}' "$image") != "$1" ]]; then
    say "the image of $1 was made from another commit, so it is not used." >&2
    docker rmi "$image" >/dev/null
    return 1
  fi
  docker tag "$image" ktrader-bot:next
  # Only this name goes. The image itself is "next" now.
  docker rmi "$image" >/dev/null
  docker image prune -f >/dev/null
}

# Sets PRIVATE to the address of the private registry's repository, or to nothing when the
# server takes the public images. Ends with 1 when Parameter Store does not say and an
# address was there before, and then nothing is fetched. Asks once in a process.
PRIVATE="" PRIVATE_ASKED=""
bot_images() {
  # shellcheck source=/dev/null
  [[ -n ${REGION:-} || ! -r /etc/ktrader/aws.conf ]] || . /etc/ktrader/aws.conf
  if [[ -z $PRIVATE_ASKED ]]; then
    PRIVATE_ASKED=0
    if [[ -n ${REGION:-} ]]; then
      read_if_there BOT_IMAGES bot-images || PRIVATE_ASKED=1
      PRIVATE=$ANSWER
    fi
  fi
  return "$PRIVATE_ASKED"
}

# The images in the private repository, one a line, the highest version of the package first
# and of one version the newest push first: the first 12 characters of the commit, the version
# of the package and the digest. The release names each one
# <version>-<commit>-<run>-<attempt> (.github/workflows/release.yml of ktrader-contracts).
# 2 when the registry says no, 3 when it does not answer, 4 for an address that is none.
private_list() {
  local host=${1%%/*} name=${1#*/} region answer why=/run/ktrader/registry-error
  [[ $1 == */* && $host =~ ^[a-z0-9.-]+\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com$ ]] || {
    say "BOT_IMAGES in Parameter Store is not the address of a repository on AWS." >&2
    return 4
  }
  region=${BASH_REMATCH[1]}
  if ! answer=$(aws ecr describe-images --region "$region" --repository-name "$name" --output json 2>"$why"); then
    say "$(<"$why")" >&2
    grep -qE 'Denied|NotFound|Unrecognized|ExpiredToken' "$why" && return 2
    return 3
  fi
  jq -r '.imageDetails | sort_by(.imagePushedAt) | reverse[] | .imageDigest as $digest
    | (.imageTags // [])[]
    | capture("^(?<version>[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?)-(?<commit>[0-9a-f]{12})[0-9a-f]*-[0-9]+-[0-9]+$")
    | "\(.commit) \(.version) \($digest)"' <<<"$answer" |
    awk '{ version = $2; sub(/-/, "~", version); print version, $0 }' |
    sort -s -k1,1Vr | cut -d' ' -f2- || return 3
}

# The list of private_list without the images that had the wrong labels once.
usable() {
  if [[ -s $MESSAGES/bad-images ]]; then
    grep -vFf "$MESSAGES/bad-images" <<<"$1" || true
  else
    echo "$1"
  fi
}

# The first of the list that is of a commit on main which makes the same bot as $1: its
# full hash, the version of the package and the digest. So the highest version there is.
release_of_code() {
  local commit version digest
  while read -r commit version digest; do
    # Also passes over the empty line of an empty list.
    if ! git -C "$CODE" cat-file -e "$commit^{commit}" 2>/dev/null; then continue; fi
    if same "$commit" "$1" && git -C "$CODE" merge-base --is-ancestor "$commit" origin/main; then
      echo "$(git -C "$CODE" rev-parse "$commit") $version $digest"
      return
    fi
  done <<<"$2"
  return 1
}

sign_out() {
  [[ -d $LOGIN ]] || return 0
  docker --config "$LOGIN" logout "$1" >/dev/null 2>&1 || true
  rm -rf "$LOGIN"
}

# Fetches one image of the private registry by its digest, as "next", when both of its labels
# say what its name says. 1 when it is not there or not that, 2 when the registry says no,
# 3 when it does not answer. Called where "set -e" does not hold, so each step is checked.
fetch_private() {
  local repository=$1 commit=$2 version=$3 image=$1@$4 host=${1%%/*} region why code=0
  region=${host#*.dkr.ecr.}
  region=${region%.amazonaws.com}
  # The mark comes first: from here on a private image can be on this server.
  mkdir -p "$MESSAGES" && touch "$MESSAGES/private-images" || return 3
  rm -rf "$LOGIN" && install -d -m 700 "$LOGIN" || return 3
  trap 'rm -rf "$LOGIN"' EXIT
  if ! aws ecr get-login-password --region "$region" |
    docker --config "$LOGIN" login --username AWS --password-stdin "$host" >/dev/null; then
    code=2
  elif ! why=$(docker --config "$LOGIN" pull --quiet "$image" 2>&1); then
    say "$why" >&2
    case $why in
    *denied* | *unauthorized* | *"no basic auth"*) code=2 ;;
    *"manifest unknown"* | *"not found"*) code=1 ;;
    *) code=3 ;;
    esac
  fi
  sign_out "$host"
  ((code == 0)) || return "$code"
  local has_commit has_version
  has_commit=$(docker image inspect --format '{{index .Config.Labels "commit"}}' "$image") || return 3
  has_version=$(docker image inspect --format '{{index .Config.Labels "package"}}' "$image") || return 3
  if [[ $has_commit != "$commit" || $has_version != "$version" ]]; then
    say "the private image of $commit with package $version does not have both labels as its name says, so it is not used." >&2
    # Its digest says what it holds, so it is not fetched again.
    echo "${image##*@}" >>"$MESSAGES/bad-images"
    docker rmi "$image" >/dev/null || true
    return 1
  fi
  docker tag "$image" ktrader-bot:next || return 3
  # Tidying. A failure here must not read as "this image cannot be used".
  docker rmi "$image" >/dev/null || true
  docker image prune -f >/dev/null || true
}

# Fetches the highest private image of one commit. 1 when there is none, else as fetch_private.
fetch_private_of() {
  local images version digest
  images=$(private_list "$1") || return
  read -r _ version digest < <(usable "$images" | grep -m1 "^${2:0:12} ") || return 1
  fetch_private "$1" "$2" "$version" "$digest"
}

# As the loop of fetch_newest, for the private registry: what is on main, from the newest
# commit down, as far as the code of the bot that trades. A release comes long after its
# commit, and can be of a commit that changed nothing about the bot, so this looks further
# than the public one and goes on below the newest commit that makes the same bot. Of the
# releases of one code the highest version counts, on whichever commit it is.
# Ends as private_list and fetch_private do, and with 5 when an image that would be newer
# than all that is here had the wrong labels.
newest_private() {
  local repository=$1 current=$2 next=$3 all images mine theirs commit best version digest
  local reached="" offered="" here code=0
  all=$(private_list "$repository") || return
  images=$(usable "$all")
  mine=$(package_in "$(place)")
  theirs=$(package_in next)
  for commit in $(git -C "$CODE" rev-list --first-parent --max-count=500 origin/main); do
    here=""
    if [[ -n $next ]] && same "$commit" "$next"; then offered=yes; fi
    if same "$commit" "$current"; then
      # Where main comes to the code that trades, all releases of that code are looked at:
      # one can be on a commit that the walk does not get to, behind a change and its undoing.
      [[ -n $reached ]] || here=yes
      # main has come back to the code that trades, without the code that is ready on the
      # way: that was taken back.
      if [[ -z $reached$offered && -n $next ]] && is_newer "$next" "$current"; then
        docker tag "ktrader-bot:$(place)" ktrader-bot:next
        next=$current
        theirs=$mine
      fi
      reached=yes
    elif [[ -n $reached ]]; then
      break
    fi
    while [[ -n $here ]] || grep -q "^${commit:0:12} " <<<"$images"; do
      read -r best version digest < <(release_of_code "$commit" "$images") || break
      # "next" has this code already, and no lower version.
      if [[ -n $next ]] && same "$best" "$next" && ! later_package "$version" "$theirs"; then break 2; fi
      if is_newer "$best" "$current" "$version" "$mine"; then
        code=0
        fetch_private "$repository" "$best" "$version" "$digest" || code=$?
        ((code == 1)) || break 2
      fi
      # This one cannot be used, or its commit is older than what trades. Another one of
      # the same code may be on a later commit.
      images=$(grep -vF "$digest" <<<"$images" || true)
    done
  done
  ((code <= 1)) || return "$code"
  next=$(commit_in next)
  theirs=$(package_in next)
  while read -r commit version digest; do
    if grep -qsxF "$digest" "$MESSAGES/bad-images" &&
      git -C "$CODE" cat-file -e "$commit^{commit}" 2>/dev/null &&
      is_newer "$commit" "$current" "$version" "$mine" &&
      ! is_newer "$next" "$commit" "$theirs" "$version" &&
      # Released again with its labels, it is here.
      ! { [[ $theirs == "$version" ]] && same "$next" "$commit"; }; then
      return 5
    fi
  done <<<"$all"
}

# The newest version that has passed all checks. CI needs some minutes for each
# commit, so the newest commit often has no image yet, and an older one has.
fetch_newest() {
  local current next commit code why=""
  current=$(commit_in "$(place)")
  next=$(commit_in next)
  if ! git -C "$CODE" fetch --quiet origin main; then
    why="The server does not reach GitHub, so there may be a newer version. It tries again every minute."
  elif ! bot_images; then
    why="Parameter Store does not say where new versions are, so none is fetched. The server tries again every minute."
  elif [[ -n $PRIVATE ]]; then
    code=0
    newest_private "$PRIVATE" "$current" "$next" || code=$?
    case $code in
    0 | 1) ;;
    2) why="The private registry does not let the server in, so no new version is fetched. docs/bot-private-package.md says what to check." ;;
    5) why="A new version in the private registry does not carry the labels that its name says, so it is not used. Release it again: docs/bot-private-package.md." ;;
    4) why="BOT_IMAGES in Parameter Store is not the address of a registry, so no new version is fetched. docs/bot-private-package.md has the command that sets it." ;;
    *) why="A new version could not be fetched from the private registry. The server tries again every minute. docs/bot-on-aws.md says how to find out why." ;;
    esac
  else
    for commit in $(git -C "$CODE" rev-list --first-parent --max-count=20 "$current..origin/main"); do
      if same "$commit" "$current"; then
        # Nothing is newer than what trades. What was fetched before that has been taken back.
        if is_newer "$next" "$current"; then
          docker tag "ktrader-bot:$(place)" ktrader-bot:next
        fi
        break
      fi
      if [[ -n $next ]] && same "$commit" "$next"; then break; fi
      code=0
      fetch_image "$commit" || code=$?
      case $code in
      0) break ;;
      1) ;; # This one has not passed yet. The one before it may have.
      2)
        why="GitHub does not hand out the new versions. Open the package ktrader-bot on GitHub, then Package settings, and make it public."
        break
        ;;
      *)
        why="A new version could not be fetched. The server tries again every minute. docs/bot-on-aws.md says how to find out why."
        break
        ;;
      esac
    done
  fi
  if [[ -n $why ]]; then echo "$why" >"$PROBLEM"; else rm -f "$PROBLEM"; fi
}

# A version for the Bot page: the commit, and the package when the image has one.
version() {
  jq -n --arg commit "$1" --arg package "${2:-}" --argjson ts "$(git -C "$CODE" show -s --format=%ct "$1")000" \
    '{commit: $commit, ts: $ts} + (if $package == "" then {} else {package: $package} end)'
}

# What this server has, for the Bot page and for the message about a new version, which names
# all that changed. 300 changes are days of work on main, and still fit into one argument of
# jq: above 128 KB Linux starts no program, and then no bot could be moved any more.
facts() {
  local current next other ready=null previous=null mine theirs old
  current=$(commit_in "$(place)")
  next=$(commit_in next)
  other=$(commit_in "$(other_place)")
  mine=$(package_in "$(place)")
  theirs=$(package_in next)
  old=$(package_in "$(other_place)")
  if is_newer "$next" "$current" "$theirs" "$mine"; then
    ready=$(
      {
        version "$next" "$theirs"
        git -C "$CODE" log --first-parent --max-count=300 --format=%s "$current..$next" -- "${PARTS[@]}" |
          jq -R . | jq -s '{changes: .}'
        git -C "$CODE" rev-list --first-parent --count "$current..$next" -- "${PARTS[@]}" |
          jq '{count: .}'
      } | jq -s add
    )
  fi
  if is_newer "$current" "$other" "$mine" "$old"; then previous=$(version "$other" "$old"); fi
  jq -n --argjson current "$(version "$current" "$mine")" --argjson ready "$ready" \
    --argjson previous "$previous" --arg own "$next" \
    --arg problem "$(cat "$PROBLEM" 2>/dev/null || true)" \
    '{current: $current, ready: $ready, previous: $previous, own: $own,
      problem: (if $problem == "" then null else $problem end)}'
}

# Writes for the Bot page and reads what the owner asked for there: apps/bot/src/release.ts.
# "next" does it, because it knows its own strategies, and an older version may not know how.
tell() {
  docker run --rm --interactive --name ktrader-bot-release \
    --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --cpu-shares 128 --log-driver none \
    --mount "type=bind,source=/run/ktrader/bot-$(place).env,target=/run/ktrader/bot.env,readonly" \
    ktrader-bot:next \
    node --env-file=/run/ktrader/bot.env --import tsx src/release.ts "$@"
}

# Says on the page how a move went, from the answer of change_over or settle.
conclude() {
  local id=$1 code=$2
  case $code in
  0)
    tell finish "$id" </dev/null
    say "moved. Look at it with: ktrader-bot status"
    ;;
  # The page goes on saying that the move is under way, and the next look brings it to its end.
  3) fail "$(why_not 3)" ;;
  *)
    tell fail "$id" "$(why_not "$code")" </dev/null
    fail "$(why_not "$code") Look at: journalctl -u ktrader-bot@$(other_place) -n 50"
    ;;
  esac
}

# Moves the trading to the version in the other place.
end_move() {
  local code=0
  change_over || code=$?
  conclude "$1" "$code"
}

# Called by systemd once a minute. It fetches new versions and moves the bot to one of
# them only when the owner has asked for it on the Bot page.
releases() {
  local step kind commit id package before code
  # A move ends with another look, and so does a new version.
  for _ in 1 2 3; do
    clear_other
    if ! step=$(facts | tell look); then
      # When it is the newest version that cannot do this, the one that mends it has to get here.
      fetch_newest
      fail "the page could not be told what is here."
    fi
    # The package stands on a line of its own, which an older script does not read.
    package=""
    { read -r kind commit id && read -r package; } <<<"$step" || true
    case $kind in
    move)
      # An older version of the page program names no package: then it is the other place,
      # unless the commit is also what "next" holds.
      if [[ $commit == "$(commit_in "$(other_place)")" ]] &&
        [[ $package == "$(package_in "$(other_place)")" || (-z $package && $commit != "$(commit_in next)") ]]; then
        # Its image is still there. This script stays: it is the newer one.
        end_move "$id"
      else
        git -C "$CODE" checkout --quiet --detach "$commit"
        exec bash "$HERE/ktrader-bot.sh" finish-move "$id"
      fi
      ;;
    finish)
      # The move was cut off after the change, so nobody has seen yet whether it trades.
      code=0
      settle 0 || code=$?
      conclude "$id" "$code"
      ;;
    *)
      before="$(commit_in next) $(package_in next)"
      fetch_newest
      # Something new is told at once, everything else a minute later.
      [[ "$(commit_in next) $(package_in next)" != "$before" ]] || return 0
      ;;
    esac
  done
}

# What has to be true after an update, also after one that failed: one place runs, both
# bots trade, every line of the signal log is as it was written, and the recorder of this
# server is well. Each says so itself, and one that is wrong does not hide the next.
check() {
  local now other left answer is_free="" ended=0 code=0
  # One check at a time: a second one waits, because each takes memory from the bot's server.
  # The container's client holds this lock too, so a check that was cut off keeps it while it reads.
  install -d -m 700 /run/ktrader
  exec 8>/run/ktrader/check.lock
  flock --nonblock 8 || {
    say "another check is under way. This one starts after it."
    flock 8
  }
  # A move would be seen half way. The look for new versions has the lock for some seconds
  # of each minute, and a move has it for longer. It is free again before the long part,
  # so that a click on the Bot page does not wait for it.
  for _ in {1..10}; do
    if take_turn now; then is_free=yes && break; fi
    sleep 3
  done
  [[ -n $is_free ]] || fail "the version is changing right now. Try it again in some minutes."
  now=$(place)
  other=$(other_place)
  left=$(state_of "$other")
  if [[ $(state_of "$now") != active ]]; then
    say "WRONG: the bot in place $now does not run." && code=1
  elif [[ $left != inactive && $left != failed ]]; then
    say "WRONG: a second bot runs in place $other." && code=1
  else
    say "one bot runs, in place $now, commit $(commit_in "$now")$(package_words "$now")."
  fi
  if trades 0; then
    say "the bot on paper and the one with real money hold their leases."
  else
    say "WRONG: not both bots were seen trading." && code=1
  fi
  exec 9>&-
  # One whose client was killed can have left this behind. Nobody else uses it now.
  docker rm -f ktrader-bot-check >/dev/null 2>&1 || true
  # It reads every line and writes only checkpoints. In the version that trades.
  docker run --rm --name ktrader-bot-check \
    --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --cpu-shares 128 --log-driver none \
    --mount "type=bind,source=/run/ktrader/bot-$now.env,target=/run/ktrader/bot.env,readonly" \
    "ktrader-bot:$now" \
    node --env-file=/run/ktrader/bot.env --import tsx src/check-log.ts || ended=$?
  # 1 is the answer of check-log.ts. Any other number comes from Docker, Node or the kernel.
  case $ended in
  0) ;;
  1) say "WRONG: the signal log does not add up, or it could not be read." && code=1 ;;
  *) say "WRONG: the signal log was not read to its end, so nobody can tell whether it adds up. Its container ended with $ended." && code=1 ;;
  esac
  if records_here; then
    answer=$(health_of http://127.0.0.1:8787/health) || answer=null
    if jq -e '.status == 200 and .body.ok == true' <<<"$answer" >/dev/null; then
      say "the recorder is well."
    else
      say "WRONG: the recorder is not well: $(jq -c . <<<"$answer")" && code=1
    fi
  fi
  return "$code"
}

case "${1:-help}" in
install)
  take_turn
  setup
  build
  fill a
  systemctl enable ktrader-bot@a
  # Without its keys it tries again every few seconds, so they may also come later.
  systemctl start --no-block ktrader-bot@a
  say "started. Look at it with: ktrader-bot status"
  ;;
start)
  systemctl enable --now "ktrader-bot@$(place)"
  say "started. Look at it with: ktrader-bot status"
  ;;
restart)
  systemctl restart "ktrader-bot@$(place)"
  say "started again with the keys that are in Parameter Store now."
  ;;
stop)
  # The place stays enabled, so the bot is back after the server starts again.
  systemctl stop ktrader-bot@a ktrader-bot@b
  say "stopped. What waited is canceled, and positions are held to their results."
  ;;
update)
  commit=${2:-}
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "give the full hash of a commit on main."
  git -C "$CODE" fetch origin main
  git -C "$CODE" merge-base --is-ancestor "$commit" origin/main ||
    fail "$commit is not on main."
  take_turn
  bot_images || fail "Parameter Store did not answer. Nothing was changed."
  package=""
  if [[ -n $PRIVATE ]]; then
    images=$(private_list "$PRIVATE") || fail "the private registry could not be asked. Nothing was changed."
    images=$(usable "$images")
    if ! read -r _ package _ < <(grep -m1 "^${commit:0:12} " <<<"$images"); then
      # The Bot page names the commit of the web app, which mostly has no release of its own.
      read -r released package _ < <(release_of_code "$commit" "$images") ||
        fail "there is no private image of $commit, and a server with BOT_IMAGES builds none. Nothing was changed. docs/bot-private-package.md says how one is released."
      say "$commit has no private image. $released makes the same bot, so that one is taken."
      commit=$released
    fi
    # The script of the commit takes over, and one from before would install the public image.
    [[ $(git -C "$CODE" show "$commit:apps/bot/deploy/aws/ktrader-bot.sh" 2>/dev/null) == *BOT_IMAGES* ]] ||
      fail "$commit is from before the private images, and its script would install the public one. Nothing was changed."
  fi
  # Somebody else may have made the same update while this one waited for its turn.
  if already_trades "$commit" "$package"; then
    say "nothing to do. Both bots already trade this version."
    exit 0
  fi
  git -C "$CODE" checkout --detach "$commit"
  # The new script takes over from here. The old bot trades until the new one is ready.
  exec bash "$HERE/ktrader-bot.sh" finish-update
  ;;
finish-update)
  # An older script came here without a lock.
  [[ -e /proc/self/fd/9 ]] || take_turn
  setup
  new=$(other_place)
  systemctl stop "ktrader-bot@$new"
  bot_images || fail "Parameter Store did not answer. The one that trades never stopped."
  if [[ -n $PRIVATE ]]; then
    # An image that the server builds has no package.
    fetch_private_of "$PRIVATE" "$(git -C "$CODE" rev-parse HEAD)" ||
      fail "the private image of this version could not be fetched, and a server with BOT_IMAGES builds none. The one that trades never stopped."
  else
    # What CI has tested, when it has. This server is slow at building.
    fetch_image "$(git -C "$CODE" rev-parse HEAD)" || build ||
      fail "this version could not be fetched or built. The one that trades never stopped."
  fi
  fill "$new"
  code=0
  change_over || code=$?
  ((code == 0)) || fail "$(why_not "$code") Look at: journalctl -u ktrader-bot@$new -n 50"
  say "updated. Look at it with: ktrader-bot status"
  ;;
finish-move)
  setup
  new=$(other_place)
  systemctl stop "ktrader-bot@$new"
  fill "$new"
  end_move "${2:-}"
  ;;
releases)
  take_turn now || exit 0
  releases
  ;;
run)
  shift
  now=$(place)
  # In the version that trades, so it writes only what that bot reads.
  docker run --rm --name ktrader-bot-run \
    --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --cpu-shares 128 --log-driver none \
    --mount "type=bind,source=/run/ktrader/bot-$now.env,target=/run/ktrader/bot.env,readonly" \
    "ktrader-bot:$now" \
    node --env-file=/run/ktrader/bot.env --import tsx src/run-command.ts "$@"
  ;;
secrets)
  [[ ${2:-} == [ab] ]] || fail "say which place: a or b."
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  secrets "$2"
  ;;
heartbeat)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  heartbeat
  ;;
message)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  topic=$(open_topic) || fail "AWS did not answer. Try it again."
  [[ -n $topic ]] ||
    fail "no confirmed e-mail address. Update the stack with it, and open the link that AWS sends there: docs/bot-on-aws.md."
  send "$topic" "ktrader: a message to try it out" \
    "Messages from the bot's server arrive. This one was asked for with \"ktrader-bot message\"." ||
    fail "AWS did not take the message."
  ;;
check)
  check || fail "not all is as it should be. The lines that begin with WRONG say what."
  say "all is as it should be."
  ;;
status)
  now=$(place)
  say "commit $(commit_in "$now")$(package_words "$now")"
  say "commit $(commit_in next)$(package_words next) is the newest one here. The Bot page has the button."
  say "$(systemctl is-active "ktrader-bot@$now" || true) in place $now"
  journalctl --unit "ktrader-bot@$now" --lines 20 --output cat --no-pager
  ;;
*)
  cat <<HELP
ktrader-bot status             which version runs, and its last lines
ktrader-bot check              after an update: one bot trades, its whole signal log adds up,
                               and the recorder of this server is well
ktrader-bot stop               end it cleanly until "start" or until the server starts again.
                               After five minutes AWS sends the message that it is silent
ktrader-bot start              start it again
ktrader-bot restart            end it cleanly and start it with changed keys
ktrader-bot run status         what both bots are set to, and whether they run
ktrader-bot run start paper|real [hours]
ktrader-bot run stop paper|real [sell|hold]
ktrader-bot message            send the owner a message, to see that it arrives
ktrader-bot update <commit>    run another commit of main. The old version trades until the new one is ready
journalctl -fu 'ktrader-bot@*'  what it says
journalctl -u ktrader-bot-heartbeat -n 5  when it last showed a sign of life
journalctl -u ktrader-bot-releases -n 20  how it looked for new versions and moved to one
HELP
  ;;
esac

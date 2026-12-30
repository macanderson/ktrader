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
# What the bot is made of. A commit that changes nothing here is no new version.
PARTS=(apps/bot packages/contracts packages/core packages/db packages/feeds
  packages/kalshi packages/live packages/vault pnpm-lock.yaml)
PROBLEM=/run/ktrader/release-problem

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

# An environment file has one line for each setting, and a PEM file has many.
one_line() {
  if [[ $1 == -----BEGIN* ]]; then base64 -w0 <<<"$1"; else echo "$1"; fi
}

# Called by systemd before every start.
secrets() {
  local file=/run/ktrader/bot-$1.env id key trade_id trade_key token database
  id=$(parameter KALSHI_API_KEY_ID)
  key=$(parameter KALSHI_PRIVATE_KEY)
  token=$(parameter BLOB_READ_WRITE_TOKEN)
  database=$(parameter DATABASE_URL)
  key=$(one_line "$key")
  # Another key for real orders, for whoever wants one.
  trade_id=$(optional_parameter KALSHI_TRADE_API_KEY_ID)
  trade_key=$(optional_parameter KALSHI_TRADE_PRIVATE_KEY)
  trade_key=$(one_line "$trade_key")
  umask 077
  mkdir -p "$(dirname "$file")"
  rm -f "$file"
  {
    echo "KALSHI_API_KEY_ID=$id"
    echo "KALSHI_PRIVATE_KEY=$key"
    echo "KALSHI_TRADE_API_KEY_ID=$trade_id"
    echo "KALSHI_TRADE_PRIVATE_KEY=$trade_key"
    echo "BLOB_READ_WRITE_TOKEN=$token"
    # In quotes, because a "#" would start a comment.
    echo "DATABASE_URL='$database'"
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

build() {
  docker build -f "$CODE/apps/bot/deploy/Dockerfile" \
    --label "commit=$(git -C "$CODE" rev-parse HEAD)" -t ktrader-bot:next "$CODE"
}

# Puts "next" into a place that is not in use. The one that was there is gone after this.
fill() {
  docker tag ktrader-bot:next "ktrader-bot:$1"
  docker image prune -f >/dev/null
}

setup() {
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
  # One that was cut off can have left this behind. Nobody else uses it now.
  docker rm -f ktrader-bot-release >/dev/null 2>&1 || true
}

# Called by systemd once a minute. It tells AWS that the bot is alive, and stays
# silent when it is not: an alarm waits for that silence. See stack.yaml.
heartbeat() {
  local now
  now=$(place)
  # The same version as the bot, in a container of its own, so that it takes nothing
  # from the bot's memory. It ends with an error when the bot shows no sign of life.
  # --mount and not --volume: that one would make a folder in the place of a missing file.
  docker run --rm --name ktrader-bot-heartbeat \
    --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --log-driver none \
    --mount "type=bind,source=/run/ktrader/bot-$now.env,target=/run/ktrader/bot.env,readonly" \
    "ktrader-bot:$now" \
    node --env-file=/run/ktrader/bot.env --import tsx deploy/aws/heartbeat.mjs
  aws cloudwatch put-metric-data --region "$REGION" \
    --namespace ktrader/bot --metric-name Heartbeat --value 1
}

pid_of() { systemctl show --property MainPID --value "ktrader-bot@$1"; }

# "active" while it runs, "activating" while it ends and starts again and again,
# "failed" after wrong settings, and "inactive" after somebody has stopped it.
state_of() { systemctl show --property ActiveState --value "ktrader-bot@$1"; }

# Which of the two bots in this place, "paper" and "real", have read their books
# since then. Each of them says so, because it holds the lease or waits for it.
ready_sides() {
  journalctl --unit "ktrader-bot@$1" --since "@$2" --output cat |
    jq -rR 'fromjson? | objects | select(.event == "lease_taken" or .event == "lease_waiting")
      | if (.message | startswith("Real money: ")) then "real" else "paper" end' |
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

# Starts the version in the place that is not in use and moves the trading there.
# 1 when it did not come up: then the old one has never stopped trading. 2 and 3 as in "settle".
change_over() {
  local old new since second
  old=$(place)
  new=$(other_place)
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

# True when the first is a later version than the second.
is_newer() {
  [[ -n $1 && -n $2 && $1 != "$2" ]] &&
    git -C "$CODE" merge-base --is-ancestor "$2" "$1" && ! same "$1" "$2"
}

# True when both bots trade what this commit makes, so an update to it would only stop
# them for some seconds. When anybody has doubts, the answer is no: a needless move does
# less harm than a missing one.
already_trades() {
  local current
  current=$(commit_in "$(place)")
  [[ -n $current ]] && same "$1" "$current" &&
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

# The newest version that has passed all checks. CI needs some minutes for each
# commit, so the newest commit often has no image yet, and an older one has.
fetch_newest() {
  local current next commit code why=""
  current=$(commit_in "$(place)")
  next=$(commit_in next)
  if git -C "$CODE" fetch --quiet origin main; then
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
  else
    why="The server does not reach GitHub, so there may be a newer version. It tries again every minute."
  fi
  if [[ -n $why ]]; then echo "$why" >"$PROBLEM"; else rm -f "$PROBLEM"; fi
}

version() {
  jq -n --arg commit "$1" --argjson ts "$(git -C "$CODE" show -s --format=%ct "$1")000" \
    '{commit: $commit, ts: $ts}'
}

# What this server has, for the Bot page.
facts() {
  local current next other ready=null previous=null
  current=$(commit_in "$(place)")
  next=$(commit_in next)
  other=$(commit_in "$(other_place)")
  if is_newer "$next" "$current"; then
    ready=$(
      {
        version "$next"
        git -C "$CODE" log --first-parent --max-count=20 --format=%s "$current..$next" -- "${PARTS[@]}" |
          jq -R . | jq -s '{changes: .}'
        git -C "$CODE" rev-list --first-parent --count "$current..$next" -- "${PARTS[@]}" |
          jq '{count: .}'
      } | jq -s add
    )
  fi
  if is_newer "$current" "$other"; then previous=$(version "$other"); fi
  jq -n --argjson current "$(version "$current")" --argjson ready "$ready" \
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
  local step kind commit id before code
  # A move ends with another look, and so does a new version.
  for _ in 1 2 3; do
    clear_other
    if ! step=$(facts | tell look); then
      # When it is the newest version that cannot do this, the one that mends it has to get here.
      fetch_newest
      fail "the page could not be told what is here."
    fi
    read -r kind commit id <<<"$step" || true
    case $kind in
    move)
      if [[ $commit == "$(commit_in "$(other_place)")" ]]; then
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
      before=$(commit_in next)
      fetch_newest
      # Something new is told at once, everything else a minute later.
      [[ $(commit_in next) != "$before" ]] || return 0
      ;;
    esac
  done
}

case "${1:-help}" in
install)
  take_turn
  setup
  build
  fill a
  systemctl enable ktrader-bot@a
  # Without its keys it tries again every ten seconds, so they may also come later.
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
  # Somebody else may have made the same update while this one waited for its turn.
  if already_trades "$commit"; then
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
  # What CI has tested, when it has. This server is slow at building.
  fetch_image "$(git -C "$CODE" rev-parse HEAD)" || build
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
status)
  now=$(place)
  say "commit $(commit_in "$now")"
  say "commit $(commit_in next) is the newest one here. The Bot page has the button."
  say "$(systemctl is-active "ktrader-bot@$now" || true) in place $now"
  journalctl --unit "ktrader-bot@$now" --lines 20 --output cat --no-pager
  ;;
*)
  cat <<HELP
ktrader-bot status             which version runs, and its last lines
ktrader-bot stop               end it cleanly until "start" or until the server starts again.
                               After five minutes AWS sends the message that it is silent
ktrader-bot start              start it again
ktrader-bot restart            end it cleanly and start it with changed keys
ktrader-bot update <commit>    run another commit of main. The old version trades until the new one is ready
journalctl -fu 'ktrader-bot@*'  what it says
journalctl -u ktrader-bot-heartbeat -n 5  when it last showed a sign of life
journalctl -u ktrader-bot-releases -n 20  how it looked for new versions and moved to one
HELP
  ;;
esac

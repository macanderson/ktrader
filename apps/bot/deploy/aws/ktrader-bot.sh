#!/bin/bash
# Runs the bot on its server in AWS. `ktrader-bot help` says how.
# docs/bot-on-aws.md has the steps in order. No secret is ever printed or
# written to the disk: the keys come from Parameter Store at every start and
# live in memory only.
set -euo pipefail

CODE=/opt/ktrader
HERE=$CODE/apps/bot/deploy/aws
PARAMETERS=/ktrader/bot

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

# The place in use: the one that systemd starts with the server.
place() {
  if systemctl is-enabled --quiet ktrader-bot@b; then echo b; else echo a; fi
}

build() {
  docker build -f "$CODE/apps/bot/deploy/Dockerfile" \
    --label "commit=$(git -C "$CODE" rev-parse HEAD)" -t "ktrader-bot:$1" "$CODE"
  docker image prune -f >/dev/null
}

setup() {
  install -m 755 "$HERE/ktrader-bot.sh" /usr/local/bin/ktrader-bot
  install -m 644 "$HERE/ktrader-bot@.service" "$HERE/ktrader-bot-heartbeat.service" \
    "$HERE/ktrader-bot-heartbeat.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now ktrader-bot-heartbeat.timer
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

# True once the bot in this place has read its books and holds the lease or
# waits for it, and has then stayed up for a while.
comes_up() {
  local since=$2 pid
  for _ in {1..90}; do
    if grep -qE "Took the lease|Waiting for its lease" \
      < <(journalctl --unit "ktrader-bot@$1" --since "@$since" --output cat); then
      pid=$(pid_of "$1")
      sleep 15
      [[ $pid != 0 && $(pid_of "$1") == "$pid" ]]
      return
    fi
    sleep 1
  done
  return 1
}

case "${1:-help}" in
install)
  setup
  build a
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
  git -C "$CODE" checkout --detach "$commit"
  # The new script takes over from here. The old bot trades until the new one is ready.
  exec bash "$HERE/ktrader-bot.sh" finish-update
  ;;
finish-update)
  setup
  old=$(place)
  if [[ $old == a ]]; then new=b; else new=a; fi
  systemctl stop "ktrader-bot@$new"
  build "$new"
  since=$(date +%s)
  if ! systemctl start "ktrader-bot@$new" || ! comes_up "$new" "$since"; then
    systemctl stop "ktrader-bot@$new"
    fail "the new version did not come up, so the old one goes on. Look at: journalctl -u ktrader-bot@$new -n 50"
  fi
  systemctl enable "ktrader-bot@$new"
  systemctl disable "ktrader-bot@$old"
  # The old one gives the lease back, and the new one takes it within some seconds.
  systemctl stop "ktrader-bot@$old"
  say "updated. Look at it with: ktrader-bot status"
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
  say "commit $(docker image inspect --format '{{index .Config.Labels "commit"}}' "ktrader-bot:$now")"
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
HELP
  ;;
esac

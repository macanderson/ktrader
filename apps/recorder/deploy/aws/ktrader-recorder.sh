#!/bin/bash
# Runs the recorder on its server in AWS. `ktrader-recorder help` says how.
# docs/recorder-on-aws.md has the steps in order. No secret is ever printed or
# written to the disk: the keys come from Parameter Store at every start and
# live in memory only.
set -euo pipefail

CODE=/opt/ktrader
HERE=$CODE/apps/recorder/deploy/aws
DATA=/var/lib/ktrader-recorder
MODE=/etc/ktrader/mode.env
SECRETS=/run/ktrader/recorder.env
PARAMETERS=/ktrader/recorder

say() { echo "ktrader-recorder: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

parameter() {
  aws ssm get-parameter --region "$REGION" --with-decryption \
    --name "$PARAMETERS/$1" --query Parameter.Value --output text
}

# Called by systemd before every start.
secrets() {
  local id key token
  id=$(parameter KALSHI_API_KEY_ID)
  key=$(parameter KALSHI_PRIVATE_KEY)
  # An environment file has one line for each setting, and a PEM file has many.
  [[ $key == -----BEGIN* ]] && key=$(base64 -w0 <<<"$key")
  token=""
  if grep -q '=blob$' "$MODE"; then
    token=$(parameter BLOB_READ_WRITE_TOKEN)
  fi
  umask 077
  mkdir -p "$(dirname "$SECRETS")"
  rm -f "$SECRETS"
  {
    echo "KALSHI_API_KEY_ID=$id"
    echo "KALSHI_PRIVATE_KEY=$key"
    [[ -z $token ]] || echo "BLOB_READ_WRITE_TOKEN=$token"
  } >"$SECRETS"
  # The user "node" in the container reads it. Nobody can change it.
  chown 1000:1000 "$SECRETS"
  chmod 400 "$SECRETS"
}

build() {
  docker build -f "$CODE/apps/recorder/deploy/Dockerfile" -t ktrader-recorder "$CODE"
  docker image prune -f >/dev/null
  # The layers of old builds are no images. Left alone, they fill the disk update by update.
  docker builder prune -f --filter until=168h >/dev/null ||
    say "the layers of old builds could not be removed. The update goes on."
}

setup() {
  install -m 755 "$HERE/ktrader-recorder.sh" /usr/local/bin/ktrader-recorder
  install -m 644 "$HERE/ktrader-recorder.service" /etc/systemd/system/
  # 1000 is the user "node" in the container.
  install -d -m 700 -o 1000 -g 1000 "$DATA" "$DATA/trial" "$DATA/live"
  systemctl daemon-reload
}

# The bot's server script changes the same folder when it moves the bot. Whoever changes
# it does it alone. The lock lasts until this process ends, also when it goes on as
# another script.
take_turn() {
  # The keys are in this folder, so nobody else looks into it.
  install -d -m 700 /run/ktrader
  exec 9>/run/ktrader/release.lock
  flock 9
}

run_mode() {
  systemctl enable ktrader-recorder
  systemctl restart ktrader-recorder
  say "started. Look at it with: ktrader-recorder health"
}

case "${1:-help}" in
install)
  setup
  build
  say "ready. Nothing is recorded yet. Next: ktrader-recorder trial"
  ;;
trial)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  if [[ -f $MODE ]] && grep -qx "RECORDER_DATA_DIR=$DATA/live" "$MODE"; then
    fail "this server is live. A trial now would stop the recording."
  fi
  cat >"$MODE" <<EOF
AWS_REGION=$REGION
RECORDER_DATA_DIR=$DATA/trial
RECORDER_PRIMARY=s3:$BUCKET/trial
RECORDER_SECOND_COPY=none
EOF
  run_mode
  ;;
live)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  from=${2:-}
  # Only at the turn of a day (UTC): a day has one manifest, and one recorder writes it.
  [[ $from =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T00$ ]] ||
    fail "say from which day on, in UTC, such as: ktrader-recorder live 2027-01-02T00"
  starts=$(date -u -d "${from%T00}" +%s) || fail "$from is not a day."
  now=$(date -u +%s)
  ((starts - now >= 600)) ||
    fail "$from is over or less than ten minutes away. Take the next day, so that the first hour is whole."
  parameter BLOB_READ_WRITE_TOKEN >/dev/null ||
    fail "$PARAMETERS/BLOB_READ_WRITE_TOKEN is not in Parameter Store."
  # The recordings go to the bucket and nowhere else. The Blob store gets one
  # small health report a minute, because the web app reads it there.
  cat >"$MODE" <<EOF
AWS_REGION=$REGION
RECORDER_DATA_DIR=$DATA/live
RECORDER_PRIMARY=s3:$BUCKET
RECORDER_SECOND_COPY=none
RECORDER_HEALTH_STORE=blob
RECORDER_COPY_FROM=$from
EOF
  run_mode
  ;;
update)
  commit=${2:-}
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "give the full hash of a commit on main."
  git -C "$CODE" fetch origin main
  git -C "$CODE" merge-base --is-ancestor "$commit" origin/main ||
    fail "$commit is not on main."
  take_turn
  git -C "$CODE" checkout --detach "$commit"
  # The new script takes over from here. The old recorder runs until the new image is ready.
  exec bash "$HERE/ktrader-recorder.sh" finish-update
  ;;
finish-update)
  # An older script came here without a lock.
  [[ -e /proc/self/fd/9 ]] || take_turn
  setup
  build
  [[ -f $MODE ]] || fail "updated. Nothing is recorded yet: choose trial or live."
  run_mode
  ;;
secrets)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  secrets
  ;;
health)
  curl -s --max-time 5 http://127.0.0.1:8787/health | python3 -m json.tool ||
    fail "no answer. Look at: journalctl -u ktrader-recorder -n 50"
  ;;
*)
  cat <<EOF
ktrader-recorder trial              record beside Vercel, into the bucket's folder "trial" only
ktrader-recorder live <day>T00      take over from Vercel at the start of that day (UTC)
ktrader-recorder update <commit>    run another commit of main. Leaves a gap of some seconds
ktrader-recorder health             how it is doing
journalctl -u ktrader-recorder -f   what it says
EOF
  ;;
esac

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
# CI puts an image here for every commit of main that has passed all checks, and for no other.
# It has two names: "<commit>", and "<commit>-<code>" with the hash of what it runs, which
# lets this server ask whether a commit changes the recorder without fetching anything.
IMAGES=ghcr.io/macanderson/ktrader-recorder
# The version from before a move: its script, its unit and whether it was healthy. It is
# there only until the new one has shown that it records.
BEFORE=/etc/ktrader/recorder-before
# The hash of a version that did not work here. It is not started again by itself.
REFUSED=/etc/ktrader/recorder-refused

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

# The images are "latest", which systemd starts, "next", which waits for a quiet minute, and
# "before", the old one during a move. This reads a label of one of them: "commit" or "code".
label() {
  docker image inspect --format "{{index .Config.Labels \"$1\"}}" "ktrader-recorder:$2" 2>/dev/null || true
}

# The version that has shown that it records.
trusted() { if [[ -d $BEFORE ]]; then echo before; else echo latest; fi; }

forget() {
  docker rmi "ktrader-recorder:$1" >/dev/null 2>&1 || true
  docker image prune -f >/dev/null
}

# The layers of old builds are no images. Left alone, they fill the disk update by update.
tidy() {
  docker builder prune -f --filter until=168h >/dev/null ||
    say "the layers of old builds could not be removed. The update goes on."
}

setup() {
  install -m 755 "$HERE/ktrader-recorder.sh" /usr/local/bin/ktrader-recorder
  install -m 644 "$HERE/ktrader-recorder.service" \
    "$HERE/ktrader-recorder-releases.service" "$HERE/ktrader-recorder-releases.timer" \
    /etc/systemd/system/
  # 1000 is the user "node" in the container.
  install -d -m 700 -o 1000 -g 1000 "$DATA" "$DATA/trial" "$DATA/live"
  systemctl daemon-reload
  systemctl enable --now ktrader-recorder-releases.timer
}

# Whoever changes a version does it alone. The bot and the recorder share the folder
# /opt/ktrader, so this is the bot's lock too: apps/bot/deploy/aws/ktrader-bot.sh. It lasts
# until this process ends, also when it goes on as another script. "now" gives up when
# another one is at it.
take_turn() {
  # The keys are in this folder, so nobody else looks into it.
  install -d -m 700 /run/ktrader
  exec 9>/run/ktrader/release.lock
  if [[ ${1:-} == now ]]; then flock --nonblock 9 || return 1; else flock 9; fi
  # One that was cut off can have left this behind. Nobody else uses it now.
  docker rm -f ktrader-recorder-check >/dev/null 2>&1 || true
}

run_mode() {
  systemctl enable ktrader-recorder
  systemctl restart ktrader-recorder
  say "started. Look at it with: ktrader-recorder health"
}

# "active" while it runs, "activating" while it ends and starts again and again,
# "failed" after wrong settings, and "inactive" after somebody has stopped it.
state() { systemctl show --property ActiveState --value ktrader-recorder; }

health() { curl -s --max-time 5 http://127.0.0.1:8787/health; }

# Contracts open and close every five minutes, some every quarter of an hour. A move begins
# one minute after such a moment at the earliest, and early enough to be over before the
# next one, also when the old version has to come back.
is_quiet() {
  local into=$(($(date +%s) % 300))
  ((into >= 60 && into < 120))
}

is_published() { docker manifest inspect "$IMAGES:$1" >/dev/null 2>&1; }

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
  docker tag "$image" ktrader-recorder:next
  # Only this name goes. The image itself is "next" now.
  docker rmi "$image" >/dev/null
  docker image prune -f >/dev/null
}

# Fetches the newest version that has passed all checks, when it changes the recorder. CI
# needs some minutes for each commit, so the newest commit often has no image yet.
fetch_newest() {
  local commit same known waits code
  # What runs here already, and what did not work here.
  known=("$(label code "$(trusted)")")
  if [[ -s $REFUSED ]]; then known+=("$(<"$REFUSED")"); fi
  waits=$(label code next)
  git -C "$CODE" fetch --quiet origin main ||
    fail "this server does not reach GitHub, so there may be a newer version. It tries again every minute."
  for commit in $(git -C "$CODE" rev-list --first-parent --max-count=20 "$(label commit "$(trusted)")..origin/main"); do
    if [[ $commit == "$(label commit next)" ]]; then return; fi
    for same in "${known[@]}"; do
      if is_published "$commit-$same"; then
        # Nothing to fetch. What waited has been taken back.
        forget next
        return
      fi
    done
    if [[ -n $waits ]] && is_published "$commit-$waits"; then return; fi
    code=0
    fetch_image "$commit" || code=$?
    case $code in
    0)
      # GitHub can have failed to answer the questions above. The image itself knows.
      for same in "${known[@]}"; do
        if [[ $(label code next) == "$same" ]]; then forget next; fi
      done
      return
      ;;
    1) ;; # This one has not passed yet. The one before it may have.
    2) fail "GitHub does not hand out the new versions. Open the package ktrader-recorder on GitHub, then Package settings, and make it public." ;;
    *) fail "a new version could not be fetched. It is tried again every minute." ;;
    esac
  done
}

# Whether "next" loads and accepts this server's settings. It records nothing, has no
# network and does not touch the one that runs.
accepts_settings() {
  docker run --rm --name ktrader-recorder-check \
    --network none --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --log-driver none \
    --env-file "$MODE" \
    --mount "type=bind,source=$SECRETS,target=/run/ktrader/recorder.env,readonly" \
    ktrader-recorder:next \
    node --env-file=/run/ktrader/recorder.env --import tsx src/main.ts --check
}

# True once the version that was started then records and has done so for more than a
# minute: it takes that long to notice an index or an exchange that is silent. It must be
# healthy when the one before it was. Otherwise the cause may be outside, such as Kalshi
# being down, and it is enough that it records.
comes_up() {
  local since=$1 healthy
  healthy=$(<"$BEFORE/healthy")
  for _ in {1..20}; do
    sleep 5
    # Wrong settings. It does not try again.
    [[ $(state) != failed ]] || return 1
    if health | jq -e --argjson since "${since}000" --argjson healthy "$healthy" \
      '.recording and (.ok or ($healthy | not)) and .startedTs >= $since and .ts - .startedTs > 61000' >/dev/null; then
      return 0
    fi
  done
  return 1
}

# Notes how the version that runs is started, so that it can come back. One that a move
# which was cut off has kept stays: the one that runs now has not shown yet that it records.
keep() {
  local healthy=false
  [[ ! -d $BEFORE ]] || return 0
  if health | jq -e .ok >/dev/null; then healthy=true; fi
  rm -rf "$BEFORE.new"
  install -d -m 700 "$BEFORE.new"
  cp /usr/local/bin/ktrader-recorder /etc/systemd/system/ktrader-recorder.service "$BEFORE.new"
  echo "$healthy" >"$BEFORE.new/healthy"
  docker tag ktrader-recorder:latest ktrader-recorder:before
  mv "$BEFORE.new" "$BEFORE"
}

put_back() {
  docker tag ktrader-recorder:before ktrader-recorder:latest
  install -m 755 "$BEFORE/ktrader-recorder" /usr/local/bin/ktrader-recorder
  install -m 644 "$BEFORE/ktrader-recorder.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl restart ktrader-recorder || true
  rm -rf "$BEFORE"
  forget before
}

# Ends the version that runs and starts "next". Two at once would write the same files, so
# this leaves a gap of some seconds. The recorder writes it down when it starts: `restart`.
change_over() {
  local commit code old old_code since
  commit=$(label commit next)
  code=$(label code next)
  old=$(label commit "$(trusted)")
  old_code=$(label code "$(trusted)")
  # In a process of its own, so that it ends at the first key that AWS does not give.
  bash "$HERE/ktrader-recorder.sh" secrets ||
    fail "the keys could not be read from Parameter Store. The recorder goes on as it was."
  if ! accepts_settings; then
    echo "$code" >"$REFUSED"
    forget next
    fail "version $commit does not start with this server's settings: see above. The one that runs was not touched."
  fi
  keep
  setup
  docker tag ktrader-recorder:next ktrader-recorder:latest
  since=$(date +%s)
  systemctl enable ktrader-recorder
  systemctl restart ktrader-recorder || true
  say "started version $commit. Watching it for a minute."
  if ! comes_up "$since"; then
    echo "$code" >"$REFUSED"
    put_back
    forget next
    fail "version $commit did not record as it should. The one from before was started again. Look at: journalctl -u ktrader-recorder -n 200"
  fi
  # Whoever goes back to an older version does not want the one that was left.
  if [[ -n $old_code && $old_code != "$code" ]] && git -C "$CODE" merge-base --is-ancestor "$commit" "$old"; then
    echo "$old_code" >"$REFUSED"
  else
    rm -f "$REFUSED"
  fi
  rm -rf "$BEFORE"
  forget next
  forget before
  say "updated. Look at it with: ktrader-recorder health"
}

# Called by systemd once a minute.
releases() {
  local commit
  # Nothing here starts a recorder that somebody has stopped, or that never ran.
  case $(state) in inactive | deactivating) return ;; esac
  fetch_newest
  commit=$(label commit next)
  if [[ -z $commit ]]; then
    # A move was cut off, and there is nothing to move to any more.
    if [[ -d $BEFORE ]]; then put_back; fi
    return
  fi
  if ! is_quiet; then
    say "version $commit waits for a quiet minute."
    return
  fi
  git -C "$CODE" checkout --quiet --detach "$commit"
  # The new script takes over from here.
  exec bash "$HERE/ktrader-recorder.sh" finish-update
}

case "${1:-help}" in
install)
  take_turn
  setup
  fetch_image "$(git -C "$CODE" rev-parse HEAD)" || bash "$CODE/apps/recorder/deploy/build.sh" ktrader-recorder:next
  docker tag ktrader-recorder:next ktrader-recorder:latest
  forget next
  tidy
  say "ready. Nothing is recorded yet. Next: ktrader-recorder trial"
  ;;
trial)
  take_turn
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
  take_turn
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
  commit=$(git -C "$CODE" rev-parse HEAD)
  if [[ $(label commit next) != "$commit" ]]; then
    # What CI has tested, when it has. This server is slow at building.
    fetch_image "$commit" || bash "$CODE/apps/recorder/deploy/build.sh" ktrader-recorder:next
  fi
  if [[ ! -f $MODE ]]; then
    setup
    docker tag ktrader-recorder:next ktrader-recorder:latest
    forget next
    tidy
    fail "updated. Nothing is recorded yet: choose trial or live."
  fi
  change_over
  # After the move, so that it takes nothing of the quiet minute.
  tidy
  ;;
releases)
  take_turn now || exit 0
  releases
  ;;
secrets)
  # shellcheck source=/dev/null
  . /etc/ktrader/aws.conf
  secrets
  ;;
health)
  health | python3 -m json.tool ||
    fail "no answer. Look at: journalctl -u ktrader-recorder -n 50"
  ;;
status)
  say "$(state), commit $(label commit latest)"
  [[ -z $(label commit next) ]] || say "commit $(label commit next) waits for a quiet minute."
  [[ ! -s $REFUSED ]] || say "the version with the code $(<"$REFUSED") is not started again by itself."
  journalctl --unit ktrader-recorder-releases --lines 10 --output cat --no-pager
  ;;
*)
  cat <<EOF
ktrader-recorder trial              record beside Vercel, into the bucket's folder "trial" only
ktrader-recorder live <day>T00      take over from Vercel at the start of that day (UTC)
ktrader-recorder update <commit>    run another commit of main now. Leaves a gap of some seconds
ktrader-recorder health             how it is doing
ktrader-recorder status             which version runs, and how it looked for new ones
journalctl -u ktrader-recorder -f   what it says
EOF
  ;;
esac

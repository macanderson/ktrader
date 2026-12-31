#!/bin/bash
# Runs the web app as ktrader's backend on its server in AWS. `ktrader-web help` says how.
# docs/web-on-aws.md has the steps in order. No secret is ever printed, put on a command line
# or written to the disk: they come from Parameter Store at every start and live in memory only.
set -euo pipefail

# Only a test sets these.
ETC=${KTRADER_ETC:-/etc/ktrader}
RUN=${KTRADER_RUN:-/run/ktrader}
PROGRAMS=${KTRADER_PROGRAMS:-/usr/local/bin}
UNITS=${KTRADER_UNITS:-/etc/systemd/system}

SETTINGS=$ETC/web.env
SECRETS=$RUN/web.secrets
# The jobs' secret as the header that curl sends.
JOB_HEADER=$RUN/web-job.header
PARAMETERS=/ktrader/web
# CI puts an image here for every commit of main that has passed all checks, and for no other.
IMAGES=ghcr.io/macanderson/ktrader-web
# As long as the longest job may take (800 s), and a little more.
LONGEST_JOB=830

say() { echo "ktrader-web: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

# One setting that is no secret.
setting() { sed -n "s/^$1=//p" "$SETTINGS" | tail -n 1; }

region() { sed -n 's/^REGION=//p' "$ETC/aws.conf" | tr -d "\"'"; }

port() {
  local port
  port=$(setting PORT)
  echo "${port:-3000}"
}

# A line that Node reads back exactly as it was, also when the value has several lines, as a
# key file has. Node changes nothing between single quotes or backticks.
line() {
  if [[ $2 != *\'* ]]; then
    printf "%s='%s'\n" "$1" "$2"
  elif [[ $2 != *\`* ]]; then
    printf '%s=`%s`\n' "$1" "$2"
  else
    fail "$1 holds both ' and \`, so it cannot be written down safely."
  fi
}

# Every step that can fail says so itself: `update` calls this where bash does not end at an error.
# Called by systemd before every start. Every parameter under /ktrader/web becomes a setting.
secrets() {
  local region names path name value job=""
  region=$(region)
  names=$(aws ssm get-parameters-by-path --region "$region" --path "$PARAMETERS" \
    --query 'Parameters[].Name' --output text) || fail "Parameter Store does not answer."
  [[ -n $names && $names != None ]] || fail "there is nothing under $PARAMETERS in Parameter Store."
  umask 077
  # The keys are in this folder, so nobody else looks into it.
  mkdir -p "$RUN"
  rm -f "$SECRETS.new" "$JOB_HEADER.new"
  for path in $names; do
    # What the AWS CLI prints for an empty page.
    if [[ $path == None ]]; then continue; fi
    name=${path##*/}
    [[ $name =~ ^[A-Z][A-Z0-9_]*$ ]] || fail "$path is no name for a setting."
    case $name in
    # With one of these the app would take this server for Vercel's, and trust headers that
    # anybody can write.
    VERCEL | VERCEL_ENV | VERCEL_URL | VERCEL_REGION | VERCEL_DEPLOYMENT_ID)
      fail "$path does not belong here. This server is not Vercel's. Delete it, then start again."
      ;;
    esac
    value=$(aws ssm get-parameter --region "$region" --with-decryption \
      --name "$path" --query Parameter.Value --output text) || fail "$path could not be read."
    line "$name" "$value" >>"$SECRETS.new"
    if [[ $name == CRON_SECRET ]]; then job=$value; fi
  done
  if [[ -n $job ]]; then echo "Authorization: Bearer $job" >"$JOB_HEADER.new"; fi
  # The user "node" in the container reads it. Nobody can change it.
  chown 1000:1000 "$SECRETS.new"
  chmod 400 "$SECRETS.new"
  mv -f "$SECRETS.new" "$SECRETS"
  rm -f "$JOB_HEADER"
  if [[ -n $job ]]; then mv "$JOB_HEADER.new" "$JOB_HEADER"; fi
}

# Starts a job and does not wait for it.
job() {
  [[ ${1:-} =~ ^[a-z]+(-[a-z]+)*$ ]] || fail "name a job, such as: ktrader-web job news"
  systemd-run --quiet --collect --no-block \
    --unit "ktrader-web-run-$1-$(date +%s)" --property "SyslogIdentifier=ktrader-web-$1" \
    /usr/local/bin/ktrader-web call "$1"
}

# Runs a job and waits for its answer. The app's own log has the line of the run.
call() {
  local address answer code=0 status try
  [[ ${1:-} =~ ^[a-z]+(-[a-z]+)*$ ]] || fail "name a job, such as: ktrader-web call news"
  [[ -r $JOB_HEADER ]] || fail "CRON_SECRET is not in Parameter Store, so no job can run."
  address=http://127.0.0.1:$(port)/api/cron/$1
  answer=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f '$answer'" EXIT
  # While the app restarts nobody listens (7). Nothing has started then, so it is asked again.
  # After any other end the job may have run, and it is not started twice.
  for try in 1 2 3 4 5 6; do
    code=0
    status=$(curl --silent --show-error --max-time "$LONGEST_JOB" --header "@$JOB_HEADER" \
      --output "$answer" --write-out '%{http_code}' "$address") || code=$?
    ((code == 7 && try < 6)) || break
    sleep 5
  done
  ((code == 0)) || fail "$1 did not answer (curl ended with $code)."
  if [[ $status == 200 ]]; then
    say "$1 is done."
  elif [[ $status == 503 ]] && grep -q '"reason":"not_here"' "$answer"; then
    say "$1 does not run on this server. KTRADER_JOBS in $SETTINGS decides."
  else
    fail "$1 answered $status: $(head -c 500 "$answer")"
  fi
}

# Applies the migrations of an image, "latest" unless another one is named. It only looks
# when the image was not built from main, and fails when one is missing.
migrate() {
  secrets
  docker run --rm --name ktrader-web-migrate --network host --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory 1g \
    --env-file "$SETTINGS" \
    --volume "$SECRETS:$SECRETS:ro" --volume "$ETC/ca:/etc/ktrader/ca:ro" \
    --workdir /app/packages/db "ktrader-web:${1:-latest}" \
    node --env-file="$SECRETS" --import tsx scripts/migrate-live.ts --server
}

# The sign-in page needs no session, no database and no store.
healthy() {
  local _
  for _ in $(seq 30); do
    curl --silent --fail --max-time 5 --output /dev/null "http://127.0.0.1:$(port)/sign-in" && return 0
    sleep 2
  done
  return 1
}

# Copies this script and the units out of an image: ktrader-web:<tag> into <folder>.
unpack() {
  local container code=0
  container=$(docker create "ktrader-web:$1") || return 1
  docker cp "$container:/app/apps/web/deploy/aws/." "$2" >/dev/null || code=1
  docker rm "$container" >/dev/null || true
  [[ $code == 0 && -f $2/ktrader-web.sh ]]
}

# Copies this script and the units as they are on the server into <folder>. Not from the image that
# runs: the server can have newer ones, and an old script in their place could update no files.
keep() {
  cp "$PROGRAMS/ktrader-web" "$1/ktrader-web.sh" &&
    cp "$UNITS"/ktrader-web.service "$UNITS"/ktrader-web-job@* "$1/"
}

# Puts the script and the units of an image in place, by its own script, and starts it.
start() { bash "$1/ktrader-web.sh" setup && systemctl restart ktrader-web && healthy; }

# Changes to the image that CI made of a commit, and to the script, the unit and the timers in
# it. The tables come first, as on Vercel: a version whose migrations fail does not go live.
# One that does not answer is taken back.
update() {
  local commit=${1:-} image files
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "name the whole commit, 40 characters."
  image=$IMAGES:$commit
  exec 9>"$RUN/web-update.lock"
  flock --nonblock 9 || fail "another update is under way."
  docker pull --quiet "$image" >/dev/null
  [[ $(docker image inspect --format '{{index .Config.Labels "commit"}}' "$image") == "$commit" ]] ||
    fail "the image was made from another commit. Nothing was changed."
  docker tag "$image" ktrader-web:next
  files=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$files'" EXIT
  mkdir "$files/next" "$files/before"
  unpack next "$files/next" ||
    fail "the script and the timers of $commit could not be read. Nothing was changed."
  if [[ -e $PROGRAMS/ktrader-web ]]; then
    keep "$files/before" ||
      fail "the script and the timers of this server could not be copied. Nothing was changed."
  fi
  migrate next || fail "the migrations of $commit were not applied. Nothing was changed."
  docker tag ktrader-web:latest ktrader-web:before 2>/dev/null || true
  docker tag ktrader-web:next ktrader-web:latest
  if start "$files/next"; then
    docker image prune -f >/dev/null
    # docs/web-on-aws.md tells an older script, which changes the image alone, by this sentence.
    say "$commit runs, with its script, unit and timers."
    return
  fi
  docker image inspect ktrader-web:before >/dev/null 2>&1 ||
    fail "$commit does not answer, and there is no version before it. See: journalctl -u ktrader-web"
  docker tag ktrader-web:before ktrader-web:latest
  if ! bash "$files/before/ktrader-web.sh" setup; then
    say "The script and the timers from before the update could not be put back." >&2
  fi
  systemctl restart ktrader-web
  fail "$commit does not answer, so the version before it runs again. See: journalctl -u ktrader-web"
}

# Puts the script and the units next to it in place, and takes away the timers of jobs that are
# gone. The timers may tick at once: until KTRADER_JOBS is "on", every job answers that it does
# not run here. `update` calls it with the files of the new image.
setup() {
  local here timer name changed=()
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  [[ -f $SETTINGS ]] || fail "write $SETTINGS first. docs/web-on-aws.md has the list."
  install -d -m 755 "$ETC/ca"
  install -d -m 700 "$RUN"
  for timer in "$UNITS"/ktrader-web-job@*.timer; do
    name=$(basename "$timer")
    if [[ ! -e $timer ]]; then
      continue # There is none yet.
    elif [[ ! -e $here/$name ]]; then
      systemctl disable --now "$name"
      rm "$timer"
    elif ! cmp --silent "$timer" "$here/$name"; then
      changed+=("$name")
    fi
  done
  install -m 755 "$here/ktrader-web.sh" "$PROGRAMS/ktrader-web"
  install -m 644 "$here"/ktrader-web.service "$here"/ktrader-web-job@* "$UNITS/"
  systemctl daemon-reload
  systemctl enable ktrader-web
  for timer in "$here"/ktrader-web-job@*.timer; do
    systemctl enable --now "$(basename "$timer")"
  done
  # One that runs keeps its old times until it starts again. The others are left alone, so that
  # none of them misses its minute.
  for name in "${changed[@]}"; do systemctl restart "$name"; done
}

help() {
  cat <<'HELP'
ktrader-web setup            Put the script, the units and the timers in place
ktrader-web update <commit>  Migrate, change to that version with its script, unit and timers, and
                             go back when it does not answer
ktrader-web migrate          Apply the migrations of the version that runs
ktrader-web call <job>       Run a scheduled job now and wait for it
ktrader-web job <job>        The same without waiting. The timers use it
ktrader-web secrets          Fetch the secrets again. systemd does it before every start
HELP
}

case ${1:-help} in
setup | update | migrate | call | job | secrets | help) "$@" ;;
*) fail "there is no command \"$1\". See: ktrader-web help" ;;
esac

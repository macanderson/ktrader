#!/bin/bash
# Runs the web app as ktrader's backend on its server in AWS. `ktrader-web help` says how.
# docs/web-on-aws.md has the steps in order. No secret is ever printed, put on a command line
# or written to the disk: they come from Parameter Store at every start and live in memory only.
set -euo pipefail

# Only a test sets these.
ETC=${KTRADER_ETC:-/etc/ktrader}
RUN=${KTRADER_RUN:-/run/ktrader}
CODE=${KTRADER_CODE:-/opt/ktrader}
PROGRAMS=${KTRADER_PROGRAMS:-/usr/local/bin}
UNITS=${KTRADER_UNITS:-/etc/systemd/system}

SETTINGS=$ETC/web.env
SECRETS=$RUN/web.secrets
# The jobs' secret as the header that curl sends.
JOB_HEADER=$RUN/web-job.header
PARAMETERS=/ktrader/web
# CI puts an image here for every commit of main that has passed all checks, and for no other.
IMAGES=ghcr.io/macanderson/ktrader-web
SOURCE=https://github.com/macanderson/ktrader.git
# The commit that did not answer here. `follow` does not start it again.
REFUSED=$ETC/web.refused
# The gap scanner (apps/gap-scan), which shares the image, and the version of its code that was started.
SCANNER=ktrader-gap-scan.service
SCANNED=$ETC/gap-scan.version
# As long as the longest job may take (800 s), and a little more.
LONGEST_JOB=830
# Longer than the load balancer needs to see it: unhealthy_threshold x interval in
# terraform/live/backend/door.tf, and one check more.
LEAVE_SECONDS=45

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
# when the image was not built from main, and fails when one is missing. A database that has none
# of ktrader's migrations is refused, unless --new-database is given behind the image.
migrate() {
  secrets
  docker run --rm --name ktrader-web-migrate --network host --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory 1g \
    --env-file "$SETTINGS" \
    --volume "$SECRETS:$SECRETS:ro" --volume "$ETC/ca:/etc/ktrader/ca:ro" \
    --workdir /app/packages/db "ktrader-web:${1:-latest}" \
    node --env-file="$SECRETS" --import tsx scripts/migrate-live.ts --server ${2:+"$2"}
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
    cp "$UNITS"/ktrader-web.service "$UNITS"/ktrader-web-job@* "$UNITS"/ktrader-web-follow.* "$1/" || return 1
  if [[ -e $UNITS/$SCANNER ]]; then cp "$UNITS/$SCANNER" "$1/"; fi
}

# Puts the script and the units of a folder in place, by the script in it. Every `setup` starts the
# timer of `follow`. Whoever stays on a version has switched it off, so here it stays off.
place() {
  local code=0 stays=off
  if systemctl is-enabled --quiet ktrader-web-follow.timer; then stays=on; fi
  bash "$1/ktrader-web.sh" setup || code=1
  if [[ $stays == off ]]; then systemctl disable --now ktrader-web-follow.timer || code=1; fi
  return "$code"
}

# The files of an image first: the app starts by the unit among them.
start() { place "$1" && systemctl restart ktrader-web && healthy; }

# systemd calls it before it stops the app. The load balancer's check fails from now on while the app
# still answers, so new requests go to the other server and none meets a closed port (502).
# When the other one is down too, the load balancer sends requests to both, so nothing is lost by it.
leave() {
  [[ $(setting KTRADER_BALANCER) == on ]] || return 0
  # An app that is down has nothing to leave. apps/web/lib/leaving.ts looks for the file.
  docker exec ktrader-web touch /tmp/ktrader-leaving 2>/dev/null || return 0
  sleep "$LEAVE_SECONDS"
}

# Takes the images of earlier versions off the disk, 1.5 GB each. An image stays for as long as it has a
# name, and `docker pull` gives it one of its own (<commit>). `latest` and `before` hold the two that count.
# It comes before the pull, so that a full disk gets its next version as well.
tidy() {
  docker image ls --format '{{.Repository}}:{{.Tag}}' "$IMAGES" | grep -v '<none>' |
    xargs --no-run-if-empty docker rmi >/dev/null || true
  docker image prune -f >/dev/null || true
}

# Changes to the image that CI made of a commit, and to the script, the unit and the timers in
# it. The tables come first: a version whose migrations fail does not go live.
# One that does not answer is taken back.
update() {
  local commit=${1:-} new=${2:-} image files
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "name the whole commit, 40 characters."
  [[ -z $new || $new == --new-database ]] || fail "behind the commit only --new-database can stand."
  image=$IMAGES:$commit
  exec 9>"$RUN/web-update.lock"
  flock --nonblock 9 || fail "another update is under way."
  tidy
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
  migrate next "$new" || fail "the migrations of $commit were not applied. Nothing was changed."
  docker tag ktrader-web:latest ktrader-web:before 2>/dev/null || true
  docker tag ktrader-web:next ktrader-web:latest
  if start "$files/next"; then
    docker image prune -f >/dev/null
    rm -f "$REFUSED"
    # docs/web-on-aws.md tells an older script, which changes the image alone, by this sentence.
    say "$commit runs, with its script, unit and timers."
    return
  fi
  docker image inspect ktrader-web:before >/dev/null 2>&1 ||
    fail "$commit does not answer, and there is no version before it. See: journalctl -u ktrader-web"
  echo "$commit" >"$REFUSED"
  docker tag ktrader-web:before ktrader-web:latest
  if ! place "$files/before"; then
    say "The script and the timers from before the update could not be put back." >&2
  fi
  systemctl restart ktrader-web
  fail "$commit does not answer, so the version before it runs again. See: journalctl -u ktrader-web"
}

# Moves to the newest commit of main that has passed all checks. Its timer asks every five minutes.
# The server with the jobs and the other one take turns, so that one of them always answers.
follow() {
  local running commit turn=0
  if [[ $(setting KTRADER_JOBS) == on ]]; then turn=1; fi
  ((10#$(date +%M) / 5 % 2 == turn)) || return 0
  # Nothing runs before the first update.
  running=$(docker image inspect --format '{{index .Config.Labels "commit"}}' ktrader-web:latest 2>/dev/null) || return 0
  git -C "$CODE" fetch --quiet --depth 200 "$SOURCE" main || fail "GitHub does not answer. It is asked again in ten minutes."
  # A list without the version that runs could lead back to an older one.
  # Not `grep -q`: it stops at the match, git dies of the closed pipe, and pipefail calls that "not found".
  git -C "$CODE" rev-list --first-parent FETCH_HEAD | grep -x "$running" >/dev/null ||
    fail "$running runs, and it is not among the last commits of main. Move once by hand: ktrader-web update <commit>"
  for commit in $(git -C "$CODE" rev-list --first-parent FETCH_HEAD); do
    if [[ $commit == "$running" ]]; then return 0; fi
    if [[ -s $REFUSED && $commit == "$(<"$REFUSED")" ]]; then continue; fi
    # CI needs some minutes for each commit, and one that failed never gets an image.
    docker manifest inspect "$IMAGES:$commit" >/dev/null 2>&1 || continue
    # A wake of the shepherd takes up to 13 minutes, and a restart would end it before its report.
    if [[ -n $(systemctl list-units --plain --no-legend --state=active 'ktrader-web-run-shepherd-*') ]]; then
      say "The shepherd is awake. $commit waits for the next turn."
      return 0
    fi
    update "$commit"
    # `update` has put the timers and the script of the version in place. A `setup` by hand from
    # this folder puts the same ones there.
    git -C "$CODE" checkout --quiet --force --detach "$commit"
    return
  done
}

# The gap scanner runs beside the app on the server without the jobs, which has the time for it. It
# starts again only when its own code is new: every start ends the gaps that it follows. What goes
# wrong here never holds up the app.
scanner() {
  local version
  if [[ $(setting KTRADER_JOBS) == on || ! -f $1/$SCANNER ]]; then
    if [[ -e $UNITS/$SCANNER ]]; then
      systemctl disable --now "$SCANNER"
      rm -f "$UNITS/$SCANNER" "$SCANNED"
    fi
    return 0
  fi
  # The Dockerfile writes it from the code. There is none in a checkout.
  version=$(cat "$1/gap-scan.version" 2>/dev/null || echo unknown)
  if [[ -s $SCANNED && $version == "$(<"$SCANNED")" ]] && cmp --silent "$1/$SCANNER" "$UNITS/$SCANNER"; then return 0; fi
  install -m 644 "$1/$SCANNER" "$UNITS/" && systemctl daemon-reload &&
    systemctl enable "$SCANNER" && systemctl restart --no-block "$SCANNER" && echo "$version" >"$SCANNED"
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
  install -m 644 "$here"/ktrader-web.service "$here"/ktrader-web-job@* "$here"/ktrader-web-follow.* "$UNITS/"
  systemctl daemon-reload
  systemctl enable ktrader-web
  systemctl enable --now ktrader-web-follow.timer
  for timer in "$here"/ktrader-web-job@*.timer; do
    systemctl enable --now "$(basename "$timer")"
  done
  # One that runs keeps its old times until it starts again. The others are left alone, so that
  # none of them misses its minute.
  for name in "${changed[@]}"; do systemctl restart "$name"; done
  scanner "$here" || say "The gap scanner could not be put in place. The app goes on without it." >&2
}

help() {
  cat <<'HELP'
ktrader-web setup            Put the script, the units and the timers in place
ktrader-web update <commit>  Migrate, change to that version with its script, unit and timers, and
                             go back when it does not answer
                             --new-database behind it: only for a database that is new and still empty
ktrader-web follow           Move to the newest commit of main that passed all checks. A timer does it
ktrader-web migrate          Apply the migrations of the version that runs
ktrader-web leave            Send new requests to the other server. systemd does it before every stop
ktrader-web call <job>       Run a scheduled job now and wait for it
ktrader-web job <job>        The same without waiting. The timers use it
ktrader-web secrets          Fetch the secrets again. systemd does it before every start
HELP
}

case ${1:-help} in
setup | update | follow | migrate | leave | call | job | secrets | help) "$@" ;;
*) fail "there is no command \"$1\". See: ktrader-web help" ;;
esac

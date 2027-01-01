#!/bin/bash
# Builds the image of the studies: `missing` when there is none, `renew` when it is a week old. GitHub turns
# down a runner that is more than a month behind, and the week brings the fixes of Ubuntu.
set -euo pipefail
cd /opt/studies
made=$(docker image inspect studies --format '{{.Created}}' 2>/dev/null) || made=
if [[ -n $made ]]; then
  if [[ $1 == missing ]] || (($(date +%s) - $(date -d "$made" +%s) < 7 * 86400)); then exit 0; fi
fi
get() { curl -fsSL --retry 5 "$@"; }
runner=$(get -o /dev/null -w '%{url_effective}' https://github.com/actions/runner/releases/latest)
node=$(get https://nodejs.org/dist/index.json | jq -r '[.[] | select(.version | startswith("v24."))][0].version')
docker build --pull --no-cache --build-arg "RUNNER=${runner##*/v}" --build-arg "NODE=$node" -t studies .
docker image prune -f >/dev/null

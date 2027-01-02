#!/bin/bash
# Fails when an image has a known hole that is high or critical and has a fix. To see which:
#   docker build -f apps/bot/deploy/Dockerfile -t ktrader-bot .
#   bash .github/checks/image-holes.sh ktrader-bot
# The logs of CI are public, so there it says only whether an image passed. What is open goes into
# a private issue of macanderson/ktrader-data, and into no commit, comment or list of exceptions here.
#
# What mostly helps: a newer base image, a newer package, or to leave out what the program does not
# need. A hole without a fix is not counted, because nobody can do anything about it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
test $# -gt 0 || { echo "use: image-holes.sh <image>..." >&2 && exit 64; }

scanner=$(awk '$1 == "FROM" { print $2 }' .github/checks/image-scanner/Dockerfile)
box=$(mktemp -d)
known=$(docker volume create)
trap 'rm -rf "$box"; docker volume rm --force "$known" >/dev/null' EXIT

# The scanner has no network and no rights. It reads what is in $box and writes to the volume.
grype() {
  docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
    --env GRYPE_DB_CACHE_DIR=/known --env GRYPE_DB_AUTO_UPDATE=false --env GRYPE_CHECK_FOR_APP_UPDATE=false \
    --volume "$known:/known" --volume "$box:/box:ro" "$scanner" --quiet "$@"
}
# 0: no hole. 2: a hole. Anything else: the scanner itself failed.
holes() { grype "$1" --only-fixed --fail-on high; }

echo "== The list of known holes"
list=https://grype.anchore.io/databases/v6
load() { curl --silent --show-error --fail --location --retry 5 --retry-all-errors "$@"; }
load --output "$box/latest.json" "$list/latest.json"
load --output "$box/known.tar.zst" "$list/$(jq -er .path "$box/latest.json")"
echo "$(jq -er .checksum "$box/latest.json" | sed 's/^sha256://')  $box/known.tar.zst" | sha256sum --check --quiet
chmod -R a+rX "$box"
grype db import /box/known.tar.zst
rm "$box/known.tar.zst"

echo "== The scanner finds a hole that everybody knows"
code=0
holes pkg:npm/minimist@0.0.8 >/dev/null || code=$?
test "$code" = 2 || { echo "The scanner ended with $code, and 2 is right." && exit 1; }

failed=""
for image in "$@"; do
  echo "== $image"
  # Without a tag `docker save` writes every tag there is, and the scanner takes one image alone.
  [[ $image == *:* ]] || image=$image:latest
  docker save --output "$box/image.tar" "$image"
  chmod a+r "$box/image.tar"
  code=0
  holes docker-archive:/box/image.tar >"$box/found.txt" 2>"$box/said.txt" || code=$?
  case $code in
  0) echo "No serious hole with a fix." ;;
  2)
    failed="$failed $image"
    echo "A serious hole that has a fix."
    [[ -n ${GITHUB_ACTIONS:-} ]] || cat "$box/found.txt"
    ;;
  *)
    failed="$failed $image"
    echo "The scanner failed with $code."
    tail -n 20 "$box/said.txt"
    ;;
  esac
done
test -z "$failed" || {
  echo "Failed:$failed. The top of .github/checks/image-holes.sh says how to see what it is, and where to write it down."
  exit 1
}

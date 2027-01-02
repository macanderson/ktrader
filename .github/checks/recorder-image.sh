#!/bin/bash
# The recorder's image: it builds, says what it runs, starts, and refuses to run without a
# key. Before that, the scripts of its server. CI runs this as turbo's task "image" of the
# recorder on a machine that is thrown away: the server has the same processor. It leaves the
# image behind as ktrader-recorder, and on main .github/workflows/ci.yml hands that one to the
# server.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
box=$(mktemp -d)
trap 'rm -rf "$box"' EXIT

shellcheck apps/recorder/deploy/build.sh apps/recorder/deploy/aws/*.sh .github/checks/recorder-*.sh

echo "== A new version starts by itself in a quiet minute, and the old one comes back when it does not record"
# As the administrator, because it installs the script and the units like on the server.
sudo bash .github/checks/recorder-releases.sh

echo "== The image says from which commit it was made and what it runs"
bash apps/recorder/deploy/build.sh ktrader-recorder
label() { docker image inspect --format "{{index .Config.Labels \"$1\"}}" ktrader-recorder; }
test "$(label commit)" = "$GITHUB_SHA"
label code | grep -xE '[0-9a-f]{16}'

# Runs the recorder like on the server, with the settings in recorder.env.
recorder() {
  docker run --rm --network none --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory "$1" \
    --env AWS_REGION=us-east-2 \
    --env RECORDER_PRIMARY=s3:a-bucket/trial \
    --env RECORDER_SECOND_COPY=none \
    --mount "type=bind,source=$box/recorder.env,target=/run/ktrader/recorder.env,readonly" \
    ktrader-recorder \
    node --env-file=/run/ktrader/recorder.env --import tsx src/main.ts "${@:2}"
}

echo "== Starts, reads its settings and refuses to run without a key"
# It must list what is missing and end with 78, before it connects to anything.
echo "RECORDER_FAMILIES=KXBTC15M" >"$box/recorder.env"
code=0
recorder 1g >"$box/out.txt" 2>&1 || code=$?
cat "$box/out.txt"
test "$code" = 78
grep -q KALSHI_API_KEY_ID "$box/out.txt"
# The S3 setting itself must be understood.
if grep -q RECORDER_PRIMARY "$box/out.txt"; then exit 1; fi

echo "== Says whether it accepts the settings, and records nothing"
# The server asks this before it stops the version that runs. The key is made up here.
{
  echo "KALSHI_API_KEY_ID=made-up"
  echo "KALSHI_PRIVATE_KEY=$(openssl genrsa 2048 | base64 -w0)"
} >"$box/recorder.env"
recorder 512m --check | tee "$box/out.txt"
grep -q "Nothing was recorded" "$box/out.txt"

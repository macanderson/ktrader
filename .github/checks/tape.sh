#!/bin/bash
# The recorder of every market (apps/tape, Go) and all of terraform/. Turbo's task "tape" of the
# repository: it is outside the pnpm workspace, so turbo.json lists its files by hand.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

echo "== Formatted, vetted, tested"
bash .github/checks/go.sh apps/tape . &
go=$!

echo "== Its Terraform is formatted and valid, and plans what it should"
# The folders share what they download: the AWS provider alone has several hundred megabytes.
plugins=$(mktemp -d)
tf() {
  docker run --rm -v "$PWD:/repo:ro" -v "$PWD/terraform:/repo/terraform" \
    -v "$plugins:/plugins" -e TF_PLUGIN_CACHE_DIR=/plugins \
    -w "/repo/terraform/$1" hashicorp/terraform:1.17.2 "${@:2}"
}
tf . fmt -check -recursive -diff
for folder in terraform/live/*; do
  root=${folder#terraform/}
  tf "$root" init -backend=false -input=false -lockfile=readonly
  tf "$root" validate
  tf "$root" test
done

echo "== The scripts of the servers"
shopt -s globstar
shellcheck terraform/**/*.sh apps/stella/deploy/*.sh apps/lake/**/*.sh apps/lake/ask/lake

echo "== The owner hears of a recorder that stops"
bash .github/checks/tape-alarm.sh

echo "== The recorders are upgraded one after the other"
node --test "terraform/live/platform/tests/*.test.mjs"

echo "== The walks through Kalshi's past wait, and tell how they are"
bash terraform/live/past/tests/scripts.sh

echo "== The recorders that the machines build know their settings"
bash .github/checks/tape-coins-commit.sh

wait "$go"
echo "All as it should be."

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
for root in live/platform live/stella live/data live/market live/backend live/frontend \
  live/lake live/studies live/cost; do
  tf "$root" init -backend=false -input=false -lockfile=readonly
  tf "$root" validate
  tf "$root" test
done

echo "== The scripts of the servers"
shellcheck terraform/run.sh terraform/live/platform/*.sh terraform/live/cost/*.sh \
  terraform/live/data/server/*.sh terraform/live/data/tests/*.sh \
  terraform/live/lake/*.sh terraform/live/lake/server/*.sh terraform/live/lake/tests/*.sh \
  terraform/live/studies/machine/*.sh apps/stella/deploy/*.sh \
  apps/lake/door/*.sh apps/lake/ask/*.sh apps/lake/ask/lake

echo "== The owner hears of a recorder that stops"
bash .github/checks/tape-alarm.sh

echo "== The recorder of the coins that the machine builds knows its settings"
bash .github/checks/tape-coins-commit.sh

wait "$go"
echo "All as it should be."

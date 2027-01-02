#!/bin/bash
# The recorder of every market (apps/tape, Go) and all of terraform/. Turbo's task "tape" of the
# repository: it is outside the pnpm workspace, so turbo.json lists its files by hand.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

echo "== Formatted, vetted, tested"
# go.mod names the version of Go, and the installed one fetches it.
(
  cd apps/tape
  # gofmt -d ends with 1 when it finds something, and in some versions with 0.
  test -z "$(gofmt -l .)" || {
    gofmt -d . || true
    exit 1
  }
  go mod verify
  go vet ./...
  go test -race ./...
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o /dev/null .
) &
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
for root in live/platform live/stella live/data live/market live/backend live/frontend; do
  tf "$root" init -backend=false -input=false -lockfile=readonly
  tf "$root" validate
  tf "$root" test
done

shellcheck terraform/run.sh terraform/live/platform/*.sh apps/stella/deploy/*.sh terraform/live/data/server/*.sh .github/checks/tape*.sh

echo "== The owner hears of a recorder that stops"
bash .github/checks/tape-alarm.sh

wait "$go"
echo "All as it should be."

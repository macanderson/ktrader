#!/bin/bash
# The lake (apps/lake), in the real ClickHouse of the version that the server runs. Each part is a
# task of turbo of its own, because each reads other files: turbo.json lists them by hand, as the
# lake is outside the pnpm workspace.
#   lake.sh sql         every recorded line becomes a row and back, the door, the questions, and the
#                       one command that switches the lake on, with a made-up aws and terraform
#   lake.sh loader [1/2]   the loader ends with the same rows wherever it is killed. With "1/2"
#                       the first half of its tests: loader-part.mjs
#   lake.sh past        the walk through Kalshi's past trades and candles
#   lake.sh reference   the recorder of Kalshi's reference data
# CLICKHOUSE may name the program when it is there already. Else this fetches it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [[ -z ${CLICKHOUSE:-} ]]; then
  box=$(mktemp -d)
  trap 'rm -rf "$box"' EXIT
  # The version, and the hash of its file from ClickHouse's own packages.
  read -r version hash <apps/lake/sql/clickhouse-version.txt
  file="clickhouse-common-static-$version-amd64.tgz"
  curl --fail --silent --show-error --location --retry 3 \
    --output "$box/$file" "https://packages.clickhouse.com/tgz/stable/$file"
  echo "$hash  $box/$file" | sha512sum --check --quiet
  tar -xzf "$box/$file" -C "$box"
  rm "$box/$file"
  export CLICKHOUSE="$box/clickhouse-common-static-$version/usr/bin/clickhouse"
fi

case ${1:-} in
sql)
  # One after the other: each starts servers of its own.
  node --test "apps/lake/sql/*.test.mjs"
  node --test "apps/lake/door/*.test.mjs"
  node --test "apps/lake/ask/*.test.mjs"
  node --test "terraform/live/lake/tests/*.test.mjs"
  ;;
loader)
  # A test that no part has is never run. So Go says which there are, and not only the names in the files.
  known=$(node .github/checks/loader-part.mjs 1/1 --list)
  there=$(cd apps/lake && go test -race -list '^(Test|Fuzz|Example)' ./...)
  forgotten=$(grep -E '^(Test|Fuzz|Example)' <<<"$there" | grep -vxF -f <(echo "$known") || true)
  if [[ -n $forgotten ]]; then
    echo "No part runs these. Have loaderTests in .github/checks/loader-part.mjs find them:" >&2
    echo "$forgotten" >&2
    exit 1
  fi
  run=$(node .github/checks/loader-part.mjs "${2:-1/1}")
  # With the time of each test, by which they are shared out.
  bash .github/checks/go.sh apps/lake . -timeout 40m -v -run "$run" | grep -v '^=== '
  ;;
past) bash .github/checks/go.sh apps/lake/past ./cmd/past ;;
reference) bash .github/checks/go.sh apps/lake/reference . ;;
*)
  echo "Which part? sql, loader, past or reference." >&2
  exit 64
  ;;
esac

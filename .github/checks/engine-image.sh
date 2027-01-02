#!/bin/bash
# The engine's image: it builds, starts, and refuses to run without its settings. CI runs this
# as turbo's task "image" of the engine. The servers in AWS have the same processor.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(mktemp)
trap 'rm -f "$out"' EXIT

shellcheck .github/checks/engine-image.sh

docker build -f apps/engine/deploy/Dockerfile -t ktrader-engine .

echo "== Holds no npm and no pnpm"
docker run --rm --network none ktrader-engine sh -c '! command -v npm && ! command -v pnpm'

# Started like in AWS, but without its settings. It must list everything that
# is missing and end with 78, before it connects to anything.
refuses() {
  code=0
  docker run --rm --network none --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory 1g \
    "$@" ktrader-engine >"$out" 2>&1 || code=$?
  cat "$out"
  test "$code" = 78
  for name in DATABASE_URL VALKEY_URL VALKEY_AUTH_TOKEN KALSHI_API_KEY_ID KALSHI_PRIVATE_KEY; do
    grep -q "$name" "$out"
  done
}
refuses
grep -q "CONTRACT_PACKAGES is not set" "$out"
# The sample is in the image. ktrader's own package is not.
refuses --env CONTRACT_PACKAGES=@ktrader/contracts/sample
if grep -q CONTRACT_PACKAGES "$out"; then exit 1; fi
refuses --env CONTRACT_PACKAGES=@macanderson/ktrader-contracts
grep -q "@macanderson/ktrader-contracts, which is not installed here" "$out"

#!/bin/bash
# Builds the recorder's image from this checkout, in CI and on the server alike:
#   bash apps/recorder/deploy/build.sh <name of the image>
# Its labels say from which commit it was made ("commit") and what it runs ("code": code.mjs).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

docker build -f apps/recorder/deploy/Dockerfile \
  --label "commit=$(git rev-parse HEAD)" \
  --label "org.opencontainers.image.source=https://github.com/macanderson/ktrader" \
  -t "$1" .
code=$(docker run --rm --network none "$1" node deploy/code.mjs)
# Only the label is new here. The rest is the image from above.
docker build --label "code=$code" -t "$1" - <<<"FROM $1"

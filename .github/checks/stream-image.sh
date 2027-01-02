#!/bin/bash
# The stream's image: it builds, starts, refuses to run without its settings, and holds nothing
# that the stream does not need. CI runs this as turbo's task "image" of the stream. The
# servers in AWS have the same processor.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(mktemp)
trap 'rm -f "$out"' EXIT

shellcheck .github/checks/stream-image.sh

docker build -f apps/stream/deploy/Dockerfile -t ktrader-stream .

echo "== Holds no npm and no pnpm"
docker run --rm --network none ktrader-stream sh -c '! command -v npm && ! command -v pnpm'

echo "== Starts, reads its settings and refuses to run without them"
# Started like in AWS, but without its settings. It must list everything that
# is missing and end with 78, before it connects to anything.
code=0
docker run --rm --network none --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges --memory 512m \
  ktrader-stream >"$out" 2>&1 || code=$?
cat "$out"
test "$code" = 78
for name in DATABASE_URL VALKEY_URL VALKEY_AUTH_TOKEN STREAM_TOKEN_PUBLIC_KEY; do
  grep -q "$name" "$out"
done

echo "== Holds its own packages and nothing else"
# Nothing that only the web app needs, and no model or strategy.
# shellcheck disable=SC2016
docker run --rm --network none ktrader-stream node -e '
  const { readdirSync, readFileSync } = require("node:fs")
  const read = (path) =>
    JSON.parse(readFileSync(`/app/${path}/package.json`, "utf8")).dependencies
  const own = { ...read("apps/stream"), ...read("packages/core"), ...read("packages/db") }
  const inStore = readdirSync("/app/node_modules/.pnpm")
  const web = Object.keys({ ...read("apps/web"), ...read("packages/ui") })
    .filter((name) => !(name in own))
    .filter((name) =>
      inStore.some((one) => one.startsWith(`${name.replace("/", "+")}@`)))
  const sources = ["apps", "packages"].flatMap((folder) =>
    readdirSync(`/app/${folder}`)
      .filter((name) => readdirSync(`/app/${folder}/${name}`).length > 1)
      .map((name) => `${folder}/${name}`))
  console.log({ web, sources })
  const allowed = ["apps/stream", "packages/core", "packages/db"]
  process.exit(web.length === 0 && sources.join() === allowed.join() ? 0 : 1)
'

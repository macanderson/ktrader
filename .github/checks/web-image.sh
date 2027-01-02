#!/bin/bash
# The web app's image: it builds, starts, stays locked, runs no scheduled job, and ends cleanly.
# The gap scanner (apps/gap-scan) in it starts too.
# CI runs this as turbo's task "image" of the web app. The servers in AWS have the same
# processor. It leaves the image behind as ktrader-web, and on main .github/workflows/ci.yml hands
# that one to the server.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
trap 'docker rm --force web >/dev/null 2>&1 || true' EXIT

shellcheck .github/checks/web-image.sh

# BRANCH is "main" only for the image that is handed to the server. It is the word with which the
# image may change the tables: packages/db/scripts/migrate-live.ts.
docker build -f apps/web/deploy/Dockerfile -t ktrader-web \
  --build-arg COMMIT="$GITHUB_SHA" --build-arg BRANCH="${BRANCH:-}" .

echo "== Starts, stays locked, runs no job and ends cleanly"
# Started like in AWS, with a made-up key, no network and no store.
docker run --detach --name web --network none --read-only --tmpfs /tmp \
  --tmpfs /app/apps/web/.next/cache:uid=1000,gid=1000 \
  --cap-drop ALL --security-opt no-new-privileges --memory 3g \
  --env OWNER_ACCESS_KEY=made-up-key-for-this-check-0123456789 \
  --env CRON_SECRET=made-up-secret-for-this-check ktrader-web
ask() {
  # shellcheck disable=SC2016
  docker exec web node -e '
    const [path, secret] = process.argv.slice(1)
    fetch(`http://127.0.0.1:3000${path}`, {
      redirect: "manual",
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    }).then(async (answer) => console.log(answer.status, (await answer.text()).slice(0, 300)),
      () => process.exit(1))' "$@"
}
for _ in $(seq 30); do
  if ask /sign-in >/dev/null; then break; fi
  sleep 1
done
ask /sign-in | grep '^200 '
ask /api/bot | grep '^401 '
ask /api/cron/news made-up-secret-for-this-check | grep '^503 .*not_here'
docker stop --time 60 web
docker logs web
# 143 is how Next.js ends after SIGTERM. 137 would mean that it had to be killed.
test "$(docker inspect --format '{{.State.ExitCode}}' web)" = 143

echo "== Holds nothing that only installs or develops"
# npm, pnpm and drizzle-kit, which packages/db develops with. When it is back: a package names it as an
# optional peer, and pnpm fills that from the workspace. `pnpm --filter web... why drizzle-kit --prod`
# says which one.
# shellcheck disable=SC2016
docker run --rm --network none ktrader-web node -e '
  const { readdirSync } = require("node:fs")
  const left = [
    ...readdirSync("/usr/local/lib/node_modules"),
    ...readdirSync("/app/node_modules/.pnpm").filter((name) => name.startsWith("drizzle-kit@")),
  ]
  console.log({ left })
  process.exit(left.length === 0 ? 0 : 1)
'

echo "== The gap scanner in it asks for its key"
# 78 tells systemd not to start it again and again.
docker run --rm --entrypoint cat ktrader-web deploy/aws/gap-scan.version | grep -E '^[0-9a-f]{16}$'
code=0
said=$(docker run --rm --network none --read-only --tmpfs /tmp --workdir /app/apps/gap-scan \
  ktrader-web node --import tsx src/main.ts) || code=$?
echo "$said"
test "$code" = 78
grep -q "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY are not set" <<<"$said"

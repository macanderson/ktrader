#!/bin/bash
# The web app's image: it builds, starts, stays locked, runs no scheduled job, and ends cleanly.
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

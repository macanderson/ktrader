#!/bin/bash
# The new migrations on a real Postgres of the version of production, from the tables that the
# commit before left: packages/db/scripts/upgrade-check.ts. Every other test of the database runs
# on PGlite, which has one session.
#   migrations.sh [commit before]
# The default is HEAD^1: main without this change for the merge that CI checks out for a pull
# request, and the commit before on main. So the checkout needs two commits.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
before=$(git rev-parse --verify "${1:-HEAD^1}^{commit}")

# To renew the hash: docker buildx imagetools inspect postgres:18
image=postgres:18@sha256:6ffe8a1f493d046f17c6ba72238347d9b9c63bf90d1dd385ecee394942eaf8bc
server=$(docker run --detach --rm --env POSTGRES_PASSWORD=made-up --publish 127.0.0.1::5432 "$image")
trap 'docker rm --force "$server" >/dev/null' EXIT
# Over the network: while the image sets itself up, its server answers on the socket alone.
for _ in $(seq 60); do
  docker exec "$server" pg_isready --quiet --host 127.0.0.1 --username postgres && break
  sleep 1
done
address=$(docker port "$server" 5432/tcp)
pnpm --filter @ktrader/db exec tsx scripts/upgrade-check.ts \
  "$before" "postgres://postgres:made-up@$address/postgres"

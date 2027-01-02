#!/bin/bash
# `lake`, for people in a session and for the units: the program of apps/lake with this machine's settings.
set -euo pipefail
# A question is not the loader's work and never gets the loader's login: apps/lake/ask asks as `author`.
[[ ${1:-} != ask ]] || exec /usr/local/libexec/ktrader-lake-ask/lake "$@"
# Root's rebuild stops the loader first and starts it again: rebuild.sh, which comes back here as ktrader-lake.
[[ ${1:-} != rebuild || $EUID != 0 ]] || exec /usr/local/bin/ktrader-lake-rebuild
set -a
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# shellcheck source=/dev/null
. /etc/ktrader/fast-days.conf
# Where the app keeps its documents, our bots' records for the lake among them: ../data/buckets.tf. lake.conf is
# written once, at the first boot, so the name is made here.
DOCUMENTS_BUCKET=${DOCUMENTS_BUCKET:-ktrader-documents-${LAKE_BUCKET#ktrader-lake-}}
set +a
# The login of the loader, in the names that ClickHouse's own programs read: apps/lake/door/README.md.
[[ -r /etc/ktrader/login/loader ]] || {
  echo "lake runs as root or as ktrader-lake: only they may read the loader's password. With sudo it works." >&2
  exit 1
}
export CLICKHOUSE_USER=loader CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/loader)
# The name that the AWS libraries read.
export AWS_REGION=$REGION
# One loader or one rebuild at a time, whoever starts it: apps/lake/lock.go.
export LAKE_LOCK=/var/lib/ktrader-lake/lock
exec /usr/local/libexec/ktrader-lake "$@"

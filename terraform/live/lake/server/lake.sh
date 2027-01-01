#!/bin/bash
# `lake`, for people in a session and for the units: the program of apps/lake with this machine's settings.
set -euo pipefail
# A question is not the loader's work and never gets the loader's login: apps/lake/ask asks as `author`.
[[ ${1:-} != ask ]] || exec /usr/local/libexec/ktrader-lake-ask/lake "$@"
set -a
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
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
exec /usr/local/libexec/ktrader-lake "$@"

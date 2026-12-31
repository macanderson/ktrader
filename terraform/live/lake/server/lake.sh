#!/bin/bash
# `lake`, for people in a session and for the units: the program of apps/lake with this machine's settings.
set -euo pipefail
set -a
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
set +a
# The name that the AWS libraries read.
export AWS_REGION=$REGION
exec /usr/local/libexec/ktrader-lake "$@"

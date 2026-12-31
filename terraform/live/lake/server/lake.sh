#!/bin/bash
# `lake`, for people in a session and for the units: the program of apps/lake with this machine's settings.
set -euo pipefail
set -a
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# The name that the AWS libraries read.
AWS_REGION=$REGION
set +a
exec /usr/local/libexec/ktrader-lake "$@"

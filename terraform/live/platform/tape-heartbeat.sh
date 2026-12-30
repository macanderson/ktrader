#!/bin/bash
# Once a minute, what a recorder says of itself. `Heartbeat` while its health page is ok:
# silence is that alarm (`tape_silent` in tape.tf), so a machine that is gone, a process
# that ended, and one with a problem all send nothing. `Incomplete` while Kalshi refuses
# something (`tape_incomplete`). .github/checks/tape-alarm.sh tries it.
set -euo pipefail
page() {
  curl --silent --max-time 20 --output /dev/null --write-out '%{http_code}' \
    "http://127.0.0.1:${TAPE_HEALTH_PORT:-8788}$1" || true
}
beat() {
  aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace ktrader/tape \
    --metric-name "$1" --dimensions "Node=$TAPE_NODE" --value 1
}
if [[ $(page /health) == 200 ]]; then beat Heartbeat; fi
if [[ $(page /health/complete) == 503 ]]; then beat Incomplete; fi

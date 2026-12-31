#!/bin/bash
# Once a minute, the server's sign of life: while it and the engine answer, and a disk has room.
# Silence is the alarm (`silent` in terraform/live/stella/main.tf).
set -euo pipefail
code=$(curl --silent --max-time 10 --output /dev/null --write-out '%{http_code}' \
  "http://127.0.0.1:${CODING_PORT:-8090}/healthz" || true)
used=$(df --output=pcent "${CODING_DIR:-/srv/stella}" / | tr -dc '0-9\n' | sort -n | tail -1)
if [[ $code != 200 || $used -ge 95 ]]; then
  echo "Not well: /healthz says $code, and a disk is $used% full." >&2
  exit 1
fi
aws cloudwatch put-metric-data --namespace ktrader/stella --metric-name Heartbeat --value 1

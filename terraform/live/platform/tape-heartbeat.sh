#!/bin/bash
# A recorder's sign of life, once a minute. Silence is the alarm (`tape_silent` in tape.tf),
# so a machine that is gone, a process that ended, and one whose health page names a problem
# all send nothing. .github/checks/tape-heartbeat.sh tries it.
set -euo pipefail
curl --fail --silent --show-error --max-time 20 --output /dev/null \
  "http://127.0.0.1:${TAPE_HEALTH_PORT:-8788}/health"
aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace ktrader/tape \
  --metric-name Heartbeat --dimensions "Node=$TAPE_NODE" --value 1

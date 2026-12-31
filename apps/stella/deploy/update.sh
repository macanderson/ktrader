#!/bin/bash
# Brings the machine to the version that terraform/live/stella/main.tf names. Every five minutes.
# Nothing of the machine is replaced, and the sessions go on where they were.
set -euo pipefail
wanted=$(aws ssm get-parameter --name "$CODING_PARAMETERS/COMMIT" --query Parameter.Value --output text)
[[ $wanted =~ ^[0-9a-f]{40}$ ]]
[[ $wanted != $(cat /etc/stella/commit 2>/dev/null || true) ]] || exit 0
cd /opt/ktrader
git fetch --quiet --depth 1 https://github.com/macanderson/ktrader.git "$wanted"
git checkout --quiet --force FETCH_HEAD
exec apps/stella/deploy/install.sh

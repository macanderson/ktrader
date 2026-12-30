#!/bin/bash
# `ktrader-bot heartbeat` tells AWS only when the bot shows a sign of life. The
# tools of the server are stand-ins here, so nothing leaves this machine.
# CI has written /etc/ktrader/aws.conf before.
set -euo pipefail

script=$PWD/apps/bot/deploy/aws/ktrader-bot.sh
folder=$(mktemp -d)
PATH=$folder:$PATH
export CALLS=$folder/calls
# systemd names it on the server. What the owner was told is kept there.
export STATE_DIRECTORY=$folder/state

printf '#!/bin/bash\nexit 1\n' >"$folder/systemctl" # Place b is not in use, so a is.
# shellcheck disable=SC2016
printf '#!/bin/bash\necho "aws $*" >>"$CALLS"\n' >"$folder/aws"
chmod +x "$folder"/*

bot() { # The answer of the check inside the container.
  # shellcheck disable=SC2016
  printf '#!/bin/bash\necho "docker $*" >>"$CALLS"\nexit %s\n' "$1" >"$folder/docker"
  chmod +x "$folder/docker"
  : >"$CALLS"
  rm -rf "$STATE_DIRECTORY"
}

bot 0
bash "$script" heartbeat
cat "$CALLS"
grep -q "ktrader-bot:a node .*deploy/aws/heartbeat.mjs" "$CALLS"
grep -q "aws cloudwatch put-metric-data .*--metric-name Heartbeat --value 1" "$CALLS"

bot 1
if bash "$script" heartbeat; then
  echo "A silent bot must not look alive."
  exit 1
fi
# It may still read its settings from AWS, to ask how the jobs are doing.
if grep -v "^aws ssm get-parameter " "$CALLS" | grep "^aws"; then
  echo "A silent bot must not send a sign of life."
  exit 1
fi

#!/bin/bash
# `ktrader-bot heartbeat` tells AWS only when the bot shows a sign of life. The
# tools of the server are stand-ins here, so nothing leaves this machine.
# CI has written /etc/ktrader/aws.conf before.
set -euo pipefail

script=$PWD/apps/bot/deploy/aws/ktrader-bot.sh
folder=$(mktemp -d)
PATH=$folder:$PATH
export CALLS=$folder/calls

printf '#!/bin/bash\nexit 1\n' >"$folder/systemctl" # Place b is not in use, so a is.
# shellcheck disable=SC2016
printf '#!/bin/bash\necho "aws $*" >>"$CALLS"\n' >"$folder/aws"
chmod +x "$folder"/*

bot() { # The answer of the check inside the container.
  # shellcheck disable=SC2016
  printf '#!/bin/bash\necho "docker $*" >>"$CALLS"\nexit %s\n' "$1" >"$folder/docker"
  chmod +x "$folder/docker"
  : >"$CALLS"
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
if grep -q "^aws" "$CALLS"; then
  echo "A silent bot must not send a sign of life."
  exit 1
fi

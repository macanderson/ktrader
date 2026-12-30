#!/bin/bash
# Starts or stops a run of the bot without the web app, from your own computer:
#
#   pnpm bot:run status
#   pnpm bot:run start paper|real [hours]
#   pnpm bot:run stop paper|real [sell|hold]
#
# What each does: apps/bot/src/run-command.ts.
set -euo pipefail

say() { echo "bot:run: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

# shellcheck source-path=SCRIPTDIR source=server.sh
. "$(dirname "$0")/server.sh"

usage="use: pnpm bot:run status | start paper|real [hours] | stop paper|real [sell|hold]"
words="$*"
[[ $words =~ ^(status|start\ (paper|real)(\ [0-9]+(\.[0-9]+)?)?|stop\ (paper|real)(\ (sell|hold))?)$ ]] ||
  fail "$usage"

on_server "running \"$words\"" "run $words"

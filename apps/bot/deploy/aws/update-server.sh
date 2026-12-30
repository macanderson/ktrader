#!/bin/bash
# Brings the bot's server to another version, from your own computer:
#
#   pnpm bot:update <commit>
#
# The Bot page shows the commit. This finds the server and runs `ktrader-bot
# update` on it through AWS Session Manager. The server checks that the commit is
# on main, and it keeps the old bot when the new one does not come up.
set -euo pipefail

say() { echo "bot:update: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

commit=${1:-}
[[ $# -eq 1 && $commit =~ ^[0-9a-f]{40}$ ]] ||
  fail "give the whole commit that the Bot page shows, 40 letters and digits: pnpm bot:update <commit>"

# shellcheck source-path=SCRIPTDIR source=server.sh
. "$(dirname "$0")/server.sh"

say "It is done when it says \"ktrader-bot: updated.\" or \"ktrader-bot: nothing to do.\" Keep this window open until then."
on_server "updating the bot to $commit" "update $commit"

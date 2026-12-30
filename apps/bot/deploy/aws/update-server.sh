#!/bin/bash
# Brings the bot's server to another version, from your own computer:
#
#   pnpm bot:update <commit>
#
# The Bot page shows the commit. This finds the server and runs `ktrader-bot
# update` on it through AWS Session Manager. The server checks that the commit is
# on main, and it keeps the old bot when the new one does not come up.
set -euo pipefail

# Named here and not taken from the shell, which may be set to another account.
AWS=(aws --profile ktrader --region us-east-2)
STACK=ktrader-recorder

say() { echo "bot:update: $*"; }
fail() {
  say "$*" >&2
  exit 1
}

commit=${1:-}
[[ $# -eq 1 && $commit =~ ^[0-9a-f]{40}$ ]] ||
  fail "give the whole commit that the Bot page shows, 40 letters and digits: pnpm bot:update <commit>"

command -v aws >/dev/null || fail "the AWS CLI is missing: brew install awscli"
command -v session-manager-plugin >/dev/null ||
  fail "the Session Manager plugin is missing: brew install --cask session-manager-plugin"

server=$("${AWS[@]}" cloudformation describe-stack-resource \
  --stack-name "$STACK" --logical-resource-id Server \
  --query StackResourceDetail.PhysicalResourceId --output text) ||
  fail "AWS did not say which server runs the bot. Nothing was changed."
[[ $server == i-* ]] || fail "the stack $STACK has no server. Nothing was changed."

say "updating the bot on $server to $commit."
say "It is done when it says \"ktrader-bot: updated.\" or \"ktrader-bot: nothing to do.\" Keep this window open until then."
# AWS does not hand on how the command ended, so the words above are what counts.
"${AWS[@]}" ssm start-session --target "$server" \
  --document-name AWS-StartInteractiveCommand \
  --parameters "{\"command\":[\"sudo /usr/local/bin/ktrader-bot update $commit\"]}"

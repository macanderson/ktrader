#!/bin/bash
# `pnpm bot:update` sends one update to the bot's server, and nothing at all when
# the commit is not a whole one. The AWS tools are stand-ins here, so nothing
# leaves this machine.
set -euo pipefail

folder=$(mktemp -d)
PATH=$folder:$PATH
export CALLS=$folder/calls

# shellcheck disable=SC2016
printf '#!/bin/bash\necho "aws $*" >>"$CALLS"\n[[ $* != *cloudformation* ]] || echo "$SERVER"\n' >"$folder/aws"
printf '#!/bin/bash\n' >"$folder/session-manager-plugin"
chmod +x "$folder"/*

# What `pnpm bot:update` runs.
script=$(jq -er '.scripts["bot:update"]' package.json)
update() {
  : >"$CALLS"
  bash -c "$script \"\$@\"" bot:update "$@"
}
refuses() {
  if update "$@"; then
    echo "It must refuse: $*"
    exit 1
  fi
}

commit=0123456789abcdef0123456789abcdef01234567
export SERVER=i-0123456789abcdef0

update "$commit"
cat "$CALLS"
test "$(wc -l <"$CALLS")" -eq 2
grep -Fqx "aws --profile ktrader --region us-east-2 ssm start-session --target $SERVER --document-name AWS-StartInteractiveCommand --parameters {\"command\":[\"sudo /usr/local/bin/ktrader-bot update $commit\"]}" "$CALLS"

for wrong in "" main "${commit:0:7}" "${commit}0" "$commit; reboot"; do
  refuses "$wrong"
  test ! -s "$CALLS"
done
refuses
test ! -s "$CALLS"
refuses "$commit" "$commit"
test ! -s "$CALLS"

SERVER=None
refuses "$commit"
if grep -q "start-session" "$CALLS"; then
  echo "Without a server there is nothing to update."
  exit 1
fi

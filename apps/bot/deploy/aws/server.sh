# shellcheck shell=bash
# Sourced by the scripts that run `ktrader-bot` on the bot's server from your own
# computer, through AWS Session Manager.

# Named here and not taken from the shell, which may be set to another account.
AWS=(aws --profile ktrader --region us-east-2)
# The bot has a server of its own, or it is a guest on the recorder's
# (docs/bot-on-aws.md). Asked in this order.
STACKS=(ktrader-bot ktrader-recorder)

# Prints the server that runs the bot. Goes on to the next stack only when AWS says that
# there is no such stack: after any other error nobody knows where the bot is.
bot_server() {
  local stack said errors
  errors=$(mktemp)
  for stack in "${STACKS[@]}"; do
    if said=$("${AWS[@]}" cloudformation describe-stack-resource \
      --stack-name "$stack" --logical-resource-id Server \
      --query StackResourceDetail.PhysicalResourceId --output text 2>"$errors"); then
      rm -f "$errors"
      [[ $said == i-* ]] || fail "the stack $stack has no server. Nothing was changed."
      echo "$said"
      return
    fi
    if ! grep -q "Stack .*does not exist" "$errors"; then
      cat "$errors" >&2
      rm -f "$errors"
      fail "AWS did not say which server runs the bot. Nothing was changed."
    fi
  done
  rm -f "$errors"
  fail "AWS has neither the stack ${STACKS[0]} nor ${STACKS[1]}. Nothing was changed."
}

# Runs `sudo ktrader-bot $2` on the server. $2 is put into the command as it is,
# so the caller lets only words through that it knows. $1 names the caller.
on_server() {
  command -v aws >/dev/null || fail "the AWS CLI is missing: brew install awscli"
  command -v session-manager-plugin >/dev/null ||
    fail "the Session Manager plugin is missing: brew install --cask session-manager-plugin"

  local server
  server=$(bot_server) || exit 1

  say "$1 on $server."
  # AWS does not hand on how the command ended, so what it prints is what counts.
  "${AWS[@]}" ssm start-session --target "$server" \
    --document-name AWS-StartInteractiveCommand \
    --parameters "{\"command\":[\"sudo /usr/local/bin/ktrader-bot $2\"]}"
}

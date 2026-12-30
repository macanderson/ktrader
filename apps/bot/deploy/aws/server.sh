# shellcheck shell=bash
# Sourced by the scripts that run `ktrader-bot` on the bot's server from your own
# computer, through AWS Session Manager.

# Named here and not taken from the shell, which may be set to another account.
AWS=(aws --profile ktrader --region us-east-2)
STACK=ktrader-recorder

# Runs `sudo ktrader-bot $2` on the server. $2 is put into the command as it is,
# so the caller lets only words through that it knows. $1 names the caller.
on_server() {
  command -v aws >/dev/null || fail "the AWS CLI is missing: brew install awscli"
  command -v session-manager-plugin >/dev/null ||
    fail "the Session Manager plugin is missing: brew install --cask session-manager-plugin"

  local server
  server=$("${AWS[@]}" cloudformation describe-stack-resource \
    --stack-name "$STACK" --logical-resource-id Server \
    --query StackResourceDetail.PhysicalResourceId --output text) ||
    fail "AWS did not say which server runs the bot. Nothing was changed."
  [[ $server == i-* ]] || fail "the stack $STACK has no server. Nothing was changed."

  say "$1 on $server."
  # AWS does not hand on how the command ended, so what it prints is what counts.
  "${AWS[@]}" ssm start-session --target "$server" \
    --document-name AWS-StartInteractiveCommand \
    --parameters "{\"command\":[\"sudo /usr/local/bin/ktrader-bot $2\"]}"
}

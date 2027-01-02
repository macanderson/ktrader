# shellcheck shell=bash
# Sourced by ../../run.sh before a plan or an apply of this root: TF_VAR_mails, the confirmed addresses of the
# alarms' topic. They lie in the state, in our own private bucket, and never in this repository.
if [[ -z ${TF_VAR_mails:-} ]]; then
  if [[ -z ${TF_VAR_alarm_topic:-} ]]; then
    echo "There is no topic for alarms, so nobody to mail: \"The alarm\" in docs/bot-on-aws.md." >&2
    exit 1
  fi
  TF_VAR_mails=$(aws sns list-subscriptions-by-topic --topic-arn "$TF_VAR_alarm_topic" --output json \
    --query "Subscriptions[?Protocol=='email' && starts_with(SubscriptionArn, 'arn:')].Endpoint")
  export TF_VAR_mails
fi

#!/usr/bin/env bash
# Terraform with the state in this account's own bucket. The repository is public, so
# account numbers are looked up here and never written down.
#
#   terraform/run.sh plan             the recorders: live/platform
#   terraform/run.sh stella plan      Stella's server: live/stella
#   terraform/run.sh backend plan     the web app as a server: live/backend
#   terraform/run.sh lake plan        the lake's server: live/lake. To switch it on: live/lake/up.mjs
#   terraform/run.sh past plan        the machine that fetches Kalshi's past: live/past
set -euo pipefail
# Terraform reads the first name, the AWS CLI the second.
export AWS_REGION=us-east-2 AWS_DEFAULT_REGION=us-east-2
# Keys in the environment, as in a cloud session, need no profile.
if [[ -z ${AWS_ACCESS_KEY_ID:-} ]]; then export AWS_PROFILE="${AWS_PROFILE:-ktrader}"; fi
root=platform
if [[ -d $(dirname "$0")/live/${1:-} && -n ${1:-} ]]; then
  root=$1
  shift
fi
cd "$(dirname "$0")/live/$root"
account=$(aws sts get-caller-identity --query Account --output text)
state="ktrader-terraform-$account"

if ! aws s3api head-bucket --bucket "$state" >/dev/null 2>&1; then
  aws s3api create-bucket --bucket "$state" \
    --create-bucket-configuration "LocationConstraint=$AWS_REGION" >/dev/null
  aws s3api put-public-access-block --bucket "$state" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-versioning --bucket "$state" --versioning-configuration Status=Enabled
fi

# An alarm mails the owner through the topic of the bot's stack. Only that address is read:
# the keys beside it would end up in the state. A name that is missing is no error to AWS.
TF_VAR_alarm_topic=$(aws ssm get-parameters --output text \
  --names /ktrader/recorder/ALARM_TOPIC /ktrader/bot/ALARM_TOPIC --query "Parameters[0].Value || ''")
# A stack from before that parameter has the topic all the same. Do not make the parameter by
# hand: the bot's script reads it as well, and the stack could not create its own later.
if [[ -z $TF_VAR_alarm_topic ]]; then
  TF_VAR_alarm_topic=$(aws sns list-topics --output text \
    --query "Topics[?contains(TopicArn, ':ktrader-recorder-Alarms-')].TopicArn | [0] || ''")
fi
export TF_VAR_alarm_topic
if [[ -z $TF_VAR_alarm_topic ]]; then
  echo "Nobody will hear of a machine that stops: the bot's stack has no address for alarms." \
    "\"The alarm\" in docs/bot-on-aws.md says how to set it." >&2
fi

# Both recorders made anew or stopped at once is a gap that nothing fills. What an apply touches, also through what depends on
# what, only its plan says. So here a plan is saved first, and one that touches both is refused.
if [[ $root == platform && ${1:-} == apply && ! -f ${*: -1} ]]; then
  echo "Without a saved plan an apply can take both recorders away at once. The upgrade, one after the other:" \
    "node terraform/live/platform/up.mjs. By hand: plan -out=<full path> with -target=, then apply <full path>." >&2
  exit 1
fi

# What a root needs to know that stands in no file of it. `lake`, `cost` and `past` have one.
if [[ -f before.sh && ${1:-} =~ ^(plan|apply|destroy|refresh|import|console)$ ]]; then
  # shellcheck source=terraform/live/lake/before.sh
  . ./before.sh
fi

terraform init -input=false -reconfigure -lockfile=readonly -backend-config="bucket=$state" >/dev/null
# The provider of Vercel wants this name. `backend` keeps its DNS records there.
export VERCEL_API_TOKEN="${VERCEL_API_TOKEN:-${VERCEL_TOKEN:-}}"
if [[ $root == platform && ${1:-} == apply ]]; then
  machines=$(terraform show -no-color "${*: -1}" | grep -cE '^ *# aws_instance\.tape\["[a-z]+"\] (must|will) be ' || true)
  if ((machines > 1)); then
    echo "This plan takes both recorders away at once. One after the other: node terraform/live/platform/up.mjs." >&2
    exit 1
  fi
fi
exec terraform "$@"

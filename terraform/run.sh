#!/usr/bin/env bash
# Terraform with the state in this account's own bucket. The repository is public, so
# account numbers are looked up here and never written down.
#
#   terraform/run.sh plan
#   terraform/run.sh apply
set -euo pipefail
export AWS_PROFILE="${AWS_PROFILE:-ktrader}" AWS_REGION=us-east-2
cd "$(dirname "$0")/live/platform"
account=$(aws sts get-caller-identity --query Account --output text)
state="ktrader-terraform-$account"

if ! aws s3api head-bucket --bucket "$state" 2>/dev/null; then
  aws s3api create-bucket --bucket "$state" \
    --create-bucket-configuration "LocationConstraint=$AWS_REGION" >/dev/null
  aws s3api put-public-access-block --bucket "$state" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-versioning --bucket "$state" --versioning-configuration Status=Enabled
fi
terraform init -input=false -reconfigure -lockfile=readonly -backend-config="bucket=$state" >/dev/null
exec terraform "$@"

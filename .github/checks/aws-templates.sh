#!/bin/bash
# The templates of both servers are valid, each server reads its own parameters only, and there
# is an alarm when the bot is silent. Turbo's task "aws-templates" of the repository.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

shellcheck .github/checks/aws-templates.sh
pipx install cfn-lint==1.64.0
cfn=$(pipx environment --value PIPX_LOCAL_VENVS)/cfn-lint/bin
"$cfn/cfn-lint" --regions us-east-2 --template apps/bot/deploy/aws/stack.yaml apps/recorder/deploy/aws/stack.yaml
"$cfn/python" .github/checks/stacks.py

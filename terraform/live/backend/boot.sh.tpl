#!/bin/bash
# First boot of a machine of the backend. Log: journalctl -u cloud-final. The scripts it runs are
# apps/web/deploy/aws of the repository, which is public. docs/web-on-aws.md has the settings.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -q -y --no-install-recommends docker.io unattended-upgrades unzip git curl

aws=2.44.11
file=$(mktemp)
curl --fail --silent --show-error --retry 5 -o "$file" "https://awscli.amazonaws.com/awscli-exe-linux-aarch64-$aws.zip"
echo "663700dbba5c4ec99927bf5b05e136d57f58914f5cf19df19837a0b567d5064b  $file" | sha256sum --check --quiet
unzip -q "$file" -d /opt/aws-new
/opt/aws-new/aws/install --bin-dir /usr/local/bin --install-dir /opt/aws-cli
rm -rf "$file" /opt/aws-new

install -d -m 0755 /etc/ktrader /etc/ktrader/ca
echo "REGION=${region}" >/etc/ktrader/aws.conf
cat >/etc/ktrader/web.env <<'X'
PORT=${port}
AWS_REGION=${region}
KTRADER_BALANCER=on
KTRADER_MCP_HOST=${mcp_host}
KTRADER_JOBS=${jobs}
%{ if jobs_at != "" ~}
KTRADER_ADDRESS=${jobs_at}
%{ endif ~}
DATABASE_POOL_SIZE=10
JOURNAL_LIMIT_MB=50000
X
aws ssm get-parameter --region "${region}" --name /ktrader/database/CA --query Parameter.Value --output text \
  >/etc/ktrader/ca/ca.pem

git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
apps/web/deploy/aws/ktrader-web.sh setup
ktrader-web update ${commit}

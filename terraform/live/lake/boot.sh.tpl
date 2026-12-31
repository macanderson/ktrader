#!/bin/bash
# First boot of the lake's server. Log: journalctl -u cloud-final. tests/boot.sh runs it on a made-up machine.
set -euxo pipefail
mkdir -p /etc/ktrader
cat > /etc/ktrader/lake.conf <<'CONF'
REGION=${region}
LAKE_BUCKET=${lake}
TAPE_BUCKET=${tape}
MARKET_BUCKET=${market}
HOLD_DAYS=${hold_days}
CONF
dnf install -y git
# The repository is public, and the commit names every byte of it.
git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
bash terraform/live/lake/server/install.sh

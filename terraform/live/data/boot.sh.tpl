#!/bin/bash
# First boot of the database server. Log: journalctl -u cloud-final.
set -euxo pipefail
mkdir -p /etc/ktrader
cat > /etc/ktrader/database.conf <<'X'
VOLUME=${volume}
REGION=${region}
BUCKET=${bucket}
ADDRESS=${address}
X
# The repository is public, and the commit names every byte of it.
git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
bash terraform/live/data/server/install.sh

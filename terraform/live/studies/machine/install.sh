#!/bin/bash
# Makes the machine, once, at its first boot. Each boot after that starts the units below.
set -euo pipefail
# shellcheck source=/dev/null
source /etc/studies.env
export DEBIAN_FRONTEND=noninteractive

# Two gigabytes more for each study, as GitHub's machines have them, for the moment it needs them.
fallocate -l 32G /swapfile
chmod 600 /swapfile
mkswap -q /swapfile
echo "/swapfile none swap sw 0 0" >>/etc/fstab
swapon -a

apt-get -qq update
apt-get -qq install -y docker.io docker-buildx curl jq unzip >/dev/null
# Studies cannot reach each other. Names come from public servers: wall.sh shuts the network's own, and our names with it.
echo '{"icc": false, "dns": ["1.1.1.1", "8.8.8.8"], "log-driver": "journald"}' >/etc/docker/daemon.json
systemctl restart docker
# Sign in through Session Manager. Nothing listens, not for a container either.
systemctl disable --now ssh.socket ssh.service 2>/dev/null || true
curl -fsSL --retry 5 https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o /tmp/aws.zip
unzip -q /tmp/aws.zip -d /tmp && /tmp/aws/install >/dev/null && rm -rf /tmp/aws /tmp/aws.zip

cp /opt/studies/*.service /opt/studies/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now studies-wall.service studies-idle.timer studies-renew.timer
for slot in $(seq "$SLOTS"); do systemctl enable "studies-slot@$slot"; done
for slot in $(seq "$SLOTS"); do systemctl start --no-block "studies-slot@$slot"; done

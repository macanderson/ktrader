#!/bin/bash
# First boot of Stella's server. Log: journalctl -u cloud-final. All that the machine is comes
# from apps/stella/deploy/install.sh of the repository, which is public.
set -euo pipefail

# The disk that outlives the machine. AWS attaches it once the machine runs.
disk=/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_${volume}
for _ in $(seq 180); do
  [[ -e $disk ]] && break
  sleep 2
done
# Only an empty disk gets a file system. blkid ends with 2 when it finds none, and with
# something else when it could not look.
found=0
blkid --probe "$disk" >/dev/null || found=$?
if [[ $found == 2 ]]; then mkfs.ext4 -q -L stella "$disk"; fi
mkdir -p /srv/stella
echo "LABEL=stella /srv/stella ext4 defaults,nofail,x-systemd.device-timeout=600 0 2" >>/etc/fstab
systemctl daemon-reload
mount /srv/stella

mkdir -p /etc/stella
cat >/etc/stella/machine.env <<'X'
AWS_REGION=${region}
CODING_PARAMETERS=${parameters}
X

git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
exec apps/stella/deploy/install.sh

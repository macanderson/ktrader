#!/bin/bash
# One slot: a new container for one job. systemd starts it again when the job is done.
set -euo pipefail
slot=$1
home=/etc/studies/slots/$slot
if [[ ! -s $home/.credentials_rsaparams ]]; then
  mkdir -p "$home" && chmod -R go= /etc/studies
  aws ssm get-parameter --with-decryption --name "$PARAMETERS/RUNNER_$slot" --query Parameter.Value --output text |
    base64 -d | tar -xz -C "$home" --no-same-owner .runner .credentials .credentials_rsaparams
fi
docker rm -f "study-$slot" >/dev/null 2>&1 || true
# Two cores of its own each: a study that counts them would otherwise take all. GitHub's machines have 8 GB.
exec docker run --rm --init --name "study-$slot" --hostname "study-$slot" \
  --cpuset-cpus "$((slot * 2 - 2)),$((slot * 2 - 1))" --memory 7600m --memory-swap 11600m --pids-limit 8192 --shm-size 1g \
  -v "$home:/run/slot:ro" studies

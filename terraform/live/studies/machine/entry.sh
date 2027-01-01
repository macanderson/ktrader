#!/bin/bash
# In the container: takes one job from GitHub, does it, and ends. The next one gets a new container.
set -euo pipefail
cd /home/runner/runner
install -o runner -g runner -m 600 /run/slot/.runner /run/slot/.credentials /run/slot/.credentials_rsaparams .
exec sudo -u runner env -i HOME=/home/runner USER=runner LANG=C.UTF-8 PIPX_BIN_DIR=/home/runner/.local/bin \
  PATH=/home/runner/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin ./run.sh --once

#!/bin/bash
# No container reaches the machine's own rights or the networks of AWS around it.
set -euo pipefail
for net in 169.254.0.0/16 10.0.0.0/8; do
  iptables -C DOCKER-USER -d "$net" -j REJECT 2>/dev/null || iptables -I DOCKER-USER -d "$net" -j REJECT
done

#!/bin/bash
# Once a minute: switches the machine off when it had no study for 15 minutes, and says when it is broken.
# The workflow Study writes the tag `wanted` before it counts on the machine, so that it does not leave between the two.
set -euo pipefail
token=$(curl -fsS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" http://169.254.169.254/latest/api/token)
wanted=$(curl -fsS -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/tags/instance/wanted 2>/dev/null) || wanted=0
[[ $wanted =~ ^[0-9]+$ ]] || wanted=0
now=$(date +%s)
up=$(cut -d. -f1 /proc/uptime)
if pgrep -f Runner.Worker >/dev/null; then touch /run/studies-busy; fi
busy=$(stat -c %Y /run/studies-busy 2>/dev/null) || busy=0

# A runner that listens is a container that is up. The first boot builds the image, which takes some minutes.
broken=0
if ((up > 600)) && [[ -z $(docker ps -q --filter name=study-) ]]; then broken=1; fi
aws cloudwatch put-metric-data --namespace "$METRICS" --metric-name Broken --value $broken || true

if ((up > 900 && now - busy > 900 && now - wanted > 900)); then
  echo "No study for 15 minutes."
  # Nobody may take a job between the look and the end.
  systemctl stop 'studies-slot@*'
  systemctl poweroff
fi

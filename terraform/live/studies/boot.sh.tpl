#!/bin/bash
# First boot of the machine of the studies. Log: journalctl -u cloud-final. machine/install.sh does the work.
set -euo pipefail
mkdir -p /opt/studies
%{ for name, content in files ~}
base64 -d >/opt/studies/${name} <<<'${content}'
%{ endfor ~}
chmod +x /opt/studies/*.sh
cat >/etc/studies.env <<'X'
AWS_DEFAULT_REGION=${region}
PARAMETERS=${parameters}
METRICS=${metrics}
SLOTS=${slots}
X
exec /opt/studies/install.sh

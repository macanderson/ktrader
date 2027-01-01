#!/bin/bash
# Makes the slots of this machine known to GitHub as runners of macanderson/ktrader-data, and saves their files in
# Parameter Store for the machine that comes after this one. README.md, "The runners", says what it needs.
set -euo pipefail
set -a
# shellcheck source=/dev/null
source /etc/studies.env
set +a
token=$(aws ssm get-parameter --with-decryption --name "$PARAMETERS/REGISTRATION" --query Parameter.Value --output text)
flock /run/studies-image.lock /opt/studies/image.sh missing
systemctl stop 'studies-slot@*'
umask 077
for slot in $(seq "$SLOTS"); do
  home=/etc/studies/slots/$slot
  rm -rf "$home" && mkdir -p "$home"
  # The token goes in by stdin, so that no list of processes shows it.
  docker run --rm -i --user runner --workdir /home/runner/runner --entrypoint bash studies -c "
    read -r token
    ./config.sh --unattended --replace --url https://github.com/macanderson/ktrader-data --token \"\$token\" \
      --name studies-$slot --labels studies --work _work >&2
    tar -cz .runner .credentials .credentials_rsaparams" <<<"$token" >"$home/files.tgz"
  tar -xzf "$home/files.tgz" -C "$home" --no-same-owner
  aws ssm put-parameter --name "$PARAMETERS/RUNNER_$slot" --type SecureString --overwrite \
    --value "$(base64 -w0 "$home/files.tgz")" >/dev/null
  rm "$home/files.tgz"
  systemctl start --no-block "studies-slot@$slot"
  echo "studies-$slot is known to GitHub."
done

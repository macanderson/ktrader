#!/bin/bash
# Makes this machine the database server, or brings it up to this checkout. As root, on
# Ubuntu 24.04 for arm64. It can run again at any time: a database that is there stays.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export DEBIAN_FRONTEND=noninteractive
# shellcheck source=/dev/null
. /etc/ktrader/database.conf
version=18

# The disk of the database. It is attached a moment after the first boot.
disk=/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_$VOLUME
for _ in {1..120}; do
  if [[ -e $disk ]]; then break; fi
  sleep 5
done
[[ -e $disk ]] || { echo "The disk $VOLUME is not attached." >&2; exit 1; }
if ! blkid "$disk" >/dev/null; then mkfs.ext4 -q -L ktrader-db "$disk"; fi
mkdir -p /srv/postgres
grep -q '^LABEL=ktrader-db ' /etc/fstab || echo 'LABEL=ktrader-db /srv/postgres ext4 defaults,noatime 0 2' >>/etc/fstab
mountpoint -q /srv/postgres || mount /srv/postgres

# curl --retry alone gives up when a connection is cut off: --retry-all-errors.

# Postgres and pgBackRest from the Postgres project itself. Ubuntu has only an older Postgres.
if [[ ! -e /etc/apt/sources.list.d/pgdg.list ]]; then
  install -d /usr/share/postgresql-common/pgdg
  curl --fail --silent --show-error --retry 5 --retry-all-errors -o /usr/share/postgresql-common/pgdg/key.asc \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc
  # The fingerprint is on https://wiki.postgresql.org/wiki/Apt.
  grep -q '^fpr:::::::::B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8:' \
    <<<"$(gpg --show-keys --with-colons /usr/share/postgresql-common/pgdg/key.asc)"
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/key.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" \
    >/etc/apt/sources.list.d/pgdg.list
fi
apt-get update -q
apt-get install -q -y --no-install-recommends postgresql-common unattended-upgrades unzip python3-psycopg2
# The package must not make a database of its own on the machine's small disk.
sed -i 's/^#\?create_main_cluster.*/create_main_cluster = false/' /etc/postgresql-common/createcluster.conf
apt-get install -q -y --no-install-recommends postgresql-$version pgbackrest

aws=2.44.11
if [[ ! -x /opt/aws-$aws/dist/aws ]]; then
  file=$(mktemp)
  curl --fail --silent --show-error --retry 5 --retry-all-errors -o "$file" "https://awscli.amazonaws.com/awscli-exe-linux-aarch64-$aws.zip"
  echo "663700dbba5c4ec99927bf5b05e136d57f58914f5cf19df19837a0b567d5064b  $file" | sha256sum --check --quiet
  rm -rf /opt/aws-half && mkdir /opt/aws-half
  unzip -q "$file" -d /opt/aws-half
  mv /opt/aws-half/aws "/opt/aws-$aws"
  rm -rf "$file" /opt/aws-half
fi
ln -sfn "/opt/aws-$aws/dist/aws" /usr/local/bin/aws

chown postgres:postgres /srv/postgres
sed "s|BUCKET|$BUCKET|; s|REGION|$REGION|g" "$here/pgbackrest.conf" >/etc/pgbackrest.conf
chmod 0644 /etc/pgbackrest.conf
install -m 0755 "$here/restore.sh" /usr/local/bin/ktrader-restore
install -m 0755 "$here/restore-from.py" /usr/local/bin/ktrader-restore-from
# A disk without a database, and S3 has one: the disk was lost, and what S3 has comes back. An empty database
# must never take its place. When S3 does not say, this ends here. `restoring` stays when the work is cut off.
if [[ -e /srv/postgres/restoring || ! -e /srv/postgres/main/PG_VERSION ]]; then
  kept=$(ktrader-restore kept)
  if [[ $kept == yes ]]; then
    touch /srv/postgres/restoring
    rm -rf /srv/postgres/main
    install -d -o postgres -g postgres -m 0700 /srv/postgres/main
    ktrader-restore fill
    rm /srv/postgres/restoring
  fi
fi
if [[ ! -e /etc/postgresql/$version/main/postgresql.conf ]]; then
  # Ubuntu keeps the settings on the machine's small disk, and this command makes them only together with a database.
  # The disk of an older machine, or what came back from S3, has one: this one is then made aside and removed.
  new=/srv/postgres/main
  if [[ -e $new/PG_VERSION ]]; then new=/var/lib/postgresql/aside; fi
  rm -rf /var/lib/postgresql/aside
  # The same order of letters as at Neon.
  pg_createcluster $version main -d "$new" -- --encoding=UTF8 \
    --locale-provider=builtin --builtin-locale=C.UTF-8 --locale=C.UTF-8 --data-checksums
fi
pg_conftool $version main set data_directory /srv/postgres/main
rm -rf /var/lib/postgresql/aside

# A certificate of our own small authority: clients check the server's name (withStrictTls in
# packages/db/src/client.ts). The authority's key never leaves this disk.
tls=/srv/postgres/tls
if [[ ! -e $tls/server.crt ]]; then
  install -d -m 0700 "$tls"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 7300 -subj "/CN=ktrader database authority" \
    -addext "basicConstraints=critical,CA:TRUE" -keyout "$tls/ca.key" -out "$tls/ca.crt"
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$ADDRESS" -keyout "$tls/server.key" -out "$tls/server.csr"
  openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.crt" -CAkey "$tls/ca.key" -CAcreateserial -days 7300 \
    -extfile <(echo "subjectAltName=DNS:$ADDRESS") -out "$tls/server.crt"
  rm "$tls/server.csr"
fi
install -d -m 0750 -o root -g postgres /etc/ktrader/tls
install -m 0640 -o root -g postgres "$tls/server.key" "$tls/server.crt" /etc/ktrader/tls/
aws ssm put-parameter --region "$REGION" --overwrite --type String --name /ktrader/database/CA \
  --value "$(cat "$tls/ca.crt")" >/dev/null

install -m 0644 "$here/postgresql.conf" /etc/postgresql/$version/main/conf.d/ktrader.conf
install -m 0640 -o postgres -g postgres "$here/pg_hba.conf" /etc/postgresql/$version/main/pg_hba.conf
install -d -o postgres -g postgres /var/lib/ktrader-database
install -m 0755 "$here/backup.sh" /usr/local/bin/ktrader-backup
rm -f /usr/local/bin/ktrader-restore-test # Its name before ktrader-restore.
install -m 0755 "$here/health.sh" /usr/local/bin/ktrader-database-health
rm -f /usr/local/bin/ktrader-copy-neon # The copy from Neon, over since 1 January 2027.
install -m 0644 "$here"/units/* /etc/systemd/system/

# Security updates and new minor versions of Postgres come by themselves, at a quiet time. When
# one needs a restart of the machine, that follows. The database is away for a minute or two then.
cat >/etc/apt/apt.conf.d/60ktrader <<'X'
Unattended-Upgrade::Origins-Pattern { "origin=apt.postgresql.org"; };
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "10:20";
X
mkdir -p /etc/systemd/system/apt-daily-upgrade.timer.d
printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* 10:05 UTC\nRandomizedDelaySec=0\n' \
  >/etc/systemd/system/apt-daily-upgrade.timer.d/ktrader.conf

systemctl daemon-reload
systemctl enable --quiet postgresql@$version-main
if systemctl is-active --quiet postgresql@$version-main; then
  # Never a restart: the message says when one is needed for a setting.
  systemctl reload postgresql@$version-main
  runuser -u postgres -- psql -Atc "select 'Needs a restart: ' || name from pg_settings where pending_restart"
else
  systemctl start postgresql@$version-main
fi
# What came back from S3 takes no writes before it has replayed every change.
while [[ $(ktrader-restore in-recovery) != f ]]; do
  systemctl is-active --quiet postgresql@$version-main || { echo "Postgres ended: see /var/log/postgresql." >&2; exit 1; }
  sleep 2
done
runuser -u postgres -- pgbackrest --stanza=main stanza-create
runuser -u postgres -- pgbackrest --stanza=main check
[[ -e /var/lib/ktrader-database/backup ]] || systemctl start ktrader-backup
[[ -e /var/lib/ktrader-database/restore-test ]] || systemctl start ktrader-restore-test
systemctl enable --quiet --now ktrader-backup.timer ktrader-restore-test.timer ktrader-database-health.timer
echo "The database server is ready."

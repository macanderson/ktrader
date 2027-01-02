#!/bin/bash
# Makes this machine the lake's server, or brings it up to this checkout. As root, on Amazon Linux 2023.
# It can run again at any time: tables that are there stay. It restarts ClickHouse only when update.sh allows
# it with KTRADER_MAY_RESTART=yes, and otherwise says that ClickHouse needs one. It starts no loader: start.sh.
# ../tests/boot.sh runs it on a made-up machine. ../README.md says what the program `lake` finds here.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/../../../.." && pwd)
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# As in lake.sh: a machine that runs got its lake.conf before there was this bucket.
DOCUMENTS_BUCKET=${DOCUMENTS_BUCKET:-ktrader-documents-${LAKE_BUCKET#ktrader-lake-}}
# One exact version, from ClickHouse's own packages. A new one: change it here, run this file on the
# machine, and restart ClickHouse when no question runs.
clickhouse=26.12.13.5

compgen -G "$checkout/apps/lake/*.go" >/dev/null || {
  echo "This commit has no program in apps/lake, so nothing can load anything. Take a commit of main that has it: terraform/live/lake/up.mjs." >&2
  exit 1
}

# The repository signs its list of packages, and the list names the hash of each package.
key=/etc/pki/rpm-gpg/clickhouse.key
if [[ ! -e $key ]]; then
  curl --fail --silent --show-error --retry 5 -o "$key.new" https://packages.clickhouse.com/rpm/stable/repodata/repomd.xml.key
  # The key of 31 December 2026. Another one is a change that somebody reads first.
  grep -q '^fpr:::::::::3A9EA1193A97B548BE1457D48919F6BD2B48D754:' <<<"$(gpg --show-keys --with-colons "$key.new")"
  mv "$key.new" "$key"
fi
cat >/etc/yum.repos.d/clickhouse.repo <<X
[clickhouse-stable]
name=ClickHouse
baseurl=https://packages.clickhouse.com/rpm/stable/
gpgkey=file://$key
gpgcheck=0
repo_gpgcheck=1
enabled=1
X
dnf install -y -q awscli-2 diffutils golang jq \
  "clickhouse-common-static-$clickhouse" "clickhouse-server-$clickhouse" "clickhouse-client-$clickhouse"

# The recorder of reference data has a user of its own (units/ktrader-lake-reference.service).
id ktrader-reference &>/dev/null ||
  useradd --system --user-group --home-dir /var/lib/ktrader-reference --shell /sbin/nologin ktrader-reference
# The loader and the sign of life run as this user, ClickHouse as its own.
id ktrader-lake &>/dev/null ||
  useradd --system --user-group --home-dir /var/lib/ktrader-lake --shell /sbin/nologin ktrader-lake
install -d -o ktrader-lake -g ktrader-lake -m 0700 /var/lib/ktrader-lake

# The program. Built aside and moved, so that a loader that runs keeps its own until it is restarted.
# As in ../../platform/tape.sh.tpl: go.sum pins every library by its hash, and Amazon's Go fetches the
# version of Go that go.mod names only through the proxy.
install -d /usr/local/libexec
(
  export HOME=/root GOTOOLCHAIN=auto CGO_ENABLED=0
  export GOPROXY=https://proxy.golang.org,direct GOSUMDB=sum.golang.org
  cd "$checkout/apps/lake"
  go build -trimpath -o /usr/local/libexec/ktrader-lake.new .
  cd reference
  go build -trimpath -o /usr/local/libexec/ktrader-lake-reference.new .
)
for program in ktrader-lake ktrader-lake-reference; do
  mv "/usr/local/libexec/$program.new" "/usr/local/libexec/$program"
done

# A password for each login, made here once and known to nobody else. `default` is ClickHouse's own login
# with every right, and only root gets it. The loader's is for its user too.
install -d -m 0755 /etc/ktrader /etc/ktrader/login
for login in default author judge loader; do
  file=/etc/ktrader/login/$login
  [[ -s $file ]] || (umask 077 && head -c 32 /dev/urandom | sha256sum | cut -d ' ' -f 1 >"$file.new" && mv "$file.new" "$file")
done
chown root:ktrader-lake /etc/ktrader/login/loader
chmod 0640 /etc/ktrader/login/loader
# `lake ask` (apps/lake/ask): a user of this machine for each login that a session may ask as. It reads
# that login's password and no other, so the program it runs cannot ask as anybody else. ../ask.tf says
# which role on AWS starts the program as which user.
for login in author judge; do
  id "lake-$login" &>/dev/null ||
    useradd --system --user-group --no-create-home --home-dir / --shell /sbin/nologin "lake-$login"
  chown "root:lake-$login" "/etc/ktrader/login/$login"
  chmod 0640 "/etc/ktrader/login/$login"
done
export CLICKHOUSE_USER=default CLICKHOUSE_PASSWORD
CLICKHOUSE_PASSWORD=$(</etc/ktrader/login/default)
# ClickHouse reads this file again by itself when it changes.
install -d /etc/clickhouse-server/users.d
cat >/etc/clickhouse-server/users.d/ktrader.xml <<X
<clickhouse><users><default>
    <password remove="1"/>
    <password_sha256_hex>$(printf %s "$CLICKHOUSE_PASSWORD" | sha256sum | cut -d ' ' -f 1)</password_sha256_hex>
    <access_management>1</access_management>
</default></users></clickhouse>
X
# So that `sudo clickhouse-client` works.
install -d -m 0700 /root/.clickhouse-client
(umask 077 && echo "<config><user>default</user><password>$CLICKHOUSE_PASSWORD</password></config>" >/root/.clickhouse-client/config.xml)

install -d /usr/local/libexec/ktrader-lake-door
install -m 0755 "$checkout"/apps/lake/door/{door,log}.sh /usr/local/libexec/ktrader-lake-door/
install -m 0644 "$checkout/apps/lake/door/door.sql" /usr/local/libexec/ktrader-lake-door/
install -d /usr/local/libexec/ktrader-lake-ask
install -m 0755 "$checkout"/apps/lake/ask/{lake,answer.sh,sealed-list.sh} /usr/local/libexec/ktrader-lake-ask/
install -m 0755 "$here/lake.sh" /usr/local/bin/lake
for name in days disk door heartbeat rebuild seal start state tables verify; do
  install -m 0755 "$here/$name.sh" "/usr/local/bin/ktrader-lake-$name"
done
install -m 0644 "$here/fast-days.conf" /etc/ktrader/fast-days.conf
# 700 ms between two requests: apps/lake/reference/README.md, "Limits it lives with".
printf 'REFERENCE_BUCKET=%s\nAWS_REGION=%s\nREFERENCE_DIR=/var/lib/ktrader-reference\nREFERENCE_SPACING_MS=700\n' \
  "$TAPE_BUCKET" "$REGION" >/etc/ktrader/reference.conf
install -m 0644 "$here"/units/ktrader-lake* /etc/systemd/system/
install -d /etc/systemd/system/clickhouse-server.service.d
install -m 0644 "$here/units/clickhouse-server.conf" /etc/systemd/system/clickhouse-server.service.d/ktrader.conf

settings=/etc/clickhouse-server/config.d/ktrader.xml
sed "s|LAKE_BUCKET|$LAKE_BUCKET|; s|TAPE_BUCKET|$TAPE_BUCKET|; s|MARKET_BUCKET|$MARKET_BUCKET|; s|DOCUMENTS_BUCKET|$DOCUMENTS_BUCKET|; s|REGION|$REGION|g" \
  "$here/clickhouse.xml" >"$settings.new"
changed=no
cmp --silent "$settings.new" "$settings" || changed=yes
mv "$settings.new" "$settings"
chmod 0644 "$settings"

systemctl daemon-reload
systemctl enable --quiet ktrader-lake-disk clickhouse-server ktrader-lake-door
systemctl start ktrader-lake-disk
# A restart ends the questions that run, so only when whoever runs this allows it. The loader starts again
# with ClickHouse when it ran.
restart() {
  if [[ ${KTRADER_MAY_RESTART:-} == yes ]]; then
    systemctl restart clickhouse-server
  else
    echo "$1: sudo systemctl restart clickhouse-server"
  fi
}
wait_for_it() {
  answers=
  for _ in {1..60}; do
    if answers=$(clickhouse-client --query 'SELECT version()' 2>/dev/null); then break; fi
    sleep 1
  done
}
if systemctl is-active --quiet clickhouse-server; then
  [[ $changed == no ]] || restart "Needs a restart for the new settings"
else
  systemctl start clickhouse-server
fi
wait_for_it
[[ -n $answers ]] || { echo "ClickHouse does not answer. journalctl -u clickhouse-server -n 50 says why." >&2; exit 1; }
[[ $answers == "$clickhouse" ]] || {
  restart "ClickHouse $answers runs, and $clickhouse is installed"
  wait_for_it
}

# The door before the rest: without it there is no login for the program.
systemctl restart ktrader-lake-door || {
  journalctl --unit ktrader-lake-door --lines 20 --no-pager >&2
  echo "The door failed: see above." >&2
  exit 1
}
# The list of sealed series, before anything can start that needs it.
systemctl start ktrader-lake-seal || {
  journalctl --unit ktrader-lake-seal --lines 20 --no-pager >&2
  echo "The list of sealed series did not come from the lake's bucket: see above. README.md, \"The list of sealed series\"." >&2
  exit 1
}
systemctl enable --quiet --now ktrader-lake-days.timer ktrader-lake-state.timer ktrader-lake-door.timer ktrader-lake-heartbeat.timer ktrader-lake-seal.timer ktrader-lake-tables.timer
# As the user of the units, so that what the sign of life asks every minute is what was tried here.
runuser -u ktrader-lake -- lake health || {
  echo "lake health is not ok: see above. The loader is not started by this file: start.sh does that." >&2
  exit 1
}
echo "The lake's server is ready: lake health is ok."

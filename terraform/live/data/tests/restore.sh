#!/bin/bash
# The database comes back: rows that were deleted, a whole database as of a time, a lost disk, a lost machine.
# server/install.sh of this checkout runs as it is on made-up machines: Ubuntu with systemd in a container, a file
# as the disk, the real Postgres and the real pgBackRest. The bucket is a folder, and `aws` a stand-in: no AWS at all.
#
#   bash terraform/live/data/tests/restore.sh      needs docker, and root or sudo for the disks. About 5 minutes.
#
# Behind a proxy (a cloud session) HTTPS_PROXY and SSL_CERT_FILE are handed on.
set -euo pipefail
data=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
name=ktrader-restore-$$
machine=
disks=()
as_root() { if ((EUID == 0)); then "$@"; else sudo "$@"; fi; }
tidy() {
  docker rm --force --volumes "$machine" >/dev/null 2>&1 || true
  for disk in "${disks[@]}"; do as_root losetup --detach "$disk" || true; done
  as_root rm -rf "$work"
}
trap tidy EXIT
step() { echo "== $*"; }
fail() {
  echo "$*" >&2
  exit 1
}

proxy=()
network=()
mkdir "$work/image"
{
  # Ubuntu 24.04, as the server. The server takes the newest one when it is made.
  echo "FROM ubuntu:24.04"
  if [[ -n ${HTTPS_PROXY:-} ]]; then
    proxy=(--env "HTTPS_PROXY=$HTTPS_PROXY" --env "https_proxy=$HTTPS_PROXY")
    network=(--network host)
    echo "ENV HTTPS_PROXY=$HTTPS_PROXY https_proxy=$HTTPS_PROXY"
    # Such a proxy lets nothing through that is not encrypted.
    echo "RUN sed -i 's|http://|https://|' /etc/apt/sources.list.d/ubuntu.sources"
    if [[ -n ${SSL_CERT_FILE:-} ]]; then
      cp "$SSL_CERT_FILE" "$work/image/proxy.crt"
      echo "COPY proxy.crt /usr/local/share/ca-certificates/proxy.crt"
      echo "RUN echo 'Acquire::https::CaInfo \"/usr/local/share/ca-certificates/proxy.crt\";' >/etc/apt/apt.conf.d/50proxy"
    fi
  fi
  # Only what Ubuntu's image for a server has and the one for containers lacks. The rest is install.sh's work.
  echo "RUN apt-get update -q && apt-get install -q -y --no-install-recommends systemd systemd-sysv dbus sudo curl ca-certificates gpg openssl e2fsprogs python3"
  # For curl, which takes the certificate of a proxy from the system.
  echo "RUN update-ca-certificates"
  # The packages that one machine fetched are there for the next one.
  echo "RUN rm -f /etc/apt/apt.conf.d/docker-clean"
  # pgBackRest with a folder in place of S3. What the package installs lands beside it.
  echo "RUN dpkg-divert --add --rename --divert /usr/bin/pgbackrest.real /usr/bin/pgbackrest"
  echo "COPY pgbackrest /usr/bin/pgbackrest"
  # install.sh fetches the AWS CLI only when this is not there.
  echo "COPY aws /opt/aws-$(sed -n 's/^aws=//p' "$data/server/install.sh")/dist/aws"
  echo 'CMD ["/lib/systemd/systemd"]'
} >"$work/image/Dockerfile"
cat >"$work/image/pgbackrest" <<'X'
#!/bin/bash
[[ ! -e /s3/silent ]] || { echo "S3 does not answer." >&2; exit 1; }
export PGBACKREST_REPO1_TYPE=posix PGBACKREST_REPO1_PATH=/s3/postgres PGBACKREST_CMD=/usr/bin/pgbackrest
exec /usr/bin/pgbackrest.real "$@"
X
cat >"$work/image/aws" <<'X'
#!/bin/bash
# The one thing that the others read: the certificate of the authority.
[[ $* != *put-parameter* ]] || printf '%s\n' "${!#}" >/s3/ca
X
chmod 0755 "$work/image/pgbackrest" "$work/image/aws"
docker build --quiet "${network[@]}" --tag ktrader-restore "$work/image" >/dev/null
mkdir -p "$work/s3" "$work/apt/partial"
chmod 0777 "$work/s3"

new_disk() { # Puts its device into `disk`.
  truncate --size 3G "$work/disk-${#disks[@]}"
  disk=$(as_root losetup --find --show "$work/disk-${#disks[@]}")
  disks+=("$disk")
}
inside() { docker exec --interactive "${proxy[@]}" "$machine" "$@"; }
sql() { inside runuser -u postgres -- psql -d ktrader -Atc "$1"; }
# A machine with this disk, as its first boot leaves it before install.sh. The one before is gone without a warning.
new_machine() {
  docker rm --force --volumes "$machine" >/dev/null 2>&1 || true
  machine=$name-$((++machines))
  # systemd needs these rights. /dev/shm: Postgres's share of memory is larger than Docker's.
  docker run --detach --name "$machine" --privileged --cgroupns=host "${network[@]}" --shm-size 1g \
    --volume /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /tmp:exec \
    --volume "$data:/data:ro" --volume "$work/s3:/s3" --volume "$work/apt:/var/cache/apt/archives" \
    ktrader-restore >/dev/null
  for _ in {1..60}; do
    state=$(inside systemctl is-system-running 2>/dev/null || true)
    [[ $state != running && $state != degraded ]] || break
    sleep 1
  done
  [[ $state == running || $state == degraded ]] || fail "systemd did not come up in the container: $state"
  inside bash -c "mkdir -p /etc/ktrader /dev/disk/by-id /dev/disk/by-label
    ln -s $1 /dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_vol1
    ln -s $1 /dev/disk/by-label/ktrader-db
    printf 'VOLUME=vol1\nREGION=us-east-2\nBUCKET=a-bucket\nADDRESS=db.ktrader.internal\n' >/etc/ktrader/database.conf"
}
machines=0
install() { inside bash /data/server/install.sh >"$work/install.log" 2>&1; }
installed() {
  install || { tail -n 40 "$work/install.log" >&2; fail "install.sh failed. Its last lines are above."; }
  [[ $(tail -n 1 "$work/install.log") == "The database server is ready." ]] || fail "install.sh has to end with the server ready."
}
# Until every change so far is in S3, as it is a minute later at the latest.
sent() {
  local file
  file=$(sql "select pg_walfile_name(pg_switch_wal())")
  for _ in {1..60}; do
    [[ $(sql "select coalesce(last_archived_wal >= '$file', false) from pg_stat_archiver") != t ]] || return 0
    sleep 1
  done
  fail "the changes did not reach S3."
}
notes() { sql "select string_agg(note, ' ' order by note) from notes"; }
expect() { [[ $2 == "$3" ]] || fail "$1: expected \"$3\", and there is \"$2\"."; }
refused() { # the words of the refusal, then the command
  local words=$1 said
  shift
  ! said=$(inside ktrader-restore "$@" 2>&1) || fail "ktrader-restore $* had to fail."
  [[ $said == *"$words"* ]] || fail "ktrader-restore $* has to say \"$words\". It said: $said"
}
now() { inside date -u '+%F %T'; }

step "An empty disk and no backup: a new database"
new_disk
first=$disk
new_machine "$first"
installed
inside runuser -u postgres -- createdb ktrader
sql "create table notes (note text primary key)" >/dev/null
sql "insert into notes values ('a'), ('b')" >/dev/null
ca=$(cat "$work/s3/ca")
inside test -e /var/lib/ktrader-database/restore-test || fail "the first backup was not restored and read."

step "Rows that were deleted come back, and what was written since stays"
sleep 2
time=$(now)
sleep 2
sql "delete from notes where note = 'a'" >/dev/null
sql "insert into notes values ('c')" >/dev/null
sent
inside ktrader-restore beside "$time" >"$work/out" 2>&1 || { cat "$work/out" >&2; fail "beside failed."; }
aside=(inside runuser -u postgres -- psql -h /srv/postgres/beside -p 5434 -d ktrader)
expect "the database beside" "$("${aside[@]}" -Atc "select string_agg(note, ' ' order by note) from notes")" "a b"
expect "the one that runs" "$(notes)" "b c"
# The commands of docs/restore.md.
"${aside[@]}" -c "copy notes to stdout" >"$work/rows"
inside runuser -u postgres -- psql -q -d ktrader -v ON_ERROR_STOP=1 \
  -c "create temp table back (like notes)" -c "copy back from stdin" \
  -c "insert into notes select * from back on conflict do nothing" <"$work/rows"
expect "after the copy" "$(notes)" "a b c"
inside ktrader-restore beside-done
! inside test -e /srv/postgres/beside || fail "beside-done has to remove it."

step "What cannot work is refused, and the database runs on"
refused "still to come" whole "$(date -u -d '+1 hour' '+%F %T')"
refused "Nothing before it can come back" whole "2026-01-01 00:00"
refused "write the time like" whole "before lunch"
sleep 2
refused "Leave the time out" beside "$(now)"
# One that runs writes a change before it stops, so only one that is down has nothing after that time.
inside systemctl stop postgresql@18-main
refused "The files from before are back" whole "$(now)"
inside systemctl start postgresql@18-main
expect "after a restore that failed" "$(notes)" "a b c"

step "The whole database goes back to a time"
sent
sleep 2
time=$(now)
sleep 2
sql "drop table notes" >/dev/null
sent
inside ktrader-restore whole "$time" >"$work/out" 2>&1 || { cat "$work/out" >&2; fail "whole failed."; }
expect "after it went back" "$(notes)" "a b c"
inside bash -c 'test -e /srv/postgres/main-before-*/PG_VERSION' || fail "the files from before have to stay."
inside systemctl is-active --quiet ktrader-backup.timer ktrader-restore-test.timer || fail "the timers have to go on."
sql "insert into notes values ('d')" >/dev/null
sent

step "A second time: what was written between the first moment and the restore is still there to go back to"
whole() {
  inside ktrader-restore whole "$1" >"$work/out" 2>&1 || { cat "$work/out" >&2; fail "whole $1 failed."; }
  expect "the database, back to $1" "$(notes)" "$2"
}
beside() {
  inside ktrader-restore beside "$1" >"$work/out" 2>&1 || { cat "$work/out" >&2; fail "beside $1 failed."; }
  expect "the one beside, as of $1" "$("${aside[@]}" -Atc "select string_agg(note, ' ' order by note) from notes")" "$2"
  inside ktrader-restore beside-done
}
sleep 2
with_d=$(now)
sleep 2
sql "insert into notes values ('x')" >/dev/null
inside systemctl start ktrader-backup # It is newer than $with_d, and holds what came after.
sleep 2
with_x=$(now) # Nothing is changed any more before the next stop.
sleep 2
inside mv /usr/local/bin/ktrader-backup /usr/local/bin/away # The disk is lost before there is a backup of the new state.
whole "$with_d" "a b c d"
beside "$with_x" "a b c d x"
beside "$with_d" "a b c d"
beside "$time" "a b c"
inside systemctl start ktrader-restore-test || fail "the newest state has to be restored from the backup that leads to it."
whole "$with_x" "a b c d x"
whole "$with_d" "a b c d"
inside mv /usr/local/bin/away /usr/local/bin/ktrader-backup
inside bash -c 'rm -rf /srv/postgres/main-before-*'

step "The machine is lost, its disk is not"
new_machine "$first"
installed
expect "on the new machine" "$(notes)" "a b c d"
expect "the certificate" "$(cat "$work/s3/ca")" "$ca"
sql "insert into notes values ('e')" >/dev/null
sent

step "The disk is lost, and S3 does not answer: no empty database takes its place"
new_disk
new_machine "$disk"
touch "$work/s3/silent"
! install || fail "install.sh has to end when S3 does not say whether there is a backup."
! inside test -e /srv/postgres/main || fail "nothing may be made on the disk before S3 has answered."
rm -f "$work/s3/silent"

step "The disk is lost: everything that reached S3 comes back by itself"
installed
expect "on the new disk" "$(notes)" "a b c d e"
[[ $(cat "$work/s3/ca") != "$ca" ]] || fail "a new disk makes a new authority. When that changes, correct docs/restore.md."
sql "insert into notes values ('f')" >/dev/null
sent
# A half-done one: the work was cut off before its end.
inside systemctl stop postgresql@18-main
inside bash -c 'touch /srv/postgres/restoring; rm -rf /srv/postgres/main/global'
installed
expect "after one that was cut off" "$(notes)" "a b c d e f"
echo "The database came back every time."

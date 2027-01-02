#!/bin/bash
# A first boot of the lake's server from an empty disk, on a made-up machine: Amazon Linux 2023 with
# systemd in a container, a file as the fast disk, a stand-in for `aws`, no AWS at all. It runs
# ../boot.sh.tpl up to ../server/install.sh of this checkout, with the real ClickHouse, and goes on to
# what a restart, a stop of the machine and a second install do.
#
#   bash terraform/live/lake/tests/boot.sh      needs docker, and root or sudo for the disk. About 6 minutes.
# Then the real loader on made-up frames, and the checks that ../up.mjs asks the server for.
#
# Behind a proxy (a cloud session) HTTPS_PROXY and SSL_CERT_FILE are handed on.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
lake=$root/terraform/live/lake
work=$(mktemp -d)
name=ktrader-lake-boot-$$
disk=
as_root() { if ((EUID == 0)); then "$@"; else sudo "$@"; fi; }
tidy() {
  docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  [[ -z $disk ]] || as_root losetup --detach "$disk" || true
  # The machine wrote files of its own users into the folder of its S3.
  as_root rm -rf "$work"
}
trap tidy EXIT
inside() { docker exec "${proxy[@]}" "$name" "$@"; }
fail() {
  echo "$*" >&2
  exit 1
}

# What the machine fetches: this folder as it is now, also what is not committed yet, and the program.
mkdir -p "$work/repo/terraform/live" "$work/repo/apps"
tar --directory "$root/terraform/live" --exclude .terraform --create lake | tar --directory "$work/repo/terraform/live" --extract
cp -R "$root/apps/lake" "$work/repo/apps/lake"
git -C "$work/repo" init --quiet
git -C "$work/repo" add --all
git -C "$work/repo" -c user.name=boot -c user.email=boot@invalid commit --quiet --message "What the machine installs"
git -C "$work/repo" config uploadpack.allowAnySHA1InWant true
commit=$(git -C "$work/repo" rev-parse HEAD)

# The user data as terraform renders it: tests/lake.tftest.hcl looks at the real one.
sed "s|\${commit}|$commit|; s|\${region}|us-east-2|; s|\${lake}|ktrader-lake-123456789012|; s|\${tape}|ktrader-tape-123456789012|; s|\${market}|ktrader-market-123456789012|; s|\${hold_days}|3|" \
  "$lake/boot.sh.tpl" >"$work/boot.sh"
# shellcheck disable=SC2016 # The names of the template are meant as they stand.
! grep -q '\${' "$work/boot.sh" || fail "boot.sh.tpl has a name that this test does not fill in: $(grep -o '\${[a-z_]*}' "$work/boot.sh" | sort -u | xargs)"

# The fast disk: empty, as a new machine has it.
truncate --size 4G "$work/disk"
disk=$(as_root losetup --find --show "$work/disk")

# Only what Amazon's image for a server has and the one for containers lacks. The rest is install.sh's work.
proxy=()
network=()
{
  # Amazon Linux 2023 of 26 December 2026, for both kinds of processor. The server takes Amazon's newest
  # image when it is made, so take a newer one here from time to time.
  echo "FROM amazonlinux:2023@sha256:e07470f44106801bb05869f234fb902712e1aaf5dc6c55d57bfe0c098caab92c"
  if [[ -n ${HTTPS_PROXY:-} ]]; then
    proxy=(--env "HTTPS_PROXY=$HTTPS_PROXY" --env "https_proxy=$HTTPS_PROXY")
    network=(--network host)
    if [[ -n ${SSL_CERT_FILE:-} ]]; then
      cp "$SSL_CERT_FILE" "$work/proxy.crt"
      echo "COPY proxy.crt /etc/pki/ca-trust/source/anchors/proxy.crt"
      echo "RUN update-ca-trust"
    fi
  fi
  echo "RUN dnf install -y -q systemd util-linux e2fsprogs procps-ng iproute tar gzip nodejs22 && dnf clean all"
  echo 'CMD ["/usr/sbin/init"]'
} >"$work/Dockerfile"
docker build --quiet "${network[@]}" --build-arg "HTTPS_PROXY=${HTTPS_PROXY:-}" --build-arg "https_proxy=${HTTPS_PROXY:-}" \
  --tag ktrader-lake-boot --file "$work/Dockerfile" "$work" >/dev/null

# The machine's own S3 and `aws`, its keys, and a loader that reads there from yesterday on.
s3=$work/s3
mkdir -p "$s3/ktrader-lake-123456789012/server" "$s3/ktrader-tape-123456789012" "$work/units"
chmod -R 0777 "$s3"
list="$s3/ktrader-lake-123456789012/server/sealed.tsv"
cp "$root/apps/lake/ask/made-up-sealed.tsv" "$list"
cp "$lake/tests/made-up-aws.sh" "$work/aws"
yesterday=$(date --utc --date yesterday +%F)
cat >"$work/units/ktrader-made-up.service" <<'X'
[Service]
ExecStart=/usr/bin/node /opt/ktrader/terraform/live/lake/tests/made-up-machine.mjs /opt/ktrader/apps/lake/door/made-up-s3.mjs
Restart=always
X
printf '[Service]\nEnvironment=AWS_ACCESS_KEY_ID=made-up AWS_SECRET_ACCESS_KEY=made-up\n' >"$work/units/clickhouse.conf"
# It would ask Kalshi itself. Its own tests are in apps/lake/reference.
printf '[Service]\nExecStart=\nExecStart=/usr/bin/sleep infinity\n' >"$work/units/reference.conf"
printf '[Service]\nReadWritePaths=/s3\n' >"$work/units/door.conf"
printf '[Service]\nReadWritePaths=/s3\n' >"$work/units/state.conf"
cat >"$work/units/s3.xml" <<'X'
<clickhouse><s3><made_up><endpoint>http://127.0.0.1:9100/</endpoint><region>us-east-2</region><use_environment_credentials>true</use_environment_credentials></made_up></s3></clickhouse>
X
chmod 0755 "$work/aws" "$work/boot.sh"
printf '[url "file:///repo"]\n\tinsteadOf = https://github.com/macanderson/ktrader.git\n[safe]\n\tdirectory = *\n' >"$work/gitconfig"
printf '[Service]\nEnvironment=DISK=%s\n' "$disk" >"$work/disk.conf"
# systemd needs these rights. The container sees the disks of this machine, and server/disk.sh gets the one above by name.
docker run --detach --name "$name" --privileged --cgroupns=host "${network[@]}" \
  --volume /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /tmp:exec \
  --volume "$work/repo:/repo:ro" --volume "$work/boot.sh:/boot.sh:ro" --volume "$work/aws:/usr/local/bin/aws:ro" \
  --volume "$work/gitconfig:/etc/gitconfig:ro" \
  --volume "$work/disk.conf:/etc/systemd/system/ktrader-lake-disk.service.d/test.conf:ro" \
  --volume "$s3:/s3" --volume "$work/units/ktrader-made-up.service:/etc/systemd/system/ktrader-made-up.service:ro" \
  --volume "$work/units/clickhouse.conf:/etc/systemd/system/clickhouse-server.service.d/test.conf:ro" \
  --volume "$work/units/door.conf:/etc/systemd/system/ktrader-lake-door.service.d/test.conf:ro" \
  --volume "$work/units/state.conf:/etc/systemd/system/ktrader-lake-state.service.d/test.conf:ro" \
  --volume "$work/units/reference.conf:/etc/systemd/system/ktrader-lake-reference.service.d/test.conf:ro" \
  ktrader-lake-boot >/dev/null
for _ in {1..60}; do
  state=$(inside systemctl is-system-running 2>/dev/null || true)
  [[ $state != running && $state != degraded ]] || break
  sleep 1
done
[[ $state == running || $state == degraded ]] || fail "systemd did not come up in the container: $state"

inside bash /boot.sh >"$work/boot.log" 2>&1 || {
  tail -n 60 "$work/boot.log" >&2
  fail "The first boot failed. Its last lines are above."
}
[[ $(tail -n 1 "$work/boot.log") == "The lake's server is ready: lake health is ok." ]] ||
  fail "The first boot has to end with lake health ok. It ended with: $(tail -n 1 "$work/boot.log")"

ask() { inside clickhouse-client --query "$1"; }
answers() { # Waits until ClickHouse answers, as install.sh does.
  for _ in {1..60}; do
    if ask 'SELECT 1' >/dev/null 2>&1; then return; fi
    sleep 1
  done
  fail "ClickHouse does not answer: $(inside journalctl --unit clickhouse-server --lines 20 --no-pager)"
}
calls=/var/lib/ktrader-lake/aws-calls
metric="aws cloudwatch put-metric-data --region us-east-2 --namespace ktrader/lake --metric-data"
# As the user of the units, who has to write the next call into it. The timer may not have run yet.
forget() { inside runuser -u ktrader-lake -- truncate --size 0 "$calls"; }

wanted=$(sed -n 's/^clickhouse=//p' "$lake/server/install.sh")
[[ $(ask 'SELECT version()') == "$wanted" ]] || fail "ClickHouse $wanted is pinned, and $(ask 'SELECT version()') answers."
[[ $(inside findmnt --noheadings --output SOURCE,FSTYPE /var/lib/clickhouse) == "$disk ext4" ]] ||
  fail "ClickHouse's tables have to lie on the fast disk $disk. There is: $(inside findmnt --noheadings /var/lib/clickhouse)"
ports=$(inside ss --no-header --listening --tcp --numeric --processes | awk '/clickhouse/ { print $4 }')
[[ -n $ports ]] || fail "ClickHouse listens nowhere."
! grep -qv '^127\.0\.0\.1:' <<<"$ports" || fail "ClickHouse may listen on 127.0.0.1 only. It listens on: $(xargs <<<"$ports")"
inside grep -q 'https://ktrader-lake-123456789012.s3.us-east-2.amazonaws.com/' /etc/clickhouse-server/config.d/ktrader.xml ||
  fail "ClickHouse's settings do not name the lake's bucket."
[[ $(inside systemctl is-enabled clickhouse-server ktrader-lake-disk ktrader-lake-heartbeat.timer | sort -u) == enabled ]] ||
  fail "After a restart of the machine the disk, ClickHouse and the sign of life have to come back by themselves."

# The sign of life and the three numbers, under the names of the alarms in server.tf.
inside systemctl stop ktrader-lake-heartbeat.timer
forget
inside systemctl start ktrader-lake-heartbeat.service || fail "The sign of life failed: $(inside journalctl --unit ktrader-lake-heartbeat --lines 5 --no-pager)"
inside grep -Eqx "$metric MetricName=DiskUsedPercent,Value=[0-9]+" "$calls" || fail "No DiskUsedPercent was sent: $(inside cat "$calls")"
inside grep -Eqx "$metric MetricName=Heartbeat,Value=1 MetricName=BehindMinutes,Value=[0-9.]+ MetricName=UnknownFields,Value=[0-9.]+" "$calls" ||
  fail "No Heartbeat with BehindMinutes and UnknownFields was sent: $(inside cat "$calls")"

# A program that says less than the alarms need must not look alive.
inside mv /usr/local/libexec/ktrader-lake /usr/local/libexec/ktrader-lake.real
inside bash -c 'printf "#!/bin/bash\necho \"{}\"\n" >/usr/local/libexec/ktrader-lake && chmod 0755 /usr/local/libexec/ktrader-lake'
forget
! inside systemctl start ktrader-lake-heartbeat.service 2>/dev/null || fail "A lake health without behindMinutes passed as well."
! inside grep -q Heartbeat "$calls" || fail "A sign of life was sent for a lake health without numbers."
grep -q 'the number behindMinutes' <<<"$(inside journalctl --unit ktrader-lake-heartbeat --lines 5 --no-pager)" ||
  fail "The log has to say what lake health must print."
inside mv /usr/local/libexec/ktrader-lake.real /usr/local/libexec/ktrader-lake

# ClickHouse gone: the disk is still told, the sign of life is not.
inside systemctl stop clickhouse-server
forget
! inside systemctl start ktrader-lake-heartbeat.service 2>/dev/null || fail "The sign of life went out while ClickHouse was stopped."
inside grep -q DiskUsedPercent "$calls" || fail "The disk has to be told also when the rest is unwell."
! inside grep -q Heartbeat "$calls" || fail "A server without ClickHouse must not look alive."
inside systemctl start clickhouse-server
answers

# The door, on ClickHouse as the package sets it up. apps/lake/door has the test of every way around it.
status() { inside curl --silent --output /dev/null --write-out '%{http_code}' 'http://127.0.0.1:8123/?query=SELECT%201' "$@"; }
[[ $(status) != 200 ]] || fail "ClickHouse answers without a password."
[[ $(status --user default:) != 200 ]] || fail "The login default works without a password."
count() { # login, table: how many rows it is given
  # shellcheck disable=SC2016 # The variables belong to the shell inside.
  inside bash -c 'curl --silent --user "$1:$(</etc/ktrader/login/$1)" "http://127.0.0.1:8123/?log_comment=a+first+boot+on+a+made-up+machine" --data "SELECT count() FROM $2"' _ "$1" "$2"
}
rows() { # A held table with one old row and one of now, and the door again.
  ask "CREATE TABLE lake.quotes (recv_ns Int64) ENGINE = MergeTree ORDER BY recv_ns"
  ask "INSERT INTO lake.quotes SELECT toUnixTimestamp64Nano(now64(9)) - number * 10 * 86400 * 1000000000 FROM numbers(2)"
  inside systemctl restart ktrader-lake-door || fail "The door failed: $(inside journalctl --unit ktrader-lake-door --lines 10 --no-pager)"
}
door() {
  [[ $(count author lake.quotes) == 1 ]] || fail "author has to get the old row alone, and gets: $(count author lake.quotes)"
  [[ $(count judge lake.quotes) == 2 ]] || fail "judge has to get both rows, and gets: $(count judge lake.quotes)"
  [[ $(count loader lake.quotes) == 2 ]] || fail "loader has to get both rows, and gets: $(count loader lake.quotes)"
  [[ $(count author system.query_log) == *ACCESS_DENIED* ]] || fail "author reads the log of all questions."
}
rows
door
! inside runuser -u ktrader-lake -- cat /etc/ktrader/login/judge 2>/dev/null || fail "The loader's user can read the password of judge."

# `lake ask` (apps/lake/ask, whose own test has every way around it): root asks as author, and what a
# session's document runs asks as the login of that document, with that login's password alone.
purpose="a first boot on a made-up machine"
question="SELECT currentUser(), count() FROM lake.quotes"
# A machine that was told of no series to keep shut answers nobody, and its loader does not start. The list is
# a file of macanderson/ktrader-data that comes through the lake's bucket: here a made-up one stands for it.
inside cmp --silent /etc/ktrader/sealed.tsv /s3/ktrader-lake-123456789012/server/sealed.tsv || fail "The first boot has to fetch the list of sealed series."
inside rm /etc/ktrader/sealed.tsv
said=$(inside lake ask "$question" --format TSV --purpose "$purpose" 2>&1) && fail "lake ask answered on a machine without a list of sealed series: $said"
grep -q "no list of the series that are kept shut" <<<"$said" || fail "lake ask has to say that the machine has no list of sealed series, and said: $said"
mv "$list" "$work/list"
said=$(inside ktrader-lake-start 2>&1) && fail "The loader was started on a machine without a list of sealed series: $said"
grep -q "has no list of sealed series" <<<"$said" || fail "The start has to say what is missing, and said: $said"
! inside systemctl start ktrader-lake-heartbeat.service 2>/dev/null || fail "The sign of life went out while the list could not be fetched."
cp "$work/list" "$list"
inside systemctl start ktrader-lake-seal || fail "The list did not come back."
# A list with a fault is not taken, and the log names the line by its number alone.
printf 'KXMADEUPSECRET and no tab\n' >>"$list"
! inside systemctl start ktrader-lake-seal 2>/dev/null || fail "A list with a fault was taken."
said=$(inside journalctl --unit ktrader-lake-seal --output cat --no-pager)
[[ $said == *"line $(wc --lines <"$list")"* && $said != *KXMADEUPSECRET* ]] || fail "The log has to name the wrong line by its number and never its text: $said"
cp "$work/list" "$list"
inside systemctl start ktrader-lake-seal
inside cmp --silent /etc/ktrader/sealed.tsv /s3/ktrader-lake-123456789012/server/sealed.tsv || fail "The list before the faulty one is gone."
[[ $(inside lake ask "$question" --format TSV --purpose "$purpose") == $'author\t1' ]] ||
  fail "lake ask on the server has to ask as author, who gets the old row alone: $(inside lake ask "$question" --format TSV --purpose "$purpose" 2>&1)"
for pair in author:judge author:loader judge:author judge:loader; do
  ! inside runuser -u "lake-${pair%:*}" -- cat "/etc/ktrader/login/${pair#*:}" 2>/dev/null ||
    fail "The user lake-${pair%:*} can read the password of ${pair#*:}."
done
packed() { printf %s "$1" | base64 --wrap 0; }
request=1.$(packed "$question").$(packed "$purpose").$(packed TSV).$(packed lake)
session() { # login: the command of that login's document with the request in it, as Session Manager runs it
  sed "s/\${login}/$1/g" "$root/apps/lake/ask/session.json.tpl" | jq --raw-output .properties.linux.commands | sed "s|{{ request }}|$request|"
}
answer() { inside sh -c "$(session "$1")" | sed '1,2d;$d' | base64 --decode | gzip --decompress; }
[[ $(answer author) == $'author\t1' ]] || fail "The document of author has to ask as author: $(inside sh -c "$(session author)" 2>&1 | head -n 5)"
[[ $(answer judge) == $'judge\t2' ]] || fail "The document of judge has to ask as judge: $(inside sh -c "$(session judge)" 2>&1 | head -n 5)"
# A purpose is the purpose, and no option of ClickHouse's client: as one it ran its command as the document's user.
hostile="--pager=sh -c 'touch /tmp/lake-ask-ran; cat'"
request=1.$(packed "SELECT getSetting('log_comment')").$(packed "$hostile").$(packed TSVRaw).$(packed lake)
for login in author judge; do
  [[ $(answer "$login") == "$hostile" ]] || fail "The document of $login has to hand a purpose on as it stands: $(inside sh -c "$(session "$login")" 2>&1 | head -n 5)"
done
! inside test -e /tmp/lake-ask-ran || fail "A purpose ran as a command on the machine, as $(inside stat --format %U /tmp/lake-ask-ran)."
inside systemctl restart ktrader-lake-door
said=$(inside journalctl --unit ktrader-lake-door --output cat --no-pager)
grep -Eq '^aws s3 cp --only-show-errors [^ ]+ s3://ktrader-lake-123456789012/log/reads/date=[0-9-]{10}/[0-9a-f-]{36}\.parquet$' <<<"$said" ||
  fail "The log of reads was not copied: $said"
[[ $(inside systemctl is-enabled ktrader-lake-door ktrader-lake-door.timer | sort -u) == enabled ]] || fail "The door has to come back by itself."

# Without a hold every held row is shut, and the sign of life stays out, so that somebody hears of it.
inside sed -i 's/^HOLD_DAYS=.*/HOLD_DAYS=/' /etc/ktrader/lake.conf
! inside systemctl restart ktrader-lake-door 2>/dev/null || fail "The door took a missing HOLD_DAYS for a good one."
[[ $(count author lake.quotes) == 0 ]] || fail "Without HOLD_DAYS author has to get no held row, and gets: $(count author lake.quotes)"
! inside systemctl start ktrader-lake-heartbeat.service 2>/dev/null || fail "The sign of life went out while the door had failed."
inside sed -i 's/^HOLD_DAYS=.*/HOLD_DAYS=3/' /etc/ktrader/lake.conf
inside systemctl restart ktrader-lake-door
door

# The loader is not started by the boot, and on a disk that was made anew it waits for a word.
started() { inside systemctl show --property ConditionResult --value ktrader-lake; }
[[ $(inside systemctl is-active ktrader-lake || true) != active ]] || fail "The first boot must not start the loader."
inside test -e /var/lib/ktrader-lake-disk/new || fail "A disk that was made anew has to leave its note."
inside systemctl start ktrader-lake
[[ $(started) == no ]] || fail "The loader started on a disk that was made anew."
inside rm /var/lib/ktrader-lake-disk/new
inside systemctl start ktrader-lake
[[ $(started) == yes ]] || fail "Without the note the loader has to start."
inside systemctl stop ktrader-lake

# A second install: tables stay, and ClickHouse is not restarted.
ask "CREATE TABLE kept (n UInt8) ENGINE = MergeTree ORDER BY n"
ask "INSERT INTO kept VALUES (7)"
before=$(inside systemctl show --property MainPID --value clickhouse-server)
inside bash /opt/ktrader/terraform/live/lake/server/install.sh >"$work/again.log" 2>&1 || {
  tail -n 40 "$work/again.log" >&2
  fail "install.sh failed when it ran again."
}
[[ $(inside systemctl show --property MainPID --value clickhouse-server) == "$before" ]] || fail "install.sh restarted ClickHouse."
[[ $(ask "SELECT n FROM kept") == 7 ]] || fail "A second install lost a table."
door
! grep -q 'Needs a restart' "$work/again.log" || fail "install.sh asked for a restart though no setting had changed."

# A restart of the machine: the disk is mounted again before ClickHouse, with what it held.
inside systemctl stop ktrader-lake-disk
[[ $(inside systemctl is-active clickhouse-server || true) != active ]] || fail "ClickHouse has to stop with its disk."
inside umount /var/lib/clickhouse
inside systemctl start clickhouse-server
answers
[[ $(ask "SELECT n FROM kept") == 7 ]] || fail "A restart lost a table."
! inside test -e /var/lib/ktrader-lake-disk/new || fail "A disk that kept its files was taken for a new one."

# A stop of the machine empties the disk: a new file system, ClickHouse up, health ok, and the loader waits again.
inside systemctl stop ktrader-lake-disk
inside umount /var/lib/clickhouse
inside wipefs --quiet --all "$disk"
inside systemctl start clickhouse-server
answers
[[ $(ask "EXISTS TABLE kept") == 0 ]] || fail "The disk was not empty after all."
# The logins were gone with the disk, and the door makes them again at every start of ClickHouse.
inside systemctl restart ktrader-lake-door
inside runuser -u ktrader-lake -- lake health >/dev/null || fail "lake health is not ok on a disk that was made anew."
rows
door
inside systemctl start ktrader-lake
[[ $(started) == no ]] || fail "The loader started on an emptied disk without a word."

# The loader for real, on a day and some minutes of made-up frames, and what ../up.mjs asks of the server then.
inside systemctl stop ktrader-lake
ask "DROP TABLE lake.quotes"
inside bash -c "printf 'LAKE_S3=http://127.0.0.1:9100\nLAKE_SINCE=%s\nLAKE_BOTS_SINCE=%s\n' $yesterday $yesterday >>/etc/ktrader/lake.conf"
docker cp --quiet "$work/units/s3.xml" "$name:/etc/clickhouse-server/config.d/made-up-s3.xml"
inside chmod 0644 /etc/clickhouse-server/config.d/made-up-s3.xml
inside systemctl start ktrader-made-up
# What the reference recorder finds in its settings: everything but the wrong port that is given here.
said=$(inside bash -c 'set -a; . /etc/ktrader/reference.conf; REFERENCE_HEALTH_PORT=none /usr/local/libexec/ktrader-lake-reference' 2>&1) && fail "The reference recorder ran with a wrong port."
[[ $said == "REFERENCE_HEALTH_PORT must be"* && $said != *$'\n'* ]] || fail "The settings of the reference recorder are not whole: $said"
frames() { # seconds since 1970: the made-up hour of apps/lake/testdata, moved there
  local file to hour
  hour=$(date --utc --date "@$1" +date=%F/hour=%H)
  while IFS= read -r file; do
    to=${file#"$root/apps/lake/testdata/"}
    to=$s3/ktrader-tape-123456789012/${to/date=2030-01-01\/hour=00/$hour}
    mkdir -p "$(dirname "$to")"
    sed "s/1893456000/$1/g" "$file" >"${to/1893456000/$1}"
  done < <(find "$root/apps/lake/testdata/tape" -name '*.tsv')
}
frames "$(date --utc --date "$yesterday" +%s)"
frames "$(($(date +%s) - 60))"
# One of the made-up series is kept shut, so that there is a sealed row.
printf 'KXMADEUP2PERP\t2020-01-01T00:00:00Z\ta made-up test has run\ta made-up plan\n' >>"$list"
verify() { inside env --unset HOME KTRADER_TEST_MINUTE=1 ktrader-lake-verify "$@"; }
code() { local code=0; "$@" >/dev/null 2>&1 || code=$?; echo "$code"; }
[[ $(code verify units) == 1 ]] || fail "The check of the units passed without a loader."
[[ $(code verify backlog "$yesterday") == 3 ]] || fail "Before the first file the backlog is not done yet."

# ../up.mjs sends this. Here it restarts ClickHouse for the new setting, and the loader starts from nothing.
inside env --unset HOME bash -c 'echo "<!-- another setting -->" >>/etc/clickhouse-server/config.d/ktrader.xml; bash /opt/ktrader/terraform/live/lake/server/update.sh' >"$work/update.log" 2>&1 || {
  tail -n 40 "$work/update.log" >&2
  fail "update.sh failed."
}
[[ $(tail -n 1 "$work/update.log") == "$commit runs on the lake's server." ]] || fail "update.sh has to end with the commit: $(tail -n 1 "$work/update.log")"
! inside test -e /var/lib/ktrader-lake-disk/new || fail "The bucket holds no Parquet, so the loader had nothing to wait for."
loaded() {
  for _ in {1..90}; do
    if [[ $(code verify backlog "$yesterday") == 0 ]]; then return; fi
    sleep 1
  done
  fail "The loader does not come back to $yesterday: $(verify backlog "$yesterday" 2>&1) $(inside journalctl --unit ktrader-lake --lines 20 --no-pager)"
}
loaded
# Nobody runs the door by hand after the loader has made its tables.
for _ in {1..90}; do
  if [[ $(count author lake.trades_heard) =~ ^[1-9][0-9]*$ ]]; then break; fi
  sleep 1
done
[[ $(count author lake.trades_heard) =~ ^[1-9][0-9]*$ ]] || fail "The door has to open the loader's tables within a minute. author gets: $(count author lake.trades_heard)"
passes() { verify "$@" >"$work/said" 2>&1 || fail "ktrader-lake-verify $* failed: $(cat "$work/said") $(inside journalctl --unit ktrader-lake --lines 20 --no-pager)"; }
all() {
  passes units
  passes list "$(sha256sum <"$list" | cut -d ' ' -f 1)"
  passes second
  passes health
  passes fresh 2
  passes day "$yesterday"
  passes speed "$yesterday"
  passes shut
  # Of sealed rows nobody hears more than that there are some.
  ! grep -q '[0-9]' "$work/said" || fail "The check of the sealed rows says a number: $(cat "$work/said")"
  passes sizes "$yesterday"
}
all
cat "$work/said"
# One of the made-up perps is sealed: what is said of the table is what lies open of it.
open=$(ask "SELECT sum(rows) FROM system.parts WHERE active AND database = 'lake' AND table = 'perp_quotes_fast' AND partition_id = '${yesterday//-/}'")
shut=$(ask "SELECT sum(rows) FROM system.parts WHERE active AND database = 'lake_sealed' AND table = 'perp_quotes_fast' AND partition_id = '${yesterday//-/}'")
[[ $shut =~ ^[1-9][0-9]*$ ]] || fail "No perp is sealed yesterday, so the next line shows nothing: $shut"
[[ $(awk '/ perp_quotes / { print $(NF - 1) }' "$work/said") == "${open:-0}" ]] || fail "The sizes of a day count sealed rows: $(cat "$work/said"), and $open lie open."
# What the app reads of the lake, before and after a day was counted against its raw files.
# Read on the machine: the file belongs to a user of its own, and nobody else here may open it.
written() { inside cat /s3/ktrader-documents-123456789012/lake/health.json; }
told() {
  inside systemctl start ktrader-lake-state || fail "state.sh failed: $(inside journalctl --unit ktrader-lake-state --lines 10 --no-pager)"
  written | jq --exit-status "$1" >/dev/null || fail "lake/health.json has to hold $1: $(written)"
}
told ".version == 1 and .health.ok and .first == \"$yesterday\" and .loaded[0].day == \"$yesterday\" and .loaded[0].rows > 0"
# Before three in the morning yesterday is not counted yet, so the test says which day is the newest.
inside sed -i "s/^newest=.*/newest=$yesterday/" /usr/local/bin/ktrader-lake-days
inside systemctl start ktrader-lake-days || fail "The count of a day failed: $(inside journalctl --unit ktrader-lake-days --lines 10 --no-pager)"
told ".counted[0].day == \"$yesterday\" and .counted[0].state == \"verified\""
# A file of another source, of a day before the tape's, says nothing of how far the loader has come back.
ask "INSERT INTO lake.loaded_fast (src_key) VALUES ('poly/v1/date=2026-01-01/hour=00/stream=poly-match/1.tsv.zst')"
[[ $(code verify backlog 2026-01-01)$(code verify backlog 2026-01-01) == 33 ]] || fail "A file of Polymarket's list passed for a backlog that is done."
ask "ALTER TABLE lake.loaded_fast DROP PARTITION ID '20260101'"
# A file that is to be sorted again is read by nobody, and the backlog is not done before it is.
ask "INSERT INTO lake_load.unsorted SELECT src_key FROM lake.loaded_fast"
[[ $(count author lake.trades_heard) == 0 && $(count judge lake.trades_heard) == 0 ]] || fail "author and judge read rows of files that are to be sorted again."
[[ $(code verify backlog "$yesterday")$(code verify backlog "$yesterday") == 33 ]] || fail "The backlog passed with files that are to be sorted again."
ask "TRUNCATE TABLE lake_load.unsorted"
[[ $(count author lake.trades_heard) =~ ^[1-9][0-9]*$ ]] || fail "author reads no trade after every file is sorted."
[[ $(code verify list 0) == 1 ]] || fail "Another list than the one that was applied passed."
[[ $(code verify speed 2026-01-01) == 1 ]] || fail "A day without a trade passed as a fast one."
[[ $(code verify log "$purpose, the log")  == 1 ]] || fail "A purpose that nobody gave is not in the log."
request=1.$(packed "SELECT count() FROM lake.trades_heard").$(packed "$purpose, the log").$(packed TSV).$(packed lake)
[[ $(answer author) == "$(answer judge)" ]] || fail "Trades are open for both."
passes log "$purpose, the log"

# A rebuild by root stops the loader, makes every table anew and starts it again. A disk that was lost ends there too.
rows_now() { # The views read the bucket too, and ClickHouse does that only for who says so.
  ask "SELECT (SELECT count() FROM lake.trades_heard), (SELECT count() FROM lake.quotes), (SELECT count() FROM lake_sealed.perp_quotes)
    SETTINGS s3_allow_server_credentials_in_user_queries = 1"
}
before=$(rows_now)
[[ $before =~ ^[1-9][0-9]*[[:space:]][1-9][0-9]*[[:space:]][1-9][0-9]*$ ]] || fail "There have to be open and sealed rows: $before"
inside env --unset HOME lake rebuild >"$work/rebuild.log" 2>&1 || fail "lake rebuild failed: $(tail -n 20 "$work/rebuild.log")"
[[ $(rows_now) == "$before" ]] || fail "After the rebuild there are other rows: $(rows_now), and $before before."
passes units
# In a container a unit that runs on keeps the disk of its start. A machine that stops ends them all.
inside systemctl stop ktrader-lake-reference
inside systemctl stop ktrader-lake-disk
inside umount /var/lib/clickhouse
inside wipefs --quiet --all "$disk"
inside systemctl start clickhouse-server
answers
inside systemctl start ktrader-lake
[[ $(started) == no ]] || fail "The loader started on a lost disk before a rebuild."
inside ktrader-lake-start >"$work/start.log" 2>&1 || fail "ktrader-lake-start failed on a lost disk: $(tail -n 20 "$work/start.log")"
grep -q 'Every fast table is made anew' "$work/start.log" || fail "With Parquet in the bucket a lost disk needs a rebuild: $(cat "$work/start.log")"
[[ $(rows_now) == "$before" ]] || fail "After a lost disk there are other rows: $(rows_now), and $before before."
all

echo "A first boot from an empty disk ends with lake health ok: ClickHouse $wanted. The loader fills it, a rebuild gives the same rows, and every check of the server passes."

#!/bin/bash
# `ktrader-recorder releases` fetches a version that has passed CI when it changes the
# recorder, starts it in a quiet minute, and puts the old one back when it does not record.
# Docker, systemd, AWS, the clock and the recorder's answer about its health are stand-ins
# here. Git, the lock and the files are real, so this needs an administrator, and a machine
# that is thrown away afterwards.
set -euo pipefail

folder=$(mktemp -d)
PATH=$folder/bin:$PATH
export STATE=$folder/state CALLS=$folder/calls
mkdir -p "$folder/bin" "$STATE/images" "$STATE/registry" "$STATE/dead" "$STATE/ill" "$STATE/unset"

cat >"$folder/bin/docker" <<'STUB'
#!/bin/bash
# An image is a file: the commit that it was made from, and the hash of the code that it runs.
echo "docker $*" >>"$CALLS"
file() {
  local name=${1//\//_}
  [[ $name == *:* ]] || name=$name:latest
  echo "$STATE/images/$name"
}
answers() {
  [[ ! -e $STATE/private ]] || { echo "Error response from daemon: denied" >&2 && exit 1; }
  [[ -e $STATE/registry/${1##*:} ]] || { echo "Error response from daemon: manifest unknown" >&2 && exit 1; }
}
last=${*: -1}
case "$1 ${2:-}" in
"image inspect")
  read -r commit code <"$(file "$last")" || exit 1
  if [[ $4 == *'"code"'* ]]; then echo "$code"; else echo "$commit"; fi
  ;;
"manifest inspect") answers "$last" ;;
"pull --quiet")
  answers "$last"
  cp "$STATE/registry/${last##*:}" "$(file "$last")"
  ;;
"tag "*) cp "$(file "$2")" "$(file "$3")" ;;
"rmi "*) rm "$(file "$2")" ;;
"build -f") echo "$(git -C /opt/ktrader rev-parse HEAD) none" >"$(file "$(grep -oE 'ktrader-recorder:[a-z]+' <<<"$*")")" ;;
"build --label") echo "$(git -C /opt/ktrader rev-parse HEAD) ${3#code=}" >"$(file "$5")" ;;
"run "*)
  if [[ $last == deploy/code.mjs ]]; then
    sha1sum </opt/ktrader/apps/recorder/code | cut -c1-16
  elif [[ $last == --check ]]; then
    read -r _ code <"$(file ktrader-recorder:next)"
    [[ ! -e $STATE/unset/$code ]] || { echo "A setting is missing." && exit 78; }
  fi
  ;;
esac
STUB
cat >"$folder/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >>"$CALLS"
case $1 in
show) cat "$STATE/active" ;;
restart)
  read -r _ code <"$STATE/images/ktrader-recorder:latest"
  echo "$code" >"$STATE/running"
  date +%s >"$STATE/started"
  if [[ -e $STATE/dead/$code ]]; then echo failed; else echo active; fi >"$STATE/active"
  [[ ! -e $STATE/cut-off ]] || { rm "$STATE/cut-off" && kill -9 "$PPID"; }
  ;;
esac
STUB
cat >"$folder/bin/curl" <<'STUB'
#!/bin/bash
# What the recorder answers about its health.
[[ $(<"$STATE/active") == active ]] || exit 7
ok=true
[[ ! -e $STATE/ill/$(<"$STATE/running") ]] || ok=false
jq -n --argjson ok "$ok" --argjson now "$(date +%s)000" --argjson started "$(<"$STATE/started")000" \
  '{ok: $ok, recording: true, ts: $now, startedTs: $started}'
STUB
printf '#!/bin/bash\necho a-value\n' >"$folder/bin/aws"
cat >"$folder/bin/date" <<'STUB'
#!/bin/bash
if [[ $* == +%s ]]; then cat "$STATE/now"; else exec /usr/bin/date "$@"; fi
STUB
cat >"$folder/bin/sleep" <<'STUB'
#!/bin/bash
echo "$(($(<"$STATE/now") + $1))" >"$STATE/now"
STUB
chmod +x "$folder"/bin/*

# main, with what the server needs of it.
main=$folder/main
git init --quiet --initial-branch main "$main"
git -C "$main" config user.name ci
git -C "$main" config user.email ci@example.com
mkdir -p "$main/apps/recorder" "$main/docs"
cp -R apps/recorder/deploy "$main/apps/recorder/deploy"
commit() { # Changes one file and names the commit.
  echo "$2" >>"$main/$1"
  git -C "$main" add .
  git -C "$main" commit --quiet -m "$2"
  git -C "$main" rev-parse HEAD
}
code_of() { git -C "$main" show "$1:apps/recorder/code" | sha1sum | cut -c1-16; }
passes() { # CI gives an image two names: its commit, and its commit with the hash of its code.
  echo "$1 $(code_of "$1")" | tee "$STATE/registry/$1" >"$STATE/registry/$1-$(code_of "$1")"
}

DAY=1798761600 # Midnight in UTC, so a turn of everything.
at() { echo $((DAY + $1 * 60 + ${2:-15})) >"$STATE/now"; }
quiet() { at 6; }
busy() { at 4; }

look() {
  : >"$CALLS"
  /usr/local/bin/ktrader-recorder releases
}
fails() {
  if "$@"; then
    echo "It must say that this did not work."
    exit 1
  fi
}
is() {
  if [[ $1 != "$2" ]]; then
    echo "Expected \"$2\" and got \"$1\"."
    cat "$CALLS"
    exit 1
  fi
}
runs() { # This commit's recorder runs, and it is the one that starts with the server.
  is "$(<"$STATE/active")" active
  is "$(<"$STATE/running")" "$(code_of "$1")"
  is "$(cut -d' ' -f2 "$STATE/images/ktrader-recorder:latest")" "$(code_of "$1")"
}
restarts() { is "$(grep -c "systemctl restart ktrader-recorder" "$CALLS" || true)" "$1"; }
none() { # Nothing of this kind was called.
  if grep -E "$1" "$CALLS"; then
    echo "This must not happen here."
    exit 1
  fi
}
waiting() { cut -d' ' -f1 "$STATE/images/ktrader-recorder:next" 2>/dev/null || true; }
nothing_left() { # No image and no file of a move that is over.
  is "$(cd "$STATE/images" && echo *)" "ktrader-recorder:latest"
  test ! -e /etc/ktrader/recorder-before
}

first=$(commit apps/recorder/code "The first version")
rm -rf /opt/ktrader /etc/ktrader /run/ktrader
mkdir -p /etc/ktrader
printf 'BUCKET=a-bucket\nREGION=us-east-2\n' >/etc/ktrader/aws.conf
git clone --quiet "$main" /opt/ktrader
: >"$CALLS"
echo inactive >"$STATE/active"
quiet

echo "A new server builds its own image when CI has none, and records nothing yet."
bash /opt/ktrader/apps/recorder/deploy/aws/ktrader-recorder.sh install
grep -q "docker build " "$CALLS"
grep -q "systemctl enable --now ktrader-recorder-releases.timer" "$CALLS"
grep -q "docker builder prune" "$CALLS"
is "$(<"$STATE/images/ktrader-recorder:latest")" "$first $(code_of "$first")"
restarts 0
nothing_left
look
none "docker (pull|manifest)|systemctl restart"
/usr/local/bin/ktrader-recorder trial
runs "$first"

echo "Without anything new, nothing happens."
look
none "docker (pull|manifest)|systemctl restart"

echo "A merge that does not change the recorder fetches nothing and restarts nothing."
page=$(commit docs/page "A page of the docs")
look
restarts 0
passes "$page"
look
none "docker pull|docker builder prune|systemctl restart"
runs "$first"

echo "A version is fetched once it has passed, and started in a quiet minute."
second=$(commit apps/recorder/code "The second version")
third=$(commit apps/recorder/code "A change that has not passed yet")
busy
look
is "$(waiting)" ""
passes "$second"
look
is "$(waiting)" "$second"
restarts 0
look
none "docker pull .*$second"
for minute in 0 2 3 4 5 14 15 29 30 59 60; do
  at "$minute"
  look
  restarts 0
done
at 5 59
look
restarts 0
runs "$first"
quiet
look
restarts 1
# The layers of old builds go once the new version records.
is "$(grep -E "^(systemctl restart|docker builder prune)" "$CALLS" | cut -d' ' -f1,2 | tr '\n' ',')" "systemctl restart,docker builder,"
runs "$second"
nothing_left
is "$(git -C /opt/ktrader rev-parse HEAD)" "$second"
# All of it fits in before contracts change again.
test $((($(<"$STATE/now") - DAY) % 300)) -lt 240
look
restarts 0

echo "A version that does not start is replaced by the old one, and not tried again."
passes "$third"
touch "$STATE/dead/$(code_of "$third")"
echo "# The old one" >>/etc/systemd/system/ktrader-recorder.service
quiet
fails look
restarts 2
runs "$second"
nothing_left
# The unit belongs to the version, so it is back too.
grep -q "The old one" /etc/systemd/system/ktrader-recorder.service
test $((($(<"$STATE/now") - DAY) % 300)) -lt 240
quiet
look
none "docker pull|systemctl restart"
passes "$(commit docs/page "Another page")"
look
none "docker pull|systemctl restart"

echo "The next version is tried."
fourth=$(commit apps/recorder/code "The fourth version")
passes "$fourth"
look
restarts 1
runs "$fourth"
nothing_left

echo "A version that runs but is not healthy is replaced by the old one."
fifth=$(commit apps/recorder/code "The fifth version")
passes "$fifth"
touch "$STATE/ill/$(code_of "$fifth")"
quiet
fails look
restarts 2
runs "$fourth"
nothing_left
test $((($(<"$STATE/now") - DAY) % 300)) -lt 240

echo "A version that lacks a setting never stops the old one."
sixth=$(commit apps/recorder/code "The sixth version")
passes "$sixth"
touch "$STATE/unset/$(code_of "$sixth")"
quiet
fails look
restarts 0
runs "$fourth"
nothing_left
look
none "docker pull|systemctl restart"

echo "When the old one was not healthy either, the new one only has to record."
touch "$STATE/ill/$(code_of "$fourth")"
seventh=$(commit apps/recorder/code "The seventh version")
passes "$seventh"
touch "$STATE/ill/$(code_of "$seventh")"
quiet
look
restarts 1
runs "$seventh"
rm "$STATE/ill/"*

echo "A version that was taken back before its quiet minute is not started."
eighth=$(commit apps/recorder/code "The eighth version")
passes "$eighth"
busy
look
is "$(waiting)" "$eighth"
git -C "$main" checkout --quiet "$seventh" -- apps/recorder
git -C "$main" commit --quiet -m "Take the change back"
passes "$(git -C "$main" rev-parse HEAD)"
quiet
look
restarts 0
runs "$seventh"
nothing_left

echo "A recorder that somebody has stopped stays stopped."
ninth=$(commit apps/recorder/code "The ninth version")
passes "$ninth"
echo inactive >"$STATE/active"
look
none "docker pull|systemctl (restart|start)"
echo active >"$STATE/active"

echo "A move that was cut off is made again, and can still go back."
touch "$STATE/cut-off" "$STATE/dead/$(code_of "$ninth")"
fails look
is "$(<"$STATE/active")" failed
quiet
fails look
runs "$seventh"
nothing_left

echo "When nothing is left to move to, the old one comes back by itself."
rm /etc/ktrader/recorder-refused
touch "$STATE/cut-off"
quiet
fails look
is "$(<"$STATE/running")" "$(code_of "$ninth")"
rm "$STATE/images/ktrader-recorder:next"
code_of "$ninth" >/etc/ktrader/recorder-refused
look
runs "$seventh"
nothing_left

echo "While the bot changes its version, the recorder does not."
tenth=$(commit apps/recorder/code "The tenth version")
passes "$tenth"
(
  exec 9>/run/ktrader/release.lock
  flock 9
  look
  test ! -s "$CALLS"
)

echo "Images that nobody may fetch, and a GitHub that does not answer, are in the log."
touch "$STATE/private"
fails look 2>&1 | grep "make it public"
rm "$STATE/private"
mv "$main" "$main-away"
fails look 2>&1 | grep "does not reach GitHub"
mv "$main-away" "$main"
runs "$seventh"

echo "An update by hand takes the image that CI made, starts it at once and looks after it."
busy
: >"$CALLS"
/usr/local/bin/ktrader-recorder update "$tenth"
none "docker build "
runs "$tenth"
nothing_left
eleventh=$(commit apps/recorder/code "The eleventh version")
touch "$STATE/dead/$(code_of "$eleventh")"
: >"$CALLS"
fails /usr/local/bin/ktrader-recorder update "$eleventh"
grep -q "docker build " "$CALLS"
runs "$tenth"
nothing_left
fails /usr/local/bin/ktrader-recorder update main

echo "Whoever goes back by hand stays there until there is something newer."
passes "$eleventh"
rm "$STATE/dead/$(code_of "$eleventh")"
/usr/local/bin/ktrader-recorder update "$eleventh"
/usr/local/bin/ktrader-recorder update "$tenth"
runs "$tenth"
quiet
look
none "docker pull|systemctl restart"
twelfth=$(commit apps/recorder/code "The twelfth version")
passes "$twelfth"
look
runs "$twelfth"
/usr/local/bin/ktrader-recorder status
echo "All as it should be."

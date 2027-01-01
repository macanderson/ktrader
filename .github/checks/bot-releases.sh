#!/bin/bash
# `ktrader-bot releases` fetches the newest version that has passed CI, tells the page
# about it, and moves the bot only when the owner has asked. Docker, systemd and the
# program that talks to the page are stand-ins here. Git, the lock and the files are
# real, so this needs an administrator, and a machine that is thrown away afterwards.
set -euo pipefail

folder=$(mktemp -d)
PATH=$folder/bin:$PATH
export STATE=$folder/state CALLS=$folder/calls
# Where systemd notes what starts with the server. The script reads it there.
export WANTS=/etc/systemd/system/multi-user.target.wants
mkdir -p "$folder/bin" "$STATE/images" "$STATE/registry"

cat >"$folder/bin/docker" <<'STUB'
#!/bin/bash
# An image is a file with the commit that it was made from.
echo "docker $*" >>"$CALLS"
file() { echo "$STATE/images/${1//\//_}"; }
case "$1 ${2:-}" in
"image inspect") cat "$(file "${*: -1}")" ;;
"pull --quiet")
  [[ ! -e $STATE/private ]] || { echo "Error response from daemon: denied" >&2 && exit 1; }
  [[ -e $STATE/registry/${3##*:} ]] || { echo "Error response from daemon: manifest unknown" >&2 && exit 1; }
  cp "$STATE/registry/${3##*:}" "$(file "$3")"
  ;;
"tag "*) cp "$(file "$2")" "$(file "$3")" ;;
"rmi "*) rm "$(file "$2")" ;;
"rm -f") rm -f "$STATE/container-$3" ;;
"build "*)
  [[ ! -e $STATE/unbuildable ]] || exit 1
  git -C /opt/ktrader rev-parse HEAD >"$(file ktrader-bot:next)"
  ;;
"run "*)
  all=$*
  # The whole signal log adds up, or it does not.
  if [[ $all == *src/check-log.ts ]]; then
    [[ ! -e $STATE/killed ]] || exit 137
    # Like Docker, it takes a name once only.
    name=${all#*--name } && name=$STATE/container-${name%% *}
    [[ ! -e $name ]] || { echo "docker: Error response from daemon: Conflict." >&2 && exit 125; }
    touch "$name"
    # A move has to find its lock free all the while.
    flock --nonblock /run/ktrader/release.lock true || touch "$STATE/in-the-way"
    while [[ -e $STATE/long-log ]]; do /usr/bin/sleep 0.1; done
    rm "$name"
    [[ ! -e $STATE/broken-log ]]
    exit
  fi
  told=${all#*src/release.ts }
  if [[ $told == look ]]; then
    [[ ! -e $STATE/speechless ]] || exit 1
    cat >"$STATE/facts"
    if [[ -e $STATE/asked ]]; then cat "$STATE/asked" && rm "$STATE/asked"; fi
  elif [[ $told == trades* ]]; then
    [[ ! -e $STATE/mute ]] || exit 1
    [[ ! -e $STATE/idle ]] || exit 3
  else
    echo "$told" >>"$STATE/told"
  fi
  ;;
esac
STUB
cat >"$folder/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >>"$CALLS"
unit=${*: -1}
case $1 in
enable) [[ $unit != ktrader-bot@? ]] || ln -sf /etc/systemd/system/ktrader-bot@.service "$WANTS/$unit.service" ;;
disable) rm -f "$WANTS/$unit.service" ;;
start) [[ ! -e $STATE/broken ]] ;;
show)
  if [[ $* != *ActiveState* ]]; then
    echo 4242
  elif [[ -L $WANTS/$unit.service ]]; then
    if [[ -e $STATE/stopped ]]; then echo inactive; else echo active; fi
  elif [[ -e $STATE/left-behind ]]; then
    rm "$STATE/left-behind"
    echo activating
  else
    echo inactive
  fi
  ;;
esac
STUB
cat >"$folder/bin/journalctl" <<'STUB'
#!/bin/bash
# What the bots that wait for the lease have said: the two that are always there, one more
# of the owner's list, and other lines.
echo '{"event":"bot_started","message":"The bot starts."}'
echo 'A line that is not JSON'
echo '{"event":"lease_waiting","message":"Ether: Another process trades. Waiting for its lease."}'
[[ -e $STATE/no-paper ]] ||
  echo '{"event":"lease_waiting","message":"Another process trades. Waiting for its lease."}'
[[ -e $STATE/one-sided ]] ||
  echo '{"event":"lease_waiting","message":"Real money: Another process trades. Waiting for its lease."}'
STUB
# Time passes only here. After the seconds in "busy" the memory is as in "meminfo-later".
cat >"$folder/bin/sleep" <<'STUB'
#!/bin/bash
[[ -e $STATE/busy ]] || exit 0
left=$(($(<"$STATE/busy") - $1))
echo "$left" >"$STATE/busy"
((left > 0)) || { rm "$STATE/busy" && mv "$STATE/meminfo-later" "$MEMORY_INFO"; }
STUB
# What the recorder of this server says about itself.
# shellcheck disable=SC2016
printf '#!/bin/bash\ncat "$STATE/recorder"\nprintf "\\n200"\n' >"$folder/bin/curl"
# The free memory: enough for a second bot, from both lines together.
export MEMORY_INFO=$folder/meminfo
memory() { printf 'MemTotal: 1900000 kB\nMemFree: 1 kB\nMemAvailable: %s kB\nSwapFree: %s kB\n' "$1" "$2" >"$MEMORY_INFO"; }
memory 400000 200000
# A moment between two decisions of the bot.
# shellcheck disable=SC2016
printf '#!/bin/bash\n[[ $1 != +%%-S ]] || { echo 20 && exit; }\nexec /usr/bin/date "$@"\n' >"$folder/bin/date"
chmod +x "$folder"/bin/*

# main, with what the server needs of it.
main=$folder/main
git init --quiet --initial-branch main "$main"
git -C "$main" config user.name ci
git -C "$main" config user.email ci@example.com
mkdir -p "$main/apps/bot/deploy" "$main/docs"
cp -r apps/bot/deploy/aws "$main/apps/bot/deploy/aws"
commit() { # Changes one file and names the commit.
  echo "$2" >>"$main/$1"
  git -C "$main" add .
  git -C "$main" commit --quiet -m "$2"
  git -C "$main" rev-parse HEAD
}
passes() { echo "$1" >"$STATE/registry/$1"; }

first=$(commit apps/bot/code "The first version")
rm -rf /opt/ktrader
git clone --quiet "$main" /opt/ktrader
mkdir -p "$WANTS"
ln -sf /etc/systemd/system/ktrader-bot@.service "$WANTS/ktrader-bot@a.service"
echo "$first" | tee "$STATE/images/ktrader-bot:a" >"$STATE/images/ktrader-bot:next"

look() {
  : >"$CALLS"
  : >"$STATE/told"
  bash /opt/ktrader/apps/bot/deploy/aws/ktrader-bot.sh releases
}
fact() { jq -r "$1" "$STATE/facts"; }
is() {
  if [[ $1 != "$2" ]]; then
    echo "Expected \"$2\" and got \"$1\"."
    cat "$CALLS"
    exit 1
  fi
}
in_use() { # The places that start with the server: one, unless a move was cut off.
  for one in a b; do
    [[ ! -L $WANTS/ktrader-bot@$one.service ]] || echo "$one"
  done | paste -sd ' ' -
}
image() { cat "$STATE/images/ktrader-bot:$1"; }
none() { # Nothing of this kind was called, or is in the file that is named.
  if grep -E "$1" "${2:-$CALLS}"; then
    echo "This must not happen here."
    exit 1
  fi
}

echo "Without anything new, nothing happens."
look
is "$(fact .current.commit)" "$first"
is "$(fact .ready)" null
is "$(fact .previous)" null
is "$(fact .problem)" null
none "docker pull|systemctl (start|stop)"

echo "A change that is not the bot's is no new version."
commit docs/page "A page of the docs" >/dev/null
look
none "docker pull"
is "$(fact .ready)" null

echo "A version is fetched once its image is there, and the bot goes on."
second=$(commit apps/bot/code "The second version")
third=$(commit apps/bot/code "A change that has not passed yet")
look
is "$(fact .ready)" null
passes "$second"
look
is "$(image next)" "$second"
is "$(fact .ready.commit)" "$second"
is "$(fact .ready.count)" 1
is "$(fact '.ready.changes | join("|")')" "The second version"
is "$(fact .own)" "$second"
is "$(in_use)" a
none "systemctl (start|stop)"

echo "It is not fetched again."
look
none "docker pull .*$second"

echo "The owner's click starts it next to the old one, and only then ends the old one."
echo "move $second click-1" >"$STATE/asked"
look
is "$(in_use)" b
is "$(image b)" "$second"
is "$(<"$STATE/told")" "finish click-1"
is "$(grep -oE "systemctl (start|enable|stop) ktrader-bot@.$" "$CALLS" | tail -3 | paste -sd ,)" \
  "systemctl start ktrader-bot@b,systemctl enable ktrader-bot@b,systemctl stop ktrader-bot@a"
is "$(git -C /opt/ktrader rev-parse HEAD)" "$second"
test -x /usr/local/bin/ktrader-bot
look
is "$(fact .current.commit)" "$second"
is "$(fact .ready)" null
is "$(fact .previous.commit)" "$first"

echo "The version before is still there, so going back fetches nothing."
echo "move $first click-2" >"$STATE/asked"
look
is "$(in_use)" a
is "$(<"$STATE/told")" "finish click-2"
none "docker (pull .*$first|build)"
# The newer script stays: the old version may not know how to look for new ones.
is "$(git -C /opt/ktrader rev-parse HEAD)" "$second"
is "$(fact .ready.commit)" "$second"
is "$(fact .previous)" null

echo "A version that does not start leaves the old one alone."
passes "$third"
look
is "$(fact .ready.commit)" "$third"
echo "move $third click-3" >"$STATE/asked"
touch "$STATE/broken"
if look; then
  echo "It must say that the move failed."
  exit 1
fi
rm "$STATE/broken"
is "$(in_use)" a
is "$(cut -d' ' -f1,2 "$STATE/told")" "fail click-3"
none "systemctl (stop|disable) ktrader-bot@a"

echo "One bot that is ready does not count for both."
echo "move $third click-3b" >"$STATE/asked"
touch "$STATE/one-sided"
if look; then
  echo "It must say that the move failed."
  exit 1
fi
rm "$STATE/one-sided"
is "$(in_use)" a
is "$(cut -d' ' -f1,2 "$STATE/told")" "fail click-3b"
none "systemctl (stop|disable) ktrader-bot@a"

echo "Another bot of the owner's list that is ready does not count for the one on paper."
echo "move $third click-3h" >"$STATE/asked"
touch "$STATE/no-paper"
if look; then
  echo "It must say that the move failed."
  exit 1
fi
rm "$STATE/no-paper"
is "$(in_use)" a
is "$(cut -d' ' -f1,2 "$STATE/told")" "fail click-3h"
none "systemctl (stop|disable) ktrader-bot@a"

echo "When the new one starts but does not trade, the old one is started again."
echo "move $third click-3c" >"$STATE/asked"
touch "$STATE/idle"
if look; then
  echo "It must say that the move failed."
  exit 1
fi
rm "$STATE/idle"
is "$(in_use)" a
is "$(cut -d' ' -f1,2 "$STATE/told")" "fail click-3c"
is "$(grep -c "it did not trade" "$STATE/told")" 1
is "$(grep -oE "systemctl (start|stop) ktrader-bot@.$" "$CALLS" | tail -4 | paste -sd ,)" \
  "systemctl start ktrader-bot@b,systemctl stop ktrader-bot@a,systemctl start ktrader-bot@a,systemctl stop ktrader-bot@b"

echo "While file storage does not answer, the new one stays, and the next look decides."
echo "move $third click-3d" >"$STATE/asked"
touch "$STATE/mute"
if look; then
  echo "It must say that nobody can tell."
  exit 1
fi
rm "$STATE/mute"
is "$(in_use)" b
is "$(<"$STATE/told")" ""
echo "finish $third click-3d" >"$STATE/asked"
look
is "$(<"$STATE/told")" "finish click-3d"
none "systemctl (start|stop)"
echo "move $first click-3e" >"$STATE/asked"
look
is "$(in_use)" a

echo "A bot that somebody stops meanwhile is not started again."
echo "move $third click-3f" >"$STATE/asked"
touch "$STATE/idle" "$STATE/stopped"
look
is "$(in_use)" b
is "$(<"$STATE/told")" "finish click-3f"
none "systemctl start ktrader-bot@a"
rm "$STATE/idle" "$STATE/stopped"
echo "move $first click-3g" >"$STATE/asked"
look
is "$(in_use)" a

echo "What a move that was cut off left behind is ended, unless it is the only one that runs."
touch "$STATE/left-behind" "$STATE/stopped"
look
none "systemctl (stop|disable)"
rm "$STATE/stopped"
look
grep -q "systemctl stop ktrader-bot@b" "$CALLS"
none "systemctl (stop|disable) ktrader-bot@a"

echo "A move that was cut off after the change is brought to its end."
echo "finish $first click-4" >"$STATE/asked"
look
is "$(<"$STATE/told")" "finish click-4"

echo "Images that nobody may fetch are told to the owner."
fourth=$(commit apps/bot/code "The fourth version")
touch "$STATE/private"
look
look
is "$(fact .problem | grep -c "make it public")" 1
rm "$STATE/private"
look
look
is "$(fact .problem)" null

echo "A version that cannot tell the page anything does not keep the next one away."
fifth=$(commit apps/bot/code "The fifth version")
passes "$fifth"
touch "$STATE/speechless"
if look; then
  echo "It must say that the page was not told."
  exit 1
fi
rm "$STATE/speechless"
is "$(image next)" "$fifth"
none "systemctl (start|stop)"

echo "A version that was taken back is no longer on offer."
git -C "$main" checkout --quiet "$first" -- apps/bot
git -C "$main" commit --quiet -m "Take the changes back"
look
is "$(image next)" "$first"
is "$(fact .ready)" null

echo "The owner is told when GitHub does not answer."
mv "$main" "$main-away"
look
look
is "$(fact .problem | grep -c "does not reach GitHub")" 1
mv "$main-away" "$main"
look
look
is "$(fact .problem)" null

echo "While one is at it, another one does nothing."
(
  exec 9>/run/ktrader/release.lock
  flock 9
  look
  test ! -s "$CALLS"
)

echo "An update by hand takes the image that CI made, and builds when there is none."
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$fourth"
grep -q "docker build " "$CALLS"
is "$(in_use)" b
is "$(image b)" "$fourth"
passes "$third"
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$third"
none "docker build "
is "$(image a)" "$third"
is "$(in_use)" a

echo "The same update again moves nothing."
again() {
  : >"$CALLS"
  /usr/local/bin/ktrader-bot update "$1" >"$folder/said"
  cat "$folder/said"
}
stays() { # It said so, and touched neither a bot nor an image.
  is "$(grep -c "nothing to do" "$folder/said")" 1
  is "$(in_use)" a
  is "$(image a)" "$third"
  none "systemctl (start|stop|enable|disable)|docker (pull|build|tag)"
}
again "$third"
stays

echo "Neither does one that waited while another one made the same update."
exec 8>/run/ktrader/release.lock
flock 8
again "$third" 8>&- &
waiting=$!
# It has reached the lock once it waits there.
until grep -q -- "-> .*FLOCK" /proc/locks; do
  kill -0 "$waiting"
  /usr/bin/sleep 0.1
done
test ! -s "$CALLS"
exec 8>&-
wait "$waiting"
stays

echo "Nor does a commit that changes nothing about the bot."
git -C "$main" checkout --quiet -b side "$third"
page=$(commit docs/page "Another page of the docs")
git -C "$main" checkout --quiet main
git -C "$main" merge --quiet -m "Bring the page to main" side
again "$page"
stays

echo "The same update does move when the bots do not trade, or when nobody can tell."
for doubt in idle mute stopped; do
  other=b
  [[ $(in_use) == a ]] || other=a
  touch "$STATE/$doubt"
  # What comes of the move is tested further down.
  again "$third" || true
  rm "$STATE/$doubt"
  none "nothing to do" "$folder/said"
  grep -q "systemctl start ktrader-bot@$other" "$CALLS"
done
is "$(in_use)" a

echo "A move that was cut off half way leaves one place in use."
ln -sf /etc/systemd/system/ktrader-bot@.service "$WANTS/ktrader-bot@b.service"
look
is "$(in_use)" b
grep -q "systemctl stop ktrader-bot@a" "$CALLS"
none "systemctl (stop|disable) ktrader-bot@b"

echo "An update by hand goes back when the new version does not trade."
touch "$STATE/idle"
if /usr/local/bin/ktrader-bot update "$third"; then
  echo "It must say that the update failed."
  exit 1
fi
rm "$STATE/idle"
is "$(in_use)" b

echo "An update by hand that does not come up never ends the old version, and leaves the recorder alone."
touch "$STATE/broken"
: >"$CALLS"
if /usr/local/bin/ktrader-bot update "$fourth" 2>"$folder/said"; then
  echo "It must say that the update failed."
  exit 1
fi
rm "$STATE/broken"
is "$(grep -c "never stopped" "$folder/said")" 1
is "$(in_use)" b
grep -q "systemctl stop ktrader-bot@a" "$CALLS"
none "systemctl (stop|disable|restart) ktrader-bot@b|ktrader-recorder"

echo "Nor does one that can neither be fetched nor built."
git -C "$main" checkout --quiet main
sixth=$(commit apps/bot/code "The sixth version")
touch "$STATE/unbuildable"
: >"$CALLS"
if /usr/local/bin/ktrader-bot update "$sixth" 2>"$folder/said"; then
  echo "It must say that the update failed."
  exit 1
fi
rm "$STATE/unbuildable"
is "$(grep -c "could not be fetched or built" "$folder/said")" 1
is "$(in_use)" b
none "systemctl (start|enable|disable) ktrader-bot@|systemctl stop ktrader-bot@b"

echo "Without room for a second bot none is started, and the page says why."
memory 400000 190000
: >"$CALLS"
if /usr/local/bin/ktrader-bot update "$fourth" 2>"$folder/said"; then
  echo "It must say that there is no room."
  exit 1
fi
is "$(grep -c "too little free memory" "$folder/said")" 1
is "$(in_use)" b
none "systemctl (start|enable|disable) ktrader-bot@|systemctl stop ktrader-bot@b"
echo "move $(image a) click-5" >"$STATE/asked"
if look; then
  echo "It must say that the move failed."
  exit 1
fi
is "$(cut -d' ' -f1,2 "$STATE/told")" "fail click-5"
is "$(grep -c "too little free memory" "$STATE/told")" 1
none "systemctl (start|enable|disable) ktrader-bot@|systemctl stop ktrader-bot@b"

echo "Memory that is taken for less than a minute keeps no update away."
memory 400000 200000
mv "$MEMORY_INFO" "$STATE/meminfo-later"
memory 400000 190000
echo 50 >"$STATE/busy"
/usr/local/bin/ktrader-bot update "$fourth"
test ! -e "$STATE/busy"
is "$(in_use)" a
is "$(image a)" "$fourth"
/usr/local/bin/ktrader-bot update "$third"
is "$(in_use)" b

echo "It stays, and says so, when nobody can tell."
touch "$STATE/mute"
if /usr/local/bin/ktrader-bot update "$third"; then
  echo "It must say that nobody can tell."
  exit 1
fi
rm "$STATE/mute"
is "$(in_use)" a

echo "The check after an update finds one bot, its log and the recorder well, and changes nothing."
mkdir -p /etc/ktrader
echo "RECORDER_DATA_DIR=/data/live" >/etc/ktrader/mode.env
echo '{"ok":true,"problems":[]}' >"$STATE/recorder"
checks() { # Runs it and keeps what it said.
  : >"$CALLS"
  /usr/local/bin/ktrader-bot check >"$folder/said" 2>&1
}
finds() { # It fails for this one reason.
  if checks; then
    echo "It must find this: $1"
    exit 1
  fi
  is "$(grep "WRONG:" "$folder/said" | grep -c "$1")" 1
  is "$(grep -c "WRONG:" "$folder/said")" 1
}
checks
is "$(grep -c "one bot runs, in place a, commit $third" "$folder/said")" 1
is "$(grep -c "the recorder is well" "$folder/said")" 1
grep -q "source=/run/ktrader/bot-a.env.* ktrader-bot:a .*src/check-log.ts" "$CALLS"
none "systemctl (start|stop|enable|disable|restart)|docker (pull|build|tag)"

echo "It names each thing that is wrong."
for doubt in idle mute; do
  touch "$STATE/$doubt"
  finds "not both bots were seen trading"
  rm "$STATE/$doubt"
done
touch "$STATE/stopped"
finds "the bot in place a does not run"
rm "$STATE/stopped"
touch "$STATE/left-behind"
finds "a second bot runs in place b"
touch "$STATE/broken-log"
finds "the signal log does not add up"
rm "$STATE/broken-log"
touch "$STATE/killed"
finds "the signal log was not read to its end.* ended with 137"
rm "$STATE/killed"
echo '{"ok":false,"problems":["No prices."]}' >"$STATE/recorder"
finds "the recorder is not well.*No prices"
rm /etc/ktrader/mode.env
checks
none "recorder" "$folder/said"

echo "What a check that was cut off left behind does not make the log look wrong."
touch "$STATE/container-ktrader-bot-check"
checks

echo "A second check waits for the first one, and both find all well."
touch "$STATE/long-log"
# Whatever fails below, the first one comes to its end.
trap 'rm -f "$STATE/long-log"' EXIT
/usr/local/bin/ktrader-bot check >"$folder/said-first" 2>&1 &
reading=$!
until [[ -e $STATE/container-ktrader-bot-check ]]; do
  kill -0 "$reading"
  /usr/bin/sleep 0.1
done
/usr/local/bin/ktrader-bot check >"$folder/said" 2>&1 &
waiting=$!
for _ in {1..100}; do
  ! grep -q "another check is under way" "$folder/said" || break
  /usr/bin/sleep 0.1
done
is "$(grep -c "another check is under way" "$folder/said")" 1
rm "$STATE/long-log"
wait "$reading"
wait "$waiting"
is "$(cat "$folder/said-first" "$folder/said" | grep -c "all is as it should be")" 2

echo "A move never waits for the reading of the log."
test ! -e "$STATE/in-the-way"

echo "While an update is under way it says so, and looks at nothing."
(
  exec 9>/run/ktrader/release.lock
  flock 9
  if checks 9>&-; then
    echo "It must not look at a move half way."
    exit 1
  fi
  is "$(grep -c "the version is changing right now" "$folder/said")" 1
  test ! -s "$CALLS"
)
echo "All as it should be."

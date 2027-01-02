# The stand-ins of the checks of the bot's server: Docker, systemd, AWS and the program that
# talks to the page. Git, the lock and the files are real. Sourced by bot-releases.sh and
# bot-private-images.sh, each on a machine of its own state.
# shellcheck shell=bash

folder=$(mktemp -d)
PATH=$folder/bin:$PATH
export STATE=$folder/state CALLS=$folder/calls
# Where systemd notes what starts with the server. The script reads it there.
export WANTS=/etc/systemd/system/multi-user.target.wants
mkdir -p "$folder/bin" "$STATE/images" "$STATE/registry" "$STATE/private-registry" "$STATE/params"
# Where the server keeps what it remembers.
export STATE_DIRECTORY=$folder/lib

cat >"$folder/bin/docker" <<'STUB'
#!/bin/bash
# An image is a file with the commit that it was made from, and on a second line the version
# of the private package when it has one.
echo "docker $*" | tee -a "$STATE/all" >>"$CALLS"
file() { echo "$STATE/images/${1//\//_}"; }
signed_in=""
if [[ $1 == --config ]]; then
  config=$2
  shift 2
  [[ ! -e $config/auth ]] || signed_in=yes
fi
case "$1 ${2:-}" in
"image inspect")
  line=1
  [[ $4 != *package* ]] || line=2
  found=$(file "${*: -1}")
  [[ -e $found ]] || exit 1
  sed -n "${line}p" "$found"
  ;;
"login --username")
  password=$(cat)
  [[ $password == made-up-password && ! -e $STATE/no-login ]] || exit 1
  echo "$password" >"$config/auth"
  ;;
"logout "*) rm -f "$config/auth" ;;
"pull --quiet")
  # The script that asks is ended in the middle of a download.
  if [[ -e $STATE/end-in-pull ]]; then
    rm "$STATE/end-in-pull"
    # The outermost of this one's own forebears that is the script, and no other process.
    pid=$PPID script=""
    while ((pid > 1)); do
      [[ $(tr '\0' ' ' <"/proc/$pid/cmdline") != *"ktrader-bot.sh releases"* ]] || script=$pid
      pid=$(awk '/^PPid:/ { print $2 }' "/proc/$pid/status")
    done
    kill -TERM "$script"
    exit 1
  fi
  # The private registry hands out by digest, and only to who is signed in.
  if [[ $3 == *@* ]]; then
    [[ -n $signed_in ]] || { echo "Error response from daemon: no basic auth credentials" >&2 && exit 1; }
    [[ ! -e $STATE/no-pull ]] || { cat "$STATE/no-pull" >&2 && exit 1; }
    found=$STATE/private-registry/${3##*@}
    [[ -e $found ]] || { echo "Error response from daemon: manifest unknown" >&2 && exit 1; }
    cp "$found" "$(file "$3")"
    exit
  fi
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
echo "systemctl $*" | tee -a "$STATE/all" >>"$CALLS"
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
# AWS: the parameters are files, and so is what the private registry lists.
cat >"$folder/bin/aws" <<'STUB'
#!/bin/bash
echo "aws $*" | tee -a "$STATE/all" >>"$CALLS"
case "$1 $2" in
"ssm get-parameter")
  [[ ! -e $STATE/no-ssm ]] || { echo "Could not connect to the endpoint URL" >&2 && exit 255; }
  all="$*"
  name=${all#*--name }
  name=${name%% *}
  name=${name##*/}
  # "silent-<name>" holds how often it still answers for that one.
  if [[ -e $STATE/silent-$name ]]; then
    left=$(<"$STATE/silent-$name")
    ((left > 0)) || { echo "Could not connect to the endpoint URL" >&2 && exit 255; }
    echo $((left - 1)) >"$STATE/silent-$name"
  fi
  # How long such a question may take, and how often it is tried.
  [[ $name != BOT_IMAGES && $name != CONTRACT_PACKAGES ]] ||
    [[ $all == *"--cli-connect-timeout 5 --cli-read-timeout 10"* && ${AWS_MAX_ATTEMPTS:-} == 1 ]] ||
    touch "$STATE/asked-too-long"
  [[ -e $STATE/params/$name ]] || { echo "An error occurred (ParameterNotFound)" >&2 && exit 254; }
  cat "$STATE/params/$name"
  ;;
"ecr describe-images")
  [[ ! -e $STATE/no-list ]] || { cat "$STATE/no-list" >&2 && exit 254; }
  cat "$STATE/images.json" 2>/dev/null || echo '{"imageDetails":[]}'
  ;;
"ecr get-login-password")
  [[ ! -e $STATE/no-password ]] || exit 254
  echo made-up-password
  ;;
esac
STUB
# What the recorder of this server says about itself.
# shellcheck disable=SC2016
printf '#!/bin/bash\ncat "$STATE/recorder"\nprintf "\\n200"\n' >"$folder/bin/curl"
# The free memory: enough for a second bot, from both lines together.
export MEMORY_INFO=$folder/meminfo
memory() { printf 'MemTotal: 1900000 kB\nMemFree: 1 kB\nMemAvailable: %s kB\nSwapFree: %s kB\n' "$1" "$2" >"$MEMORY_INFO"; }
memory 820000 200000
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
cp -R apps/bot/deploy/aws "$main/apps/bot/deploy/aws"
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


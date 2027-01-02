#!/bin/bash
# With the parameter BOT_IMAGES the bot's server fetches its images from a private registry,
# where they have ktrader's private package in them (docs/bot-private-package.md). The same
# stand-ins as bot-releases.sh, so this too needs an administrator, on a machine that is
# thrown away afterwards. No address or digest here is a real one.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=bot-server.sh
. "$(dirname "$0")/bot-server.sh"

repository=registry.dkr.ecr.us-east-2.amazonaws.com/ktrader/bot
param() { echo "$2" >"$STATE/params/$1"; }
pushed=0
# The release: one image of a commit with a version of the package. The labels are those two,
# unless a third and fourth argument say otherwise.
release() {
  pushed=$((pushed + 1))
  local digest
  digest=sha256:$(printf '%064d' "$pushed")
  printf '%s\n%s\n' "${3-$1}" "${4-$2}" >"$STATE/private-registry/$digest"
  [[ -e $STATE/images.json ]] || echo '{"imageDetails":[]}' >"$STATE/images.json"
  jq --arg digest "$digest" --arg tag "$2-${1:0:12}-900$pushed-1" --argjson at "$pushed" \
    '.imageDetails += [{imageDigest: $digest, imagePushedAt: $at, imageTags: [$tag]}]' \
    "$STATE/images.json" >"$STATE/images.part"
  mv "$STATE/images.part" "$STATE/images.json"
}
# A move as the program of the page prints it: the package on a line of its own.
ask() { printf 'move %s click-%s\n%s' "$1" "$2" "${3:+$3$'\n'}" >"$STATE/asked"; }
signed_out() {
  test ! -e /run/ktrader/registry-login
  is "$(grep -c -- "login --username" "$CALLS")" "$(grep -c -- "registry-login logout" "$CALLS")"
}
fails() { # The command fails and says this.
  local words=$1
  shift
  : >"$CALLS"
  if "$@" >"$folder/said" 2>&1; then
    echo "It must fail: $*"
    exit 1
  fi
  cat "$folder/said"
  is "$(grep -c "$words" "$folder/said")" 1
}
ready() { fact '.ready | if . == null then "none" else "\(.commit) \(.package // "public")" end'; }
before() { fact '.previous | if . == null then "none" else "\(.commit) \(.package // "public")" end'; }
now() { fact '"\(.current.commit) \(.current.package // "public")"'; }
untouched() { none "systemctl (start|stop|enable|disable)|docker build"; }

silent() { echo "${2:-0}" >"$STATE/silent-$1"; }
answers() { rm -f "$STATE/silent-$1"; }

echo "A server that never had the parameter goes on as before when Parameter Store does not answer."
second=$(commit apps/bot/code "The second version")
passes "$second"
silent BOT_IMAGES
look
is "$(ready)" "$second public"
is "$(fact .problem)" null
test ! -e "$STATE_DIRECTORY/bot-images"
is "$(grep -c "name /ktrader/bot/BOT_IMAGES" "$CALLS")" 1
for name in KALSHI_API_KEY_ID KALSHI_PRIVATE_KEY DATABASE_URL BLOB_READ_WRITE_TOKEN; do param "$name" made-up; done
silent CONTRACT_PACKAGES
bash /opt/ktrader/apps/bot/deploy/aws/ktrader-bot.sh secrets a
none CONTRACT_PACKAGES /run/ktrader/bot-a.env
answers BOT_IMAGES
answers CONTRACT_PACKAGES
git -C "$main" reset --quiet --hard "$first"
git -C /opt/ktrader fetch --quiet origin main
echo "$first" >"$STATE/images/ktrader-bot:next"

param BOT_IMAGES "$repository"

echo "Without a release there is nothing new, and no public image is fetched either."
second=$(commit apps/bot/code "The second version, unreleased")
passes "$second"
look
is "$(ready)" none
is "$(fact .problem)" null
none "docker pull|login"
git -C "$main" reset --quiet --hard "$first"
git -C /opt/ktrader fetch --quiet origin main

echo "The release of the commit that trades is offered: the same code with the package."
release "$first" 0.1.0
look
is "$(ready)" "$first 0.1.0"
is "$(now)" "$first public"
is "$(fact .ready.count)" 0
is "$(fact '.ready.changes | length')" 0
grep -q "docker --config /run/ktrader/registry-login pull --quiet $repository@sha256:" "$CALLS"
grep -q "aws ecr get-login-password --region us-east-2" "$CALLS"
signed_out
untouched
none "ghcr.io"

echo "It is not fetched again."
look
none "docker pull|login"
is "$(ready)" "$first 0.1.0"
is "$(grep -c "describe-images" "$CALLS")" 1

echo "The move to it, and back to the public image, and forward again. None fetches."
ask "$first" 1 0.1.0
look
is "$(in_use)" b
look
is "$(now)" "$first 0.1.0"
is "$(before)" "$first public"
is "$(ready)" none
ask "$first" 2
look
is "$(in_use)" a
none "docker (pull|build )"
look
is "$(now)" "$first public"
is "$(ready)" "$first 0.1.0"
is "$(before)" none
ask "$first" 3 0.1.0
look
is "$(in_use)" b
none "docker (pull|build )"

echo "A new package on the same commit is newer."
release "$first" 0.2.0
look
is "$(ready)" "$first 0.2.0"
signed_out
ask "$first" 4 0.2.0
look
is "$(in_use)" a
look
is "$(now)" "$first 0.2.0"
is "$(before)" "$first 0.1.0"

echo "Back to the package before, and forward, each by what the other place holds."
ask "$first" 5 0.1.0
look
is "$(in_use)" b
none "docker (pull|build )"
look
is "$(now)" "$first 0.1.0"
is "$(ready)" "$first 0.2.0"
ask "$first" 6 0.2.0
look
is "$(in_use)" a
none "docker (pull|build )"

echo "An older release of the same commit, run again, does not replace what is newer."
release "$first" 0.1.5
look
none "docker pull"
is "$(ready)" none
echo "A release candidate comes before its release."
release "$first" 0.2.0-rc.1
look
none "docker pull"

echo "An older commit is tried when the newest has no release."
second=$(commit apps/bot/code "The second version, again")
third=$(commit apps/bot/code "The third version")
release "$second" 0.2.0
look
is "$(ready)" "$second 0.2.0"
is "$(fact .ready.count)" 1

echo "An image without its labels, or with others, is refused, said on the page and not fetched again."
for labels in "$third|" "|0.4.0" "$second|0.4.0" "$third|0.2.9"; do
  release "$third" 0.4.0 "${labels%|*}" "${labels#*|}"
  look
  is "$(ready)" "$second 0.2.0"
  grep -q "docker --config /run/ktrader/registry-login pull" "$CALLS"
  none "docker tag .* ktrader-bot:next"
  signed_out
  look
  none "docker pull|--config"
  is "$(fact .problem | grep -c "does not carry the labels")" 1
done

echo "A release further back than the public images are looked for is found too."
for one in {1..25}; do commit docs/page "Page $one" >/dev/null; done
rm "$STATE/images.json"
release "$third" 0.4.0
look
is "$(ready)" "$third 0.4.0"
is "$(fact .problem)" null

echo "Of one code the highest version counts, also on an older commit and pushed earlier."
newest=$(git -C "$main" rev-parse HEAD)
release "$third" 0.4.2
release "$third" 0.4.1
release "$newest" 0.4.1
look
is "$(ready)" "$third 0.4.2"
look
none "docker pull|login"

echo "A registry that says no is told to the owner, and nothing stays signed in."
rm "$STATE/images.json"
release "$third" 0.5.0
says() { is "$(fact .problem | grep -c "$1")" 1; }
refused() {
  look
  look
  says "$1"
  is "$(ready)" "$third 0.4.2"
  signed_out
  untouched
  none "ghcr.io"
}
touch "$STATE/no-login"
refused "does not let the server in"
rm "$STATE/no-login"
touch "$STATE/no-password"
refused "does not let the server in"
rm "$STATE/no-password"
echo "Error response from daemon: denied: not authorized" >"$STATE/no-pull"
refused "does not let the server in"
echo "Error response from daemon: connection refused" >"$STATE/no-pull"
refused "could not be fetched from the private registry"
rm "$STATE/no-pull"
echo "An error occurred (AccessDeniedException)" >"$STATE/no-list"
refused "does not let the server in"
echo "Could not connect to the endpoint URL" >"$STATE/no-list"
refused "could not be fetched from the private registry"
rm "$STATE/no-list"
param BOT_IMAGES ghcr.io/somebody/else
refused "is not the address of a registry"
touch "$STATE/no-ssm"
refused "Parameter Store does not say"
rm "$STATE/no-ssm"
param BOT_IMAGES "$repository"
look
look
is "$(fact .problem)" null
is "$(ready)" "$third 0.5.0"

echo "A download that ends the script leaves no login behind, and the next one to take a turn removes one."
release "$third" 0.5.1
touch "$STATE/end-in-pull"
look && exit 1
test ! -e /run/ktrader/registry-login
mkdir -p /run/ktrader/registry-login && echo left >/run/ktrader/registry-login/auth
rm "$STATE/images.json"
look
test ! -e /run/ktrader/registry-login

echo "Code that main took back is no longer on offer."
fourth=$(commit apps/bot/code "The fourth version")
release "$fourth" 0.5.0
look
is "$(ready)" "$fourth 0.5.0"
git -C "$main" checkout --quiet "$first" -- apps/bot
git -C "$main" commit --quiet -m "Take the changes back"
back=$(git -C "$main" rev-parse HEAD)
look
none "docker pull"
is "$(ready)" none
is "$(image next)" "$(image "$(in_use)")"
echo "A release of it is a new version again, and one of older code is not."
release "$second" 0.6.0
look
is "$(ready)" none
release "$back" 0.6.0
look
is "$(ready)" "$back 0.6.0"

echo "An update by hand builds nothing: without a private image it changes nothing."
fifth=$(commit apps/bot/code "The fifth version")
passes "$fifth"
head=$(git -C /opt/ktrader rev-parse HEAD)
fails "builds none" /usr/local/bin/ktrader-bot update "$fifth"
untouched
none "docker pull|login"
is "$(git -C /opt/ktrader rev-parse HEAD)" "$head"

echo "With one it takes that, by its digest."
release "$fifth" 0.5.0
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$fifth"
none "docker build |ghcr.io"
grep -q "pull --quiet $repository@sha256:" "$CALLS"
signed_out
is "$(in_use)" b
is "$(image b | paste -sd ' ')" "$fifth 0.5.0"

echo "The same again moves nothing, and a new package on that commit does."
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$fifth" >"$folder/said"
is "$(grep -c "nothing to do" "$folder/said")" 1
untouched
release "$fifth" 0.6.0
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$fifth"
is "$(in_use)" a
is "$(image a | paste -sd ' ')" "$fifth 0.6.0"

echo "One that cannot be fetched leaves the old one trading, and builds nothing."
release "$fifth" 0.7.0
echo "Error response from daemon: denied" >"$STATE/no-pull"
fails "never stopped" /usr/local/bin/ktrader-bot update "$fifth"
rm "$STATE/no-pull"
none "docker build |systemctl (start|enable|disable) ktrader-bot@|systemctl stop ktrader-bot@a"
is "$(in_use)" a
signed_out

echo "The owner reads which package trades."
/usr/local/bin/ktrader-bot status >"$folder/said"
is "$(grep -c "commit $fifth, package 0.6.0$" "$folder/said")" 1

echo "A silent Parameter Store changes nothing, before an update and in the middle of one."
head=$(git -C /opt/ktrader rev-parse HEAD)
release "$fifth" 0.8.0
silent BOT_IMAGES
fails "Parameter Store did not answer. Nothing was changed" /usr/local/bin/ktrader-bot update "$fifth"
untouched
none "docker pull|ghcr.io"
is "$(git -C /opt/ktrader rev-parse HEAD)" "$head"
silent BOT_IMAGES 1
fails "never stopped" /usr/local/bin/ktrader-bot update "$fifth"
none "docker build |docker pull|ghcr.io|systemctl (start|enable|disable) ktrader-bot@|systemctl stop ktrader-bot@a"
is "$(in_use)" a
look
is "$(fact .problem)" null
silent BOT_IMAGES
look
is "$(fact .problem | grep -c "Parameter Store does not say")" 1
none "docker pull|ghcr.io"
answers BOT_IMAGES

echo "A commit without a release of its own gets the newest release of the same bot."
seventh=$(commit apps/bot/code "The seventh version")
release "$seventh" 0.8.0
docs=$(commit docs/page "A page after it")
: >"$CALLS"
/usr/local/bin/ktrader-bot update "$docs" >"$folder/said" || { cat "$folder/said" && exit 1; }
is "$(grep -c "$seventh makes the same bot" "$folder/said")" 1
is "$(in_use)" b
is "$(image b | paste -sd ' ')" "$seventh 0.8.0"

echo "A commit from before the private images is refused: its script would take the public one."
cp "$main/apps/bot/deploy/aws/ktrader-bot.sh" "$folder/script"
sed -i 's/BOT_IMAGES/BOT_NOTHING/g' "$main/apps/bot/deploy/aws/ktrader-bot.sh"
git -C "$main" commit --quiet -am "As before the private images"
before_them=$(git -C "$main" rev-parse HEAD)
cp "$folder/script" "$main/apps/bot/deploy/aws/ktrader-bot.sh"
git -C "$main" commit --quiet -am "With them again"
release "$before_them" 0.8.0
head=$(git -C /opt/ktrader rev-parse HEAD)
fails "from before the private images" /usr/local/bin/ktrader-bot update "$before_them"
untouched
none "docker pull|ghcr.io"
is "$(git -C /opt/ktrader rev-parse HEAD)" "$head"

echo "The settings of a start name the packages, when the parameter does."
for name in KALSHI_API_KEY_ID KALSHI_PRIVATE_KEY DATABASE_URL BLOB_READ_WRITE_TOKEN; do param "$name" made-up; done
/usr/local/bin/ktrader-bot secrets a
none CONTRACT_PACKAGES /run/ktrader/bot-a.env
param CONTRACT_PACKAGES @example/contracts
/usr/local/bin/ktrader-bot secrets a
is "$(grep -c "^CONTRACT_PACKAGES=@example/contracts$" /run/ktrader/bot-a.env)" 1
# A server that had it does not start without an answer.
silent CONTRACT_PACKAGES
fails "CONTRACT_PACKAGES could not be read" /usr/local/bin/ktrader-bot secrets a
answers CONTRACT_PACKAGES

echo "Without BOT_IMAGES the public image comes again from the next newer commit on."
rm "$STATE/params/BOT_IMAGES"
look
look
none "aws ecr|--config"
test ! -e "$STATE_DIRECTORY/bot-images"
sixth=$(commit apps/bot/code "The eighth version")
passes "$sixth"
look
is "$(ready)" "$sixth public"
echo "And back to the private image before it, from a public one."
ask "$sixth" 9
look
is "$(in_use)" a
look
is "$(now)" "$sixth public"
is "$(before)" "$seventh 0.8.0"
ask "$seventh" 10 0.8.0
look
is "$(in_use)" b
none "docker (pull|build )"
look
is "$(now)" "$seventh 0.8.0"

echo "An older program of the page names the commit alone. Without another newest image of it, the other place it is."
ask "$sixth" 11
look
is "$(in_use)" a
ask "$seventh" 12
look
is "$(in_use)" b
is "$(image b | paste -sd ' ')" "$seventh 0.8.0"
none "docker (pull|build )"

echo "An older program of the page names the commit alone. Where \"next\" holds it too, that is meant."
param BOT_IMAGES "$repository"
release "$seventh" 0.9.0
look
is "$(ready)" "$seventh 0.9.0"
ask "$seventh" 20 0.9.0
look
release "$seventh" 0.10.0
look
look
is "$(ready)" "$seventh 0.10.0"
is "$(image "$(if [[ $(in_use) == a ]]; then echo b; else echo a; fi)" | paste -sd ' ')" "$seventh 0.8.0"
ask "$seventh" 21
look
is "$(image "$(in_use)" | paste -sd ' ')" "$seventh 0.10.0"
test ! -e "$STATE/asked-too-long"

echo "Released again with its labels, the page no longer says that they are missing."
release "$seventh" 0.11.0 "$second"
look
look
is "$(fact .problem | grep -c "does not carry the labels")" 1
release "$seventh" 0.11.0
look
is "$(ready)" "$seventh 0.11.0"
is "$(fact .problem)" null

echo "Code that comes again is offered by its new commit, whatever the old one was released with."
ninth=$(commit apps/bot/code "The ninth version")
release "$ninth" 0.11.0
look
ask "$ninth" 22 0.11.0
look
look
is "$(now)" "$ninth 0.11.0"
git -C "$main" checkout --quiet "$seventh" -- apps/bot
git -C "$main" commit --quiet -m "Back to the version before"
again=$(git -C "$main" rev-parse HEAD)
release "$seventh" 0.20.0
release "$again" 0.12.0
look
is "$(ready)" "$again 0.12.0"
echo "All as it should be."

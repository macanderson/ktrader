#!/bin/bash
# The bot's image: it builds, starts, refuses to run without its keys, and gives a sign of
# life. Before that, the scripts of its server. CI runs this as turbo's task "image" of the bot
# on a machine that is thrown away: the server has the same processor. It leaves the image
# behind as ktrader-bot, and on main .github/workflows/ci.yml hands that one to the server.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
box=$(mktemp -d)
trap 'rm -rf "$box"' EXIT

shellcheck apps/bot/deploy/aws/*.sh .github/checks/bot-*.sh

echo "== An update only with a whole commit, and only on the bot's server"
bash .github/checks/bot-update.sh

echo "== A sign of life only from a bot that shows one"
sudo mkdir -p /etc/ktrader
echo "REGION=us-east-2" | sudo tee /etc/ktrader/aws.conf
bash .github/checks/bot-heartbeat.sh

echo "== A new version is fetched by itself, and moved to only when the owner asks"
# As the administrator, because it installs the script and the units like on the server.
sudo bash .github/checks/bot-releases.sh

echo "== With a private package in the images, from a private registry"
sudo bash .github/checks/bot-private-images.sh

echo "== The image"
docker build -f apps/bot/deploy/Dockerfile -t ktrader-bot \
  --label "commit=$GITHUB_SHA" \
  --label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY" .

echo "== Starts, reads its settings and refuses to run without its keys"
# Started like on the server, but without its keys. It must say what is
# missing and end with 78, before it connects to anything.
refuses() {
  code=0
  docker run --rm --network none --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory 2560m \
    --volume "$box/bot.env:/run/ktrader/bot.env:ro" \
    ktrader-bot \
    node --env-file=/run/ktrader/bot.env --import tsx src/main.ts \
    >"$box/out.txt" 2>&1 || code=$?
  cat "$box/out.txt"
  test "$code" = 78
  grep -q "$1" "$box/out.txt"
}
# A wrong value is named only when the file is read and the bot still has this setting.
echo "BOT_SHIFT_MINUTES=soon" >"$box/bot.env"
refuses BOT_SHIFT_MINUTES
echo "BOT_SHIFT_MINUTES=60" >"$box/bot.env"
refuses BLOB_READ_WRITE_TOKEN
cp "$box/bot.env" "$box/blob.env"
echo "DOCUMENTS_BUCKET=not-a-real-bucket" >>"$box/bot.env"
refuses AWS_REGION
echo "AWS_REGION=us-east-2" >>"$box/bot.env"
refuses KALSHI_PRIVATE_KEY
mv "$box/blob.env" "$box/bot.env"
echo "BLOB_READ_WRITE_TOKEN=not-a-real-token" >>"$box/bot.env"
refuses KALSHI_PRIVATE_KEY

# Runs a program of the image that cannot reach the network, so it must fail and say this.
fails_with() {
  local words=$1
  shift
  code=0
  docker run --rm --network none --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges --memory 256m \
    --mount "type=bind,source=$box/bot.env,target=/run/ktrader/bot.env,readonly" \
    ktrader-bot \
    node --env-file=/run/ktrader/bot.env --import tsx "$@" \
    >"$box/out.txt" 2>&1 || code=$?
  cat "$box/out.txt"
  test "$code" = 1
  grep -q "$words" "$box/out.txt"
}
echo "== The sign of life runs in this image"
# The check that the server runs once a minute, in the same image. Without a
# network it cannot read the bot's status, so it must not call the bot alive.
fails_with "The status could not be read" deploy/aws/heartbeat.mjs
echo "== What the server says about its versions runs in this image"
fails_with "The versions could not be written down" src/release.ts finish some-id

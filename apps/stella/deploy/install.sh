#!/bin/bash
# Makes this machine Stella's server, or brings it up to the version of this checkout. As root,
# on Ubuntu 24.04 for arm64. It can run again at any time: what is there already stays.
# The first boot runs it (terraform/live/stella/boot.sh.tpl), and after that update.sh.
set -euo pipefail
cd "$(dirname "$0")"
export DEBIAN_FRONTEND=noninteractive HOME=/root
tools=/opt/tools
mkdir -p "$tools" /etc/stella

# For the server, and for whatever a session builds. A session has no root: what it needs beyond
# this it installs below its home, which outlives the machine.
packages=(build-essential docker.io golang-go iptables jq libssl-dev pkg-config python3-venv
  ripgrep shellcheck unzip xz-utils zstd)
if ! dpkg-query --show "${packages[@]}" >/dev/null 2>&1; then
  apt-get update -q
  apt-get install -q -y --no-install-recommends "${packages[@]}"
fi

# fetch <name> <version> <sha256> <address>: unpacks it into /opt/tools/<name>-<version>.
fetch() {
  local to=$tools/$1-$2 file=$tools/$1.download
  [[ ! -d $to ]] || return 0
  curl --fail --silent --show-error --location --retry 5 --output "$file" "$4"
  echo "$3  $file" | sha256sum --check --quiet
  rm -rf "$to.half"
  mkdir "$to.half"
  if [[ $4 == *.zip ]]; then
    unzip -q "$file" -d "$to.half"
  else
    tar --extract --file "$file" --directory "$to.half" --strip-components=1 --no-same-owner
  fi
  mv "$to.half" "$to"
  rm "$file"
}
link() { ln -sfn "$1" "/usr/local/bin/${2:-$(basename "$1")}"; }

fetch node 26.15.1 47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420 \
  https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-arm64.tar.xz
fetch stella 0.9.539 2baeccc9bbf85c847bf5437685ec0b9d0664c410734630af34370beef6b0c3aa \
  https://github.com/macanderson/stella/releases/download/v0.9.539/stella-0.9.539-aarch64-unknown-linux-gnu.tar.gz
fetch gh 2.89.0 9e64a623dfc242990aa5d9b3f507111149c4282f66b68eaad1dc79eeb13b9ce5 \
  https://github.com/cli/cli/releases/download/v2.89.0/gh_2.89.0_linux_arm64.tar.gz
fetch terraform 1.17.2 858e08c181a76b6b223e8c767a8e983922eebe2d062db949a2de66ce040c368c \
  https://releases.hashicorp.com/terraform/1.17.2/terraform_1.17.2_linux_arm64.zip
fetch aws 2.44.11 663700dbba5c4ec99927bf5b05e136d57f58914f5cf19df19837a0b567d5064b \
  https://awscli.amazonaws.com/awscli-exe-linux-aarch64-2.44.11.zip
for name in node npm npx; do link "$tools/node-26.15.1/bin/$name"; done
link "$tools/stella-0.9.539/stella"
link "$tools/gh-2.89.0/bin/gh"
link "$tools/terraform-1.17.2/terraform"
link "$tools/aws-2.44.11/aws/dist/aws"
link "$(cd .. && pwd)/bin/coding-session.mjs" coding-session
# from_npm <name> <version>: like fetch, for a program that npm has.
from_npm() {
  [[ ! -d $tools/$1-$2 ]] || return 0
  rm -rf "$tools/$1.half"
  npm install --global --prefix "$tools/$1.half" "$1@$2"
  mv "$tools/$1.half" "$tools/$1-$2"
}
# Node brings no Corepack any more. pnpm is the version that package.json names, and switches itself to
# the one that another repository names. Corepack is here for the yarn of other repositories.
pnpm=$(node -p 'require("../../../package.json").packageManager.split("+")[0].split("@")[1]')
from_npm pnpm "$pnpm"
for name in pnpm pnpx; do link "$tools/pnpm-$pnpm/bin/$name"; done
from_npm corepack 0.37.0
"$tools/corepack-0.37.0/bin/corepack" enable --install-directory /usr/local/bin yarn
if [[ ! -d $tools/uv-0.14.0 ]]; then
  python3 -m venv "$tools/uv.half"
  "$tools/uv.half/bin/pip" install --quiet --no-deps --require-hashes --requirement /dev/stdin <<'X'
uv==0.14.0 --hash=sha256:8e0f49f43a6b8dffa1101e53543e751f8ef2b89e2554b820dfd556bc4a4ae3c3 --hash=sha256:48006965143d897c13ea391911db5611305bddbfb87cd3703ee5ffe72515a471
X
  mv "$tools/uv.half" "$tools/uv-0.14.0"
fi
link "$tools/uv-0.14.0/bin/uv"
# What a browser needs of the system. A session installs the browser itself with its project.
if [[ ! -e $tools/browser-libraries ]]; then
  npx --yes playwright@1.63.0 install-deps chromium
  touch "$tools/browser-libraries"
fi

# `coding` is the server and holds the keys. `stella` is who every session runs as: it gets the
# keys that its work needs and can read no others. The numbers are fixed: the disk outlives the
# machine, and its files belong to numbers.
getent group stella >/dev/null || groupadd --system --gid 500 stella
id stella >/dev/null 2>&1 ||
  useradd --system --uid 500 --gid stella --home-dir /srv/stella/home --no-create-home --shell /bin/bash stella
id coding >/dev/null 2>&1 ||
  useradd --system --uid 501 --gid stella --home-dir /srv/stella --no-create-home --shell /usr/sbin/nologin coding
install -d -o root -g root -m 0755 /srv/stella
install -d -o coding -g stella -m 0750 /srv/stella/sessions
install -d -o stella -g stella -m 0750 /srv/stella/trees /srv/stella/home
# The last 5% of the disk are the server's. A session that fills it must not stop the others.
tune2fs -u coding "$(findmnt --noheadings --output SOURCE /srv/stella)" >/dev/null
# For everybody on this machine. `gh` finds the sign-in in GH_CONFIG_DIR, where `src/github.ts` keeps it fresh.
git config --system credential.https://github.com.helper '!gh auth git-credential'

# Stella takes such a file only from a folder of its own user, and sets the rights of the file
# itself. So it cannot be in /etc, which a session cannot write to. That user writes them: in a
# folder of a session, root could be led to any other file by a link.
install -d -o stella -g stella -m 0700 /srv/stella/efforts
for effort in low medium high xhigh max; do
  printf '[meta]\nscope = "overlay"\n\n[agents.default]\neffort = "%s"\n' "$effort" |
    setpriv --reuid=stella --regid=stella --init-groups --no-new-privs -- \
      tee "/srv/stella/efforts/$effort.toml" >/dev/null
done

# Six builds at once can want more than the machine has for a moment.
if [[ ! -e /swapfile ]]; then
  fallocate --length 8G /swapfile
  chmod 0600 /swapfile
  mkswap /swapfile
  echo "/swapfile none swap sw 0 0" >>/etc/fstab
  swapon /swapfile
fi

(cd ../../.. && pnpm install --frozen-lockfile --ignore-scripts --prod --filter stella)

install -m 0644 units/* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --quiet stella-engine.service stella.service stella-heartbeat.timer stella-update.timer
# The turns that this cuts off go on by themselves.
systemctl restart stella-engine.service stella.service
systemctl start stella-heartbeat.timer stella-update.timer

# The server is well on 8091 as soon as it runs, and on 8090 when the engine is well too.
is_well() {
  for _ in $(seq 60); do
    if curl --fail --silent --output /dev/null "http://127.0.0.1:$1/healthz"; then return 0; fi
    sleep 2
  done
  echo "Port $1 is not well. journalctl -u stella -u stella-engine says why." >&2
  return 1
}
is_well 8091
# From here on update.sh leaves this version alone. Without that, an engine that does not start
# would restart the sessions every five minutes.
git -C ../../.. rev-parse HEAD >/etc/stella/commit
is_well 8090

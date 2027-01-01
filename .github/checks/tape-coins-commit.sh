#!/bin/bash
# Does the version of apps/tape that terraform/live/market builds know every setting that the machine gives it?
# A version from before a setting ends with code 78, and the old machine is gone by then. Fetches the commit
# from GitHub as the machine does, so one that GitHub does not serve fails here too.
# Another commit to try: bash .github/checks/tape-coins-commit.sh <commit>
set -euo pipefail
cd "$(dirname "$0")/../.."
market=terraform/live/market
commit=${1:-$(sed -n 's/^  commit = "\([0-9a-f]*\)"$/\1/p' "$market/coins.tf")}
[[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "No commit found in $market/coins.tf" >&2; exit 1; }
settings=$(sed -n '/ktrader-coins\.service <</,/^X$/p' "$market/coins.sh.tpl" | grep -o 'TAPE_[A-Z_]*' | sort -u)
[[ $settings == *TAPE_KRAKEN_PAIRS* ]] || { echo "No settings found in $market/coins.sh.tpl" >&2; exit 1; }
# In a repository of its own: a fetch with --depth cuts the history of the checkout that it runs in, for every worktree.
own=$(mktemp -d)
trap 'rm -rf "$own"' EXIT
git init -q "$own"
git -C "$own" fetch -q --depth 1 https://github.com/macanderson/ktrader.git "$commit"
for name in $settings; do
  git -C "$own" grep -q "env(\"$name\")\|list(\"$name\"" "$commit" -- apps/tape/coins.go || {
    echo "The recorder at $commit does not know $name, which coins.sh.tpl sets. Name a newer commit in $market/coins.tf." >&2
    exit 1
  }
done

#!/bin/bash
# Do the versions of apps/tape that terraform/live/market and terraform/live/platform build know every setting that
# the machines give them? A version from before a setting ends with code 78 or does not do what it says, and the old
# machine is gone by then. Fetches the commits from GitHub as the machines do, so one that GitHub does not serve
# fails here too.
# Another commit to try: bash .github/checks/tape-coins-commit.sh <commit>
set -euo pipefail
cd "$(dirname "$0")/../.."
# In a repository of its own: a fetch with --depth cuts the history of the checkout that it runs in, for every worktree.
# One for each fetch: what git tidies up behind a fetch can meet the next one ("shallow file has changed since we read it").
all=$(mktemp -d)
trap 'rm -rf "$all"' EXIT

try() { # <file with `commit = `> <file with the unit> <the unit> <a setting that it has> <commit to try, or nothing>
  local commit=$5 settings name own
  own=$(mktemp -d -p "$all")
  git init -q "$own"
  # Nothing may write there while the folder is taken away.
  git -C "$own" config maintenance.auto false
  [[ -n $commit ]] || commit=$(sed -n 's/^  commit = "\([0-9a-f]*\)"$/\1/p' "$1")
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "No commit found in $1" >&2; exit 1; }
  settings=$(sed -n "/$3\\.service <</,/^X\$/p" "$2" | grep -o 'TAPE_[A-Z_]*' | sort -u)
  [[ $settings == *$4* ]] || { echo "No settings found in $2" >&2; exit 1; }
  git -C "$own" fetch -q --depth 1 https://github.com/macanderson/ktrader.git "$commit"
  for name in $settings; do
    git -C "$own" grep -q "\"$name\"" "$commit" -- "apps/tape/$6" || {
      echo "The recorder at $commit does not know $name, which $2 sets. Name a newer commit in $1." >&2
      exit 1
    }
  done
  # The upgrade of the other machine waits for this page (terraform/live/platform/up.mjs).
  [[ $1 != */platform/* ]] || git -C "$own" grep -q '/health/whole"' "$commit" -- "apps/tape/$7" || {
    echo "The recorder at $commit has no page /health/whole in $7. Name a newer commit in $1." >&2
    exit 1
  }
}
live=terraform/live
try $live/market/coins.tf $live/market/coins.sh.tpl ktrader-coins TAPE_KRAKEN_PAIRS "${1:-}" coins.go
try $live/platform/tape.tf $live/platform/coins.sh.tpl ktrader-coins TAPE_COINBASE_PAIRS "${1:-}" coins.go coins.go
try $live/platform/tape.tf $live/platform/tape.sh.tpl ktrader-tape TAPE_INDEX_IDS "${1:-}" main.go report.go

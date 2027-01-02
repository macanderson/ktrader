#!/bin/bash
# Does a new database server get the server/ of this checkout? Its first boot fetches `commit` of
# terraform/live/data/main.tf from GitHub and runs that commit's install.sh, not the one that
# terraform/live/data/tests/restore.sh tries. One from before the restore makes an empty database where the
# backup should come back. Fetches as the machine does, so a commit that GitHub does not serve fails here too.
# Another commit to try: bash .github/checks/database-commit.sh <commit>
set -euo pipefail
cd "$(dirname "$0")/../.."
data=terraform/live/data
commit=${1:-$(sed -n 's/^  commit = "\([0-9a-f]*\)"$/\1/p' "$data/main.tf")}
[[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "No commit of 40 letters found in $data/main.tf" >&2; exit 1; }
# Into a repository of its own: a fetch of depth 1 cuts the history of the one that it writes to.
there=$(mktemp -d)
trap 'rm -rf "$there"' EXIT
git init -q "$there"
git -C "$there" fetch -q --depth 1 https://github.com/macanderson/ktrader.git "$commit" || {
  echo "GitHub does not serve $commit, which $data/main.tf names. Push the branch that holds it." >&2
  exit 1
}
git -C "$there" checkout -q FETCH_HEAD
if ! git --no-pager diff --no-index --stat "$there/$data/server" "$data/server"; then
  echo "A new database server would install the $data/server of $commit, which differs in the files above." >&2
  echo "Commit the change of server/, put that commit into \`commit\` in $data/main.tf, and commit again." >&2
  exit 1
fi

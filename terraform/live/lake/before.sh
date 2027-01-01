# shellcheck shell=bash
# Sourced by ../../run.sh before a plan or an apply of this root: what the files here do not say themselves.
#
#   TF_VAR_commit   the checkout's own commit, which has to be on main: the machine installs what is applied
#   TF_VAR_sealed   a file with the list of sealed series. From macanderson/ktrader-data, main, as GitHub has it
#                   now: an older copy could open what was shut since. KTRADER_DATA names a checkout of it,
#                   otherwise one beside this repository is taken, or a new one is fetched for the moment.
#
# The list goes to a file outside of this repository that only its owner can read, always the same one, because
# Terraform writes the file's name (never a line of it) into its state. bash 3.2 of a Mac runs this too.
stop() {
  echo "$*" >&2
  exit 1
}
if [[ -z ${TF_VAR_commit:-} ]]; then
  TF_VAR_commit=$(git rev-parse HEAD)
  git fetch --quiet https://github.com/macanderson/ktrader.git main || stop "GitHub does not say what main is now."
  git merge-base --is-ancestor HEAD FETCH_HEAD ||
    stop "This checkout is no commit of main, and the machine fetches its programs from there: git checkout origin/main"
  [[ -z $(git status --porcelain -- . ../../../apps/lake ../../run.sh) ]] ||
    stop "There are changes here that are not on main: the machine would install something else than is applied."
  export TF_VAR_commit
fi
if [[ -z ${TF_VAR_sealed:-} ]]; then
  # shellcheck source=apps/lake/ask/sealed-list.sh
  . ../../../apps/lake/ask/sealed-list.sh
  name=notes/platform/all-data/sealed.tsv
  # A worktree lies somewhere else than the checkout that it belongs to, and `beside` means that one.
  beside=$(cd "$(git rev-parse --git-common-dir)/../.." && pwd)/ktrader-data
  data=${KTRADER_DATA:-$beside}
  fetched=
  if [[ ! -d $data ]]; then
    [[ -z ${KTRADER_DATA:-} ]] || stop "KTRADER_DATA names no folder: $KTRADER_DATA"
    fetched=$(mktemp -d)
    data=$fetched
    git clone --quiet --depth 1 --no-checkout https://github.com/macanderson/ktrader-data.git "$data" ||
      stop "No checkout of macanderson/ktrader-data is beside this one, and it cannot be fetched. Name one in KTRADER_DATA."
  fi
  git -C "$data" fetch --quiet origin main || stop "The list of sealed series cannot be fetched: $data has no way to GitHub."
  folder=${XDG_CACHE_HOME:-$HOME/.cache}/ktrader
  mkdir -p "$folder"
  (umask 077 && git -C "$data" show "FETCH_HEAD:$name" >"$folder/sealed.tsv.new") || stop "macanderson/ktrader-data has no $name on main."
  [[ -z $fetched ]] || rm -rf "$fetched"
  problem=$(list_problem "$folder/sealed.tsv.new")
  [[ -z $problem ]] || stop "$name of macanderson/ktrader-data is no list: $problem."
  mv "$folder/sealed.tsv.new" "$folder/sealed.tsv"
  export TF_VAR_sealed="$folder/sealed.tsv"
fi
# The one that is made up for the tests must never stand for the real one.
! grep -q '^KXMADEUP' "$TF_VAR_sealed" || stop "$TF_VAR_sealed is a made-up list, for tests only."

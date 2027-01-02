# shellcheck shell=bash
# Sourced by ../../run.sh before a plan or an apply of this root: TF_VAR_commit, the newest commit of main that
# changed the program. Any other commit would replace the machine without need.
if [[ -z ${TF_VAR_commit:-} ]]; then
  main=$(git ls-remote https://github.com/macanderson/ktrader.git refs/heads/main | cut -f 1)
  if [[ -z $main ]] || ! git fetch --quiet https://github.com/macanderson/ktrader.git refs/heads/main; then
    echo "GitHub does not say what main is now." >&2
    exit 1
  fi
  # By its number: FETCH_HEAD is another commit as soon as another session fetches in this checkout.
  TF_VAR_commit=$(git log -1 --format=%H "$main" -- ../../../apps/lake/past)
  export TF_VAR_commit
fi

# shellcheck shell=bash
# Is a file the list of the series that are kept shut? Sourced by whoever hands the list on or asks by it:
# answer.sh, and in terraform/live/lake before.sh on the computer that applies and server/seal.sh on the
# server. The loader has the same rule in ../seal.go. Runs with the bash 3.2 of a Mac too.
#
# list_problem <file>: what is wrong with it, and nothing when it is a list. A wrong line is named by its
# number and never by its text, which may be a line of the real list: an answer is read and kept.
list_problem() {
  local LC_ALL=C line tabs number=0 head=no series=0
  local a_series='^KX[A-Z0-9]*[A-Z0-9][*]?$' a_moment='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
  if [[ ! -f $1 || ! -r $1 ]]; then
    echo "there is no such file that $(id -un) can read"
    return
  fi
  while IFS= read -r line || [[ -n $line ]]; do
    number=$((number + 1))
    line=${line%$'\r'}
    [[ $line =~ [^[:space:]] && $line != \#* ]] || continue
    if [[ $head == no ]]; then
      if [[ $line != $'series\tfrom\topens_when\tsource' ]]; then
        echo "line $number has to name the columns: series, from, opens_when, source, with tabs between"
        return
      fi
      head=yes
      continue
    fi
    tabs=${line//[^$'\t']/}
    if [[ ${#tabs} != 3 || ! ${line%%$'\t'*} =~ $a_series || ! $(cut -f 2 <<<"$line") =~ $a_moment ]]; then
      echo "line $number is no series (with * at its end for all that begin so), its first moment as 2027-01-01T00:00:00Z, what opens it and who says so"
      return
    fi
    series=$((series + 1))
  done <"$1"
  ((series > 0)) || echo "it names no series"
}

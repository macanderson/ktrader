#!/bin/bash
# `sudo lake rebuild`: the fast tables anew from the Parquet in the bucket, with the loader stopped, and the
# loader again when all of them are whole. For a disk that was made anew, and after a change of columns.
set -euo pipefail
note=/var/lib/ktrader-lake-disk/new
systemctl stop ktrader-lake
# The note keeps the loader from starting, also after a restart of the machine: `loaded` is filled first, and
# a loader that reads it would take files for loaded whose tables are still empty.
install -d "$(dirname "$note")"
date --utc +%FT%TZ >"$note"
rm -f "$(dirname "$note")"/clean-* # verify.sh: the days that were checked
runuser -u ktrader-lake -- lake rebuild || {
  code=$?
  echo "The rebuild did not end, and the loader stays off until one does. Run it again: sudo lake rebuild" >&2
  exit "$code"
}
rm -f "$note"
systemctl restart ktrader-lake-door
systemctl enable --quiet --now ktrader-lake
echo "Every fast table is made anew, and the loader runs."

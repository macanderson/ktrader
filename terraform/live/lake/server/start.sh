#!/bin/bash
# Starts the loader, and the recorder of Kalshi's reference data. On a disk that was made anew it first says
# what comes first: `lake rebuild` when the bucket holds Parquet already, and a load from nothing when not.
# Safe at any time: what runs goes on.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# Before the loader: without the list it ends with 78 and is not started again.
systemctl start ktrader-lake-seal || {
  journalctl --unit ktrader-lake-seal --lines 5 --no-pager >&2
  echo "The loader is not started: this machine has no list of sealed series." >&2
  exit 1
}
systemctl enable --quiet --now ktrader-lake-seal.timer ktrader-lake-reference
note=/var/lib/ktrader-lake-disk/new
if [[ -e $note ]]; then
  found=$(aws s3api list-objects-v2 --region "$REGION" --bucket "$LAKE_BUCKET" --prefix v1/loaded/ \
    --no-paginate --max-keys 1 --query KeyCount --output text)
  case $found in
    0) rm -f "$note" ;;
    1) exec /usr/local/bin/ktrader-lake-rebuild ;;
    *)
      echo "AWS does not say whether the bucket holds Parquet already, but: $found" >&2
      exit 1
      ;;
  esac
fi
systemctl enable --quiet --now ktrader-lake
echo "The loader runs."

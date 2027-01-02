#!/bin/bash
# The list of the series that are kept shut, from the lake's bucket to /etc/ktrader/sealed.tsv, where the
# loader and `lake ask` read it. `terraform/run.sh lake` puts it into the bucket (../main.tf). At every
# install, before the loader starts and every five minutes, so a changed list needs no other way here: the
# loader reads the file again every round. A list with a fault is not taken and the one before stays.
# Says the number of a wrong line and never its text.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
# shellcheck source=apps/lake/ask/sealed-list.sh
. /usr/local/libexec/ktrader-lake-ask/sealed-list.sh
list=/etc/ktrader/sealed.tsv
new=$(mktemp /etc/ktrader/sealed.XXXXXX)
trap 'rm -f "$new"' EXIT
aws s3 cp --region "$REGION" --only-show-errors "s3://$LAKE_BUCKET/server/sealed.tsv" "$new"
problem=$(list_problem "$new")
[[ -z $problem ]] || {
  echo "The list of sealed series in the lake's bucket is not taken: $problem." >&2
  exit 1
}
if cmp --silent "$new" "$list"; then exit 0; fi
# The users of the loader and of `lake ask` read it. Nobody else has a login on this machine.
chmod 0644 "$new"
mv "$new" "$list"
echo "There is a new list of sealed series."

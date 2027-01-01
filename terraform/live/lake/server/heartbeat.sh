#!/bin/bash
# Once a minute, what the lake's server says of itself: the numbers of the alarms in ../server.tf.
# `Heartbeat` only while `lake health` is ok: silence is that alarm, so a machine that is gone, a
# ClickHouse that does not answer and a program that names a problem all send nothing.
# `journalctl -u ktrader-lake-heartbeat` has the reason. ../tests/boot.sh tries it.
set -euo pipefail
# shellcheck source=/dev/null
. /etc/ktrader/lake.conf
send() {
  aws cloudwatch put-metric-data --region "$REGION" --namespace ktrader/lake --metric-data "$@"
}

# The disk first, and whatever else is wrong: a full disk is what makes the rest fail.
mountpoint -q /var/lib/clickhouse || {
  echo "Not well: the fast disk is not mounted. journalctl -u ktrader-lake-disk says why." >&2
  exit 1
}
used=$(df --output=pcent /var/lib/clickhouse | tail -1 | tr -dc 0-9)
send "MetricName=DiskUsedPercent,Value=$used"

# A door that failed leaves a table shut or a hold that does not count, or the log of reads is not copied.
! systemctl is-failed --quiet ktrader-lake-door || {
  echo "Not well: the door failed. journalctl -u ktrader-lake-door says why." >&2
  exit 1
}

! systemctl is-failed --quiet ktrader-lake-seal || {
  echo "Not well: the list of sealed series cannot be fetched. journalctl -u ktrader-lake-seal says why." >&2
  exit 1
}

# The recorder of Kalshi's reference data has an alarm of its own, and stops no sign of life of the lake.
if [[ $(systemctl is-enabled ktrader-lake-reference 2>/dev/null) == enabled ]]; then
  unwell=0
  curl --silent --fail --max-time 5 --output /dev/null http://127.0.0.1:8789/health || unwell=1
  send "MetricName=ReferenceUnwell,Value=$unwell"
fi

said=$(lake health) || {
  echo "Not well: lake health says: $said" >&2
  exit 1
}
# The two numbers that only the program knows. ../README.md, "What the machine asks of the program".
number() {
  jq --exit-status --raw-output ".$1 | numbers" <<<"$said" || {
    echo "Not well: lake health has to print one JSON object with the number $1. It printed: $said" >&2
    exit 1
  }
}
behind=$(number behindMinutes)
unknown=$(number unknownFields)
send "MetricName=Heartbeat,Value=1" "MetricName=BehindMinutes,Value=$behind" "MetricName=UnknownFields,Value=$unknown"

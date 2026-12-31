#!/bin/bash
# Once a minute, what the lake's server says of itself: the numbers of the four alarms in ../server.tf.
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

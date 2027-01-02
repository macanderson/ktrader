#!/bin/bash
# Runs before each start of a walk, with its settings. Ends when every walk that PAST_AFTER names has ended.
# tests/scripts.sh tries it.
set -euo pipefail
settings=${PAST_SETTINGS:-/etc/ktrader-past}
ended() ( # The other walk's settings, for this question alone.
  set -a
  # shellcheck disable=SC1090 # boot.sh.tpl writes these files.
  . "$settings/$1.env"
  ktrader-past ended
)
mkdir -p "$PAST_DIR"
# Parts of files that a crash left. Every whole one is in the bucket. heartbeat.sh reads the other two.
find "$PAST_DIR" -maxdepth 1 -type f ! -name begun ! -name answered -delete
for other in ${PAST_AFTER//,/ }; do
  until ended "$other"; do sleep "${PAST_ASK_AGAIN:-300}"; done
done
# heartbeat.sh measures from here until the walk has its first hour or day.
[[ -e $PAST_DIR/begun ]] || touch "$PAST_DIR/begun"

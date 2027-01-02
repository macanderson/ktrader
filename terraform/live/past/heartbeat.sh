#!/bin/bash
# Every five minutes, what the walks say of themselves. `Heartbeat` while none has failed and each that runs
# has stored something within a day: silence is that alarm (`silent` in main.tf). `Finished` once all have
# ended (`finished`). tests/scripts.sh tries it.
set -euo pipefail
settings=${PAST_SETTINGS:-/etc/ktrader-past}
# A busy day of candles takes hours, and a walk stores a day of them at once.
still=$((24 * 3600))
beat() {
  aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace ktrader/tape \
    --metric-name "$1" --dimensions Node=past --value 1
}
left=0
well=1
for file in "$settings"/*.env; do
  set -a
  # shellcheck disable=SC1090 # boot.sh.tpl writes these files, each with every setting.
  . "$file"
  set +a
  if ktrader-past ended 2>/dev/null; then continue; fi
  left=$((left + 1))
  state=$(systemctl show "ktrader-past@$PAST_NAME" --property=ActiveState --value)/$(systemctl show "ktrader-past@$PAST_NAME" --property=SubState --value)
  case $state in
    activating/start-pre) ;; # It waits for others, which are looked at themselves.
    active/*)
      last=$(stat --format=%Y "$PAST_DIR/begun")
      updated=$(ktrader-past status 2>/dev/null | sed -n 's/.*"updated":"\([^"]*\)".*/\1/p') || updated=
      if [[ -n $updated ]]; then
        updated=$(date --date "$updated" +%s)
        if ((updated > last)); then last=$updated; fi
      fi
      if (($(date +%s) - last > still)); then
        echo "$PAST_NAME has stored nothing for a day"
        well=0
      fi
      ;;
    *)
      echo "$PAST_NAME does not run: $state"
      well=0
      ;;
  esac
done
if ((well)); then beat Heartbeat; fi
if ((left == 0)); then beat Finished; fi

#!/bin/bash
# Every five minutes, what the walks say of themselves. `Heartbeat` while none has failed and each that runs
# gets answers from Kalshi and stores what it fetched: silence is that alarm (`silent` in main.tf).
# `Finished` once all have ended (`finished`). tests/scripts.sh tries it.
set -euo pipefail
settings=${PAST_SETTINGS:-/etc/ktrader-past}
# Kalshi's weekly pause takes two hours. The program renews the file `answered` with its answers.
quiet=$((3 * 3600))
# A walk stores an hour of trades or a day of candles at once, and a day of candles takes hours ("How long
# candles take" in apps/lake/past/README.md). This second limit finds a walk that asks the same over and over and
# cannot store it.
still_trades=$((24 * 3600))
still_candles=$((72 * 3600))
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
      now=$(date +%s)
      last=$(stat --format=%Y "$PAST_DIR/begun")
      answered=$last
      if [[ -e $PAST_DIR/answered ]]; then
        answered=$(stat --format=%Y "$PAST_DIR/answered")
        if ((last > answered)); then answered=$last; fi
      fi
      updated=$(ktrader-past status 2>/dev/null | sed -n 's/.*"updated":"\([^"]*\)".*/\1/p') || updated=
      if [[ -n $updated ]]; then
        updated=$(date --date "$updated" +%s)
        if ((updated > last)); then last=$updated; fi
      fi
      still=$still_trades
      if [[ $PAST_ONLY_CANDLES == yes ]]; then still=$still_candles; fi
      if ((now - answered > quiet)); then
        echo "$PAST_NAME has had no answer from Kalshi for $(((now - answered) / 3600)) hours"
        well=0
      elif ((now - last > still)); then
        echo "$PAST_NAME gets answers and has stored nothing for $(((now - last) / 3600)) hours"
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
